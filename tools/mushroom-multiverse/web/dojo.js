// Skill dojo (#301): one card per drill with its belt, level, annealing chains and latest tries.
const BELT_COLORS = {
  white: "#f4f4f4", yellow: "#f5d90a", orange: "#f08c00", green: "#2f9e44", blue: "#1c7ed6", brown: "#8b5a2b", black: "#111",
};
const DRILL_NAMES = { walk: "Walk to the marker", log: "Collect a log", survive: "Survive the night", parkour: "Parkour and agility" };

function heat(t) {
  if (t >= 0.66) return "🔥🔥🔥";
  if (t >= 0.33) return "🔥🔥";
  if (t >= 0.1) return "🔥";
  return "❄️";
}

function outcome(row) {
  if (row.reached !== undefined) return row.reached ? "reached" : "missed";
  if (row.collected !== undefined) return row.collected ? "got a log" : (row.reason ?? "no log");
  if (row.cleared !== undefined) return `${row.cleared}/${row.total} obstacles · ${row.falls} falls · ${(row.ticks / 20).toFixed(1)}s`;
  if (row.completed !== undefined) return row.completed ? "completed" : "still learning";
  if (row.survived !== undefined) return row.survived ? "survived" : "died";
  return "";
}

export function createDojo({ el, api }) {
  const status = el("p", { class: "muted", role: "status" }, "Loading the dojo…");
  const grid = el("div", { class: "dojo-grid" });
  const belts = el("details", { class: "dojo-curriculum" });
  const chart = el("div", {});
  belts.append(el("summary", {}, "Curriculum belts by skill"), chart);
  const element = el("section", { class: "dojo" },
    el("div", { class: "heading-row" }, el("h2", {}, "Skill dojo"),
      el("span", { class: "muted" }, "Short drills, annealed: hot chains try bold strategies, cold chains polish winners.")),
    belts, grid, status);
  let closed = false;
  let timer;

  function renderCurriculum(rows) {
    const groups = Map.groupBy(rows, row => row.group);
    const sections = [];
    for (const [group, skills] of groups) {
      const list = el("ul", {});
      for (const skill of skills) {
        const item = el("li", {}, el("strong", {}, skill.title), " · ");
        if (!skill.lanes.length) item.append("Unmeasured");
        for (const lane of skill.lanes) {
          item.append(el("span", { class: "dojo-belt", style: `background:${BELT_COLORS[lane.belt]}` }),
            ` ${lane.platform} ${lane.belt} L${lane.level}${lane.mastered ? ` (mastered L${lane.mastered})` : ""} `);
        }
        list.append(item);
      }
      sections.push(el("section", {}, el("h3", {}, group[0].toUpperCase() + group.slice(1)), list));
    }
    chart.replaceChildren(...sections);
  }

  function card(drill) {
    const beltColor = BELT_COLORS[drill.belt ?? "white"];
    const best = drill.best_score == null ? "best pending (needs 12 tries)"
      : `best ${drill.best_score} over ${drill.best_samples} tries`;
    const chains = (drill.chains ?? []).map(chain => el("li", {},
      el("strong", {}, chain.name), ` ${heat(chain.temperature)} T=${chain.temperature.toFixed(2)}`,
      el("span", { class: "muted" }, ` · ${chain.rounds} rounds · ${chain.improvements} wins`)));
    const tries = (drill.recent ?? []).map(row => el("li", {},
      el("span", { class: "dojo-score" }, String(row.score ?? "–")), " ",
      outcome(row), " · ", (row.biome ?? "").replace("minecraft:", "").replaceAll("_", " "),
      row.arm ? el("span", { class: "muted" }, ` · ${row.arm}`) : ""));
    const confirm = (drill.confirmations ?? [])[0];
    const clip = drill.clip ? clipPlayer(drill) : "";
    return el("article", { class: "dojo-card" },
      el("header", {},
        el("span", { class: "dojo-belt", style: `background:${beltColor}`, title: `${drill.belt ?? "white"} belt` }),
        el("h3", {}, DRILL_NAMES[drill.drill] ?? drill.drill),
        el("span", { class: "muted" }, ` level ${drill.level ?? 1} · ${drill.belt ?? "white"} belt`)),
      el("p", {}, best, el("span", { class: "muted" }, ` · ${drill.tries} recent tries · ${drill.biomes ?? 0} biomes`)),
      confirm ? el("p", { class: "dojo-confirm" },
        `${confirm.complete ? "Checked" : "Incomplete check"} vs production: `
        + `${confirm.candidateMean.toFixed(1)} vs ${confirm.baseMean.toFixed(1)} (Δ ${confirm.meanDiff.toFixed(1)}`
        + (confirm.ci95 ? `, 95% ${confirm.ci95.map(v => v.toFixed(1)).join("…")}` : "")
        + (confirm.p != null ? `, p=${Number(confirm.p).toExponential(1)}` : "")
        + `, ${confirm.n}/${confirm.minPairs ?? 20} pairs)`) : "",
      clip,
      chains.length ? el("ul", { class: "dojo-chains", "aria-label": "Annealing chains" }, ...chains) : "",
      el("ul", { class: "dojo-tries", "aria-label": "Latest tries" }, ...tries));
  }

  // The best try so far, played as a flipbook of the frames recorded during it.
  const players = new Map();
  let shown = "";
  function clipPlayer(drill) {
    const { clip } = drill;
    const key = JSON.stringify(clip);
    const previous = players.get(drill.drill);
    if (previous?.key === key) return previous.figure;
    if (previous) clearInterval(previous.timer);
    const src = frame => `/api/qa/dojo/clip-frame?drill=${encodeURIComponent(drill.drill)}&frame=${encodeURIComponent(frame)}`;
    const image = el("img", { class: "dojo-clip", src: src(clip.frames[0]),
      alt: `Best try: score ${clip.score}, ${outcome(clip)} in ${(clip.biome ?? "").replace("minecraft:", "")}` });
    let index = 0;
    const timer = setInterval(() => {
      index = (index + 1) % clip.frames.length;
      image.src = src(clip.frames[index]);
    }, Math.max(150, clip.frameMs ?? 400));
    const figure = el("figure", { class: "dojo-clip-figure" }, image,
      el("figcaption", { class: "muted" }, `Best try · score ${clip.score} · ${outcome(clip)} · ${clip.frames.length} frames`));
    players.set(drill.drill, { key, figure, timer });
    return figure;
  }

  function stopRemovedPlayers(drills = []) {
    const active = new Set(drills.filter(drill => drill.clip).map(drill => drill.drill));
    for (const [name, player] of players) {
      if (active.has(name)) continue;
      clearInterval(player.timer);
      players.delete(name);
    }
  }

  async function refresh() {
    if (closed) return;
    try {
      const { drills, curriculum } = await api("qa/dojo");
      renderCurriculum(curriculum ?? []);
      if (closed) return;
      const signature = JSON.stringify(drills);
      if (signature !== shown) {
        shown = signature;
        stopRemovedPlayers(drills);
        grid.replaceChildren(...drills.map(card));
      }
      status.textContent = drills.length ? `Updated ${new Date().toLocaleTimeString()}` : "No dojo drills have run yet.";
    } catch (error) {
      status.textContent = `Dojo unavailable: ${error.message ?? error}`;
    }
    timer = setTimeout(refresh, 10_000);
  }

  refresh();
  return { element, dispose() { closed = true; clearTimeout(timer); stopRemovedPlayers(); } };
}

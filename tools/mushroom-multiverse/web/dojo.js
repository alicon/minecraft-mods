// Skill dojo (#301): one card per drill with its belt, level, annealing chains and latest tries.
const BELT_COLORS = {
  white: "#f4f4f4", yellow: "#f5d90a", orange: "#f08c00", green: "#2f9e44", blue: "#1c7ed6", brown: "#8b5a2b", black: "#111",
};
const DRILL_NAMES = { walk: "Walk to the marker", log: "Reach a log", survive: "Eat and retreat", parkour: "Parkour and agility" };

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
  const thermostatLine = el("p", { class: "muted" });
  const belts = el("details", { class: "dojo-curriculum" });
  const chart = el("div", {});
  belts.append(el("summary", {}, "Curriculum belts by skill"), chart);
  const element = el("section", { class: "dojo" },
    el("div", { class: "heading-row" }, el("h2", {}, "Skill dojo"),
      el("span", { class: "muted" }, "Short drills, annealed: hot chains try bold strategies, cold chains polish winners.")),
    thermostatLine, belts, grid, status);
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

  function chainRows(chains) {
    return (chains ?? []).map(chain => el("li", {},
      el("strong", {}, chain.name), ` ${heat(chain.temperature)} T=${chain.temperature.toFixed(2)}`,
      el("span", { class: "muted" }, ` · ${chain.rounds} rounds · ${chain.improvements} gains`
        + (chain.accept_rate == null ? "" : ` · ${Math.round(chain.accept_rate * 100)}% accepted`))));
  }

  function portfolioCard(portfolio) {
    let best = "best pending";
    if (portfolio.best_score != null) best = `best ${portfolio.best_score}` + (portfolio.best_level ? ` at L${portfolio.best_level}` : "");
    else if (portfolio.provisional_score != null) best = `best so far ${portfolio.provisional_score.toFixed(1)} (early sample)`;
    return el("section", {},
      el("h4", {}, `${portfolio.platform === "mac" ? "Mac" : "Linux"}${portfolio.preview ? " preview" : ""}`),
      el("p", { class: "muted" }, `${portfolio.belt} belt · level ${portfolio.level} · ${best}`),
      el("ul", { class: "dojo-chains", "aria-label": "Annealing chains" }, ...chainRows(portfolio.chains)));
  }

  function card(drill) {
    const beltColor = BELT_COLORS[drill.belt ?? "white"];
    const best = drill.best_score == null ? "best pending (needs 12 tries)"
      : `best ${drill.best_score} over ${drill.best_samples} tries`;
    const chains = chainRows(drill.chains);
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
      ...(drill.portfolios ?? []).map(portfolioCard),
      chains.length ? el("ul", { class: "dojo-chains", "aria-label": "Annealing chains" }, ...chains) : "",
      el("ul", { class: "dojo-tries", "aria-label": "Latest tries" }, ...tries));
  }

  // The best try so far, played as a flipbook of the frames recorded during it.
  const players = new Set();
  let shown = "";
  function clipPlayer(drill) {
    const { clip } = drill;
    const src = frame => `/api/qa/dojo/clip-frame?drill=${encodeURIComponent(drill.drill)}&frame=${encodeURIComponent(frame)}`;
    const image = el("img", { class: "dojo-clip", src: src(clip.frames[0]),
      alt: `Best try: score ${clip.score}, ${outcome(clip)} in ${(clip.biome ?? "").replace("minecraft:", "")}` });
    let index = 0;
    const timer = setInterval(() => {
      index = (index + 1) % clip.frames.length;
      image.src = src(clip.frames[index]);
    }, Math.max(150, clip.frameMs ?? 400));
    players.add(timer);
    return el("figure", { class: "dojo-clip-figure" }, image,
      el("figcaption", { class: "muted" }, `Best try · score ${clip.score} · ${outcome(clip)} · ${clip.frames.length} frames`));
  }

  function stopPlayers() {
    for (const timer of players) clearInterval(timer);
    players.clear();
  }

  async function refresh() {
    if (closed) return;
    try {
      const { drills, curriculum, thermostat } = await api("qa/dojo");
      renderCurriculum(curriculum ?? []);
      thermostatLine.textContent = thermostat?.temperature == null ? ""
        : `System thermostat T=${thermostat.temperature.toFixed(2)}`
          + (thermostat.entropy == null ? "" : ` · exploration ${thermostat.entropy.toFixed(2)}`);
      if (closed) return;
      // Rebuild only on change, so a playing clip isn't restarted every refresh.
      const signature = JSON.stringify(drills);
      if (signature !== shown) {
        shown = signature;
        stopPlayers();
        grid.replaceChildren(...drills.map(card));
      }
      status.textContent = drills.length ? `Updated ${new Date().toLocaleTimeString()}` : "No dojo drills have run yet.";
    } catch (error) {
      status.textContent = `Dojo unavailable: ${error.message ?? error}`;
    }
    timer = setTimeout(refresh, 10_000);
  }

  refresh();
  return { element, dispose() { closed = true; clearTimeout(timer); stopPlayers(); } };
}

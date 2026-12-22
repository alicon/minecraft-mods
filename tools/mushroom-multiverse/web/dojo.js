// Skill dojo (#301): one card per drill with its belt, level, annealing chains and latest tries.
const BELT_COLORS = {
  white: "#f4f4f4", yellow: "#f5d90a", orange: "#f08c00", green: "#2f9e44", blue: "#1c7ed6", brown: "#8b5a2b", black: "#111",
};
const DRILL_NAMES = {
  walk: "Walk to the marker",
  log: "Collect a log",
  "reach-log": "Reach a log",
  survive: "Eat and retreat",
  parkour: "Parkour and agility",
};
const START_AXES = {
  offset: "Start offset", facing: "Facing", time: "Time of day", weather: "Weather",
  extra_food: "Spare apples", health: "Starting HP", hunger: "Starting food",
  difficulty: "Difficulty", mob_density: "Nearby monsters", nearby: "Nearby cover",
};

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
  const liveGrid = el("div", { class: "dojo-grid dojo-live-grid" });
  const reelGrid = el("div", { class: "dojo-grid dojo-reel" });
  const thermostatLine = el("p", { class: "muted" });
  const incidents = el("details", { class: "dojo-curriculum" });
  const counts = el("div", {});
  incidents.append(el("summary", {}, "Verified trial tags by drill · last 7 days"), counts);
  incidents.hidden = true;
  const reviews = el("details", { class: "dojo-curriculum" });
  const findings = el("div", { role: "status" });
  reviews.append(el("summary", {}, "Film review tags by drill · last 7 days"), findings);
  const tagLine = ({ drill, tag, count }) => el("p", {}, [DRILL_NAMES[drill] ?? drill, tag, String(count)].join(" · "));
  // Read the cited frames only when someone asks, outside the live scoreboard refresh.
  let reviewRequest = 0;
  reviews.addEventListener("toggle", async () => {
    const request = ++reviewRequest;
    if (!reviews.open || closed) return;
    findings.textContent = "Checking film reviews…";
    try {
      const rows = await api("qa/dojo/reviewer-tags");
      if (closed || request !== reviewRequest) return;
      findings.replaceChildren(...rows.map(tagLine));
      if (!rows.length) findings.textContent = "No cited film reviews in the last seven days.";
    } catch {
      if (!closed && request === reviewRequest) findings.textContent = "Could not load film reviews. Reopen to retry.";
    }
  });
  const belts = el("details", { class: "dojo-curriculum" });
  const chart = el("div", {});
  belts.append(el("summary", {}, "Curriculum belts by skill"), chart);
  const element = el("section", { class: "dojo" },
    el("div", { class: "heading-row" }, el("h2", {}, "Skill dojo"),
      el("span", { class: "muted" }, "Short drills, annealed: hot chains try bold strategies, cold chains polish winners.")),
    thermostatLine, liveGrid, reelGrid, incidents, reviews, belts, grid, status);
  let closed = false;
  let timer;
  let liveRequest;
  let liveRows = [];
  let cameraView;
  const startFilters = new Map();

  function recentTries(drill) {
    const rows = drill.recent ?? [];
    const axes = Object.keys(START_AXES).filter(key => rows.some(row => row.start_conditions?.[key] != null));
    const list = el("ul", { class: "dojo-tries", "aria-label": "Latest tries" });
    const axis = el("select", { "aria-label": "Start condition" },
      el("option", { value: "" }, "All starts"),
      ...axes.map(key => el("option", { value: key }, START_AXES[key])));
    const value = el("select", { "aria-label": "Start condition value" });
    const saved = startFilters.get(drill.drill);
    axis.value = axes.includes(saved?.axis) ? saved.axis : "";
    function renderRows() {
      const selected = rows.filter(row => !axis.value || !value.value
        || String(row.start_conditions?.[axis.value]) === value.value);
      list.replaceChildren(...selected.map(row => el("li", {},
        el("span", { class: "dojo-score" }, String(row.score ?? "–")), " ",
        outcome(row), " · ", (row.biome ?? "").replace("minecraft:", "").replaceAll("_", " "),
        row.arm ? el("span", { class: "muted" }, ` · ${row.arm}`) : "")));
      startFilters.set(drill.drill, { axis: axis.value, value: value.value });
    }
    function chooseAxis(previous = "") {
      const values = [...new Set(rows.map(row => row.start_conditions?.[axis.value])
        .filter(setting => setting != null).map(String))].sort();
      value.replaceChildren(el("option", { value: "" }, "Any value"),
        ...values.map(setting => el("option", { value: setting }, setting)));
      value.value = values.includes(previous) ? previous : "";
      value.hidden = !axis.value;
      renderRows();
    }
    axis.addEventListener("change", () => chooseAxis());
    value.addEventListener("change", renderRows);
    chooseAxis(saved?.value);
    return axes.length ? [el("div", { class: "control-row" }, axis, value), list] : [list];
  }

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
    const ordered = [...(chains ?? [])].sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.improvements - a.improvements);
    return ordered.map((chain, index) => el("li", { class: "dojo-racer" },
      el("strong", {}, `${index + 1}. ${chain.name}`),
      el("meter", { min: 0, max: 1, value: chain.temperature, "aria-label": `${chain.name} temperature` }),
      el("span", {}, `${heat(chain.temperature)} T=${chain.temperature.toFixed(2)}`),
      el("span", { class: "muted" },
        `${chain.score == null ? "score pending" : chain.score.toFixed(1) + " pts"} · ${chain.improvements} gains`
        + (chain.accept_rate == null ? "" : ` · ${Math.round(chain.accept_rate * 100)}% accepted`))));
  }

  function liveCard(view) {
    const drill = view.dojo;
    const belt = BELT_COLORS[drill.belt] ?? BELT_COLORS.white;
    const opened = cameraView === view.id && view.frame_available;
    const toggle = view.frame_available ? el("button", { type: "button" }, opened ? "Hide camera" : "Show camera") : "";
    if (toggle) toggle.addEventListener("click", () => {
      cameraView = opened ? null : view.id;
      renderLive(liveRows, true);
    });
    return el("article", { class: "dojo-card dojo-live", style: `--dojo-belt-color:${belt}` },
      el("header", {}, el("span", { class: "dojo-online", title: "Live" }),
        el("h3", {}, view.title), el("span", { class: "muted" }, view.platform)),
      el("p", { class: "dojo-live-progress" }, drill.progress),
      el("p", {}, view.thinking || "Awaiting the next try"),
      drill.banner ? el("strong", { class: "dojo-record" }, drill.banner) : "",
      opened ? el("img", { class: "dojo-clip", loading: "lazy", alt: `Live ${view.title} on ${view.platform}`,
        src: `api/live-views/${encodeURIComponent(view.id)}/frame?sample=${Math.floor(Date.now() / 10_000)}` }) : "",
      el("footer", {}, el("span", { class: "dojo-belt", style: `background:${belt}` }),
        ` ${drill.belt} belt · ${drill.arena || ''} `,
        toggle));
  }

  function portfolioCard(portfolio) {
    let best = "best pending";
    if (portfolio.best_score != null) best = `best ${portfolio.best_score}` + (portfolio.best_level ? ` at L${portfolio.best_level}` : "");
    else if (portfolio.provisional_score != null) best = `best so far ${portfolio.provisional_score.toFixed(1)} (early sample)`;
    return el("section", {},
      el("h4", {}, `${portfolio.platform === "mac" ? "Mac" : "Linux"}${portfolio.preview ? " preview" : ""}`),
      el("p", { class: "muted" }, `${portfolio.belt} belt · level ${portfolio.level} · ${best}`),
      el("ol", { class: "dojo-chains", "aria-label": "Annealing chain leaderboard" }, ...chainRows(portfolio.chains)));
  }

  function card(drill) {
    const beltColor = BELT_COLORS[drill.belt ?? "white"];
    const best = drill.best_score == null ? "best pending (needs 12 tries)"
      : `best ${drill.best_score} over ${drill.best_samples} tries`;
    const chains = chainRows(drill.chains);
    const confirm = (drill.confirmations ?? [])[0];
    const clip = drill.clip ? clipPlayer(drill.clip, drill.drill) : "";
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
      ...(drill.robustness ?? []).map(row => el("details", { class: "dojo-confirm" },
        el("summary", {}, row.axis+" · Clean "+row.clean+" · Stress "+row.perturbed+" · Restored "+row.restored),
        el("p", {}, [row.lane, "Level "+row.level, row.pairs+" matched arenas", "Seed "+row.seed,
          row.revision.slice(0,8), row.at].join(" · ")))),
      clip,
      ...(drill.portfolios ?? []).map(portfolioCard),
      chains.length ? el("ol", { class: "dojo-chains", "aria-label": "Annealing chain leaderboard" }, ...chains) : "",
      ...recentTries(drill));
  }

  const players = new Map();
  const progress = new Map();
  let shown = "";
  let shownReel = "";
  let shownLive = "";

  function clipPlayer(clip, drill) {
    const key = clip.day ? `dojo-${drill}-${clip.day}-${clip.kind}` : `dojo-best-${drill}`;
    const src = frame => {
      const query = new URLSearchParams({ drill, frame });
      if (clip.day) { query.set("day", clip.day); query.set("kind", clip.kind); }
      return `api/qa/dojo/clip-frame?${query}`;
    };
    const caption = { best: "Best of the day", fall: "Fall", creeper: "Creeper blowup", lava: "Lava encounter",
      "great-save": "Great save", "mushroom-cute": "Together again", funny: "Bloopers" }[clip.kind]
      ?? "Best-ever replay";
    let index = progress.get(key) ?? 0;
    const image = el("img", { class: "dojo-clip", src: src(clip.frames[index % clip.frames.length]),
      loading: "lazy", alt: `${caption}, ${DRILL_NAMES[drill] ?? drill.replaceAll("-", " ")}` });
    const play = el("button", { type: "button" }, "Play replay");
    const record = () => {
      const id = setInterval(() => {
        index = (index + 1) % clip.frames.length;
        progress.set(key, index);
        image.src = src(clip.frames[index]);
      }, Math.max(400, clip.frameMs ?? 600));
      players.set(key, id);
      play.textContent = "Pause replay";
    };
    play.addEventListener("click", () => {
      if (!players.has(key)) return record();
      clearInterval(players.get(key));
      players.delete(key);
      play.textContent = "Play replay";
    });
    return el("figure", { class: "dojo-clip-figure", id: key }, image,
      el("figcaption", {}, el("strong", {}, caption),
        ` · ${DRILL_NAMES[drill] ?? drill.replaceAll("-", " ")} · ${clip.score ?? "–"} pts`,
        clip.day ? ` · ${clip.day}` : "", typeof clip.caption === "string" ? el("p", {}, `“${clip.caption}”`) : null, play));
  }

  function stopPlayers(prefix) {
    for (const [key, timer] of players) {
      if (!prefix || key.startsWith(prefix)) {
        clearInterval(timer);
        players.delete(key);
      }
    }
  }

  function renderLive(rows, force = false) {
    liveRows = rows;
    const signature = JSON.stringify([rows, cameraView, cameraView ? Math.floor(Date.now() / 10_000) : null]);
    if (!force && signature === shownLive) return;
    shownLive = signature;
    liveGrid.replaceChildren(...rows.map(liveCard));
  }

  function renderReel(rows) {
    const signature = JSON.stringify(rows);
    if (signature === shownReel) return;
    shownReel = signature;
    for (const [key, timer] of players) if (!key.startsWith("dojo-best-")) {
      clearInterval(timer);
      players.delete(key);
    }
    reelGrid.replaceChildren(...(rows.length
      ? [el("h3", {}, "Highlight reel"), ...rows.map(row => clipPlayer(row, row.drill))]
      : []));
    if (location.hash.startsWith("#dojo-")) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }

  async function refresh() {
    if (closed) return;
    if (!liveRequest) {
      liveRequest = api("live-views").then(({ views }) => {
        if (!closed) renderLive((views ?? []).filter(view => view.dojo));
      }).catch(() => {}).finally(() => { liveRequest = null; });
    }
    try {
      const key = location.hash.startsWith("#dojo-") ? location.hash.slice(1) : "";
      const { drills, curriculum, thermostat, highlights, verified_tags = [] } =
        await api(key ? `qa/dojo?highlight=${encodeURIComponent(key)}` : "qa/dojo");
      counts.replaceChildren(...verified_tags.map(tagLine));
      incidents.hidden = !verified_tags.length;
      renderCurriculum(curriculum ?? []);
      thermostatLine.textContent = thermostat?.temperature == null ? ""
        : `System thermostat T=${thermostat.temperature.toFixed(2)}`
          + (thermostat.entropy == null ? "" : ` · exploration ${thermostat.entropy.toFixed(2)}`);
      if (closed) return;
      renderReel(highlights ?? []);
      const archived = drills.map(({ live, ...rest }) => rest);
      const signature = JSON.stringify(archived);
      if (signature !== shown) {
        shown = signature;
        stopPlayers("dojo-best-");
        grid.replaceChildren(...archived.map(card));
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

// Real-Time QA Architecture Observatory (Web Canvas + Operational Sub-Pages)
// Zero external dependencies, strict CSP compliant, SSE with polling fallback.

const TONE_HEX = {
  ok: "#8fd18b",
  warn: "#f1b669",
  bad: "#ffa89c",
  idle: "#8f7d6e",
};

const ENTITY_COLOR = {
  trial_artifact: "#8fd18b",
  trial_claim: "#8fd18b",
  postmortem: "#8fd18b",
  patch_pr: "#f6ca8f",
  patch_candidate: "#f6ca8f",
  candidate_bet: "#f6ca8f",
  dojo_winner: "#f6ca8f",
  screenshot_frame: "#f1b669",
  watcher_plan: "#f1b669",
  cortisol_trigger: "#f1b669",
  lesson: "#f1b669",
  incident: "#ffa89c",
  violation: "#ffa89c",
  repro_request: "#ffa89c",
  release_pin: "#a8c7e8",
  wake_signal: "#a8c7e8",
  operator_directive: "#a8c7e8",
  audit_record: "#a8c7e8",
  control_signal: "#a8c7e8",
  visual_review: "#a8c7e8",
  strategy_brief: "#a8c7e8",
};

const SUBPAGES = [
  { id: "map", label: "Universe map" },
  { id: "models", label: "Models & workers" },
  { id: "modalities", label: "Modalities & slots" },
  { id: "flow", label: "Entity flow" },
  { id: "stalls", label: "Stalls & queues" },
];

const REDUCED_MOTION = () =>
  typeof window !== "undefined" &&
  window.matchMedia &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function fmtDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(Number(seconds))) return "—";
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function fmtAge(iso) {
  if (!iso) return "—";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

function fmtEntityType(kind) {
  return String(kind || "entity").replaceAll("_", " ");
}

function entityColor(kind) {
  return ENTITY_COLOR[kind] || "#f6ca8f";
}

function parseRoute(routeStr) {
  const parts = String(routeStr || "").split("/").filter(Boolean);
  if (!parts.length) return { subpage: "map", focusLoop: null, selectedNode: null };
  if (parts[0] === "loop" && parts[1]) {
    return { subpage: "map", focusLoop: parts[1], selectedNode: parts[2] || null };
  }
  if (parts[0] === "node" && parts[1]) {
    return { subpage: "map", focusLoop: null, selectedNode: parts[1] };
  }
  if (SUBPAGES.some((s) => s.id === parts[0])) {
    return { subpage: parts[0], focusLoop: null, selectedNode: null };
  }
  return { subpage: "map", focusLoop: parts[0], selectedNode: null };
}

function computeLoopCircuitLayout(nodes, width, height) {
  const layout = new Map();
  const count = nodes.length;
  if (!count) return layout;
  const cols = count <= 3 ? count : count <= 6 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const padX = Math.max(122, width * 0.14);
  const padYTop = Math.max(124, height * 0.28);
  const padYBot = Math.max(82, height * 0.16);
  const spanX = Math.max(160, width - padX * 2);
  const spanY = Math.max(120, height - padYTop - padYBot);
  nodes.forEach((node, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const rowCount = row === rows - 1 ? count - row * cols : cols;
    const x = rowCount === 1 ? width / 2 : padX + (col / (rowCount - 1)) * spanX;
    const y = rows === 1 ? (padYTop + (height - padYBot)) / 2 : padYTop + (row / (rows - 1)) * spanY;
    layout.set(node.id, { x, y });
  });
  return layout;
}

function bezierPoint(p0, p1, p2, t) {
  const inv = 1 - t;
  return {
    x: inv * inv * p0.x + 2 * inv * t * p1.x + t * t * p2.x,
    y: inv * inv * p0.y + 2 * inv * t * p1.y + t * t * p2.y,
  };
}

function controlPoint(a, b, curve = 0.16) {
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return { x: mx - dy * curve, y: my + dx * curve };
}

export function createArchitecture({ el, api, openRecord, navigate, initialRoute = "" }) {
  const initial = parseRoute(initialRoute);
  const state = {
    snapshot: null,
    subpage: initial.subpage,
    focusLoop: initial.focusLoop,
    selectedNode: initial.selectedNode,
    highlightEdge: null,
    entityFilter: "all",
    modalityFilter: "all",
    flowQuery: "",
    paused: false,
    ambient: true,
    transport: "connecting", // sse | polling | paused | error
    lastUpdateMs: 0,
    disposed: false,
  };

  // Camera state for interactive pan/zoom on map canvas
  const cam = {
    x: 0,
    y: 0,
    scale: 1,
    targetX: 0,
    targetY: 0,
    targetScale: 1,
    dragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    camStartX: 0,
    camStartY: 0,
    pinchDist: 0,
    pinchScale: 1,
    hoveredId: null,
  };

  let eventSource = null;
  let pollTimer = null;
  let clockTimer = null;
  let rafId = null;
  let particles = [];
  let hitTargets = []; // { kind: 'loop'|'node'|'portal', id, x, y, r, w, h, loopId }
  let spotlightLoop = null;
  let spotlightUntil = 0;
  let lastEntityKey = "";
  const seenEdgeTimestamps = new Map();

  const root = el("section", { class: "arch-root" });
  const headerEl = el("div", { class: "arch-header" });
  const subnavEl = el("div", { class: "arch-subnav" });
  const vitalsEl = el("div", { class: "arch-vitals" });
  const stallStripEl = el("div", { class: "arch-stall-strip" });
  const bodyEl = el("div", { class: "arch-body" });
  root.append(headerEl, subnavEl, vitalsEl, stallStripEl, bodyEl);

  // Canvas references (persisted while on map subpage)
  let canvasWrap = null;
  let canvasEl = null;
  let ctx = null;
  let inspectorEl = null;
  let stageShellEl = null;
  let crumbsEl = null;
  let loopBarEl = null;
  let mobileDeckEl = null;

  function syncHash() {
    let hash = "#architecture";
    if (state.subpage !== "map") {
      hash = `#architecture/${state.subpage}`;
    } else if (state.focusLoop && state.selectedNode) {
      hash = `#architecture/loop/${state.focusLoop}/${state.selectedNode}`;
    } else if (state.focusLoop) {
      hash = `#architecture/loop/${state.focusLoop}`;
    } else if (state.selectedNode) {
      hash = `#architecture/node/${state.selectedNode}`;
    }
    if (location.hash !== hash) {
      history.replaceState(null, "", hash);
    }
  }

  function setRoute(routeStr) {
    const parsed = parseRoute(routeStr);
    state.subpage = parsed.subpage;
    state.focusLoop = parsed.focusLoop;
    state.selectedNode = parsed.selectedNode;
    resetCamera();
    renderAll();
  }

  function resetCamera() {
    cam.targetX = 0;
    cam.targetY = 0;
    cam.targetScale = 1;
  }

  function focusLoop(loopId, nodeId = null) {
    state.subpage = "map";
    state.focusLoop = loopId;
    state.selectedNode = nodeId;
    resetCamera();
    syncHash();
    renderAll();
  }

  function selectNode(nodeId) {
    const snap = state.snapshot;
    if (snap && nodeId) {
      const node = snap.nodes.find((n) => n.id === nodeId);
      if (node && !state.focusLoop) {
        state.focusLoop = node.loop;
      }
    }
    state.subpage = "map";
    state.selectedNode = nodeId;
    syncHash();
    renderAll();
  }

  function switchSubpage(id) {
    state.subpage = id;
    syncHash();
    renderAll();
  }

  function togglePause() {
    state.paused = !state.paused;
    if (state.paused) {
      stopStream();
      state.transport = "paused";
    } else {
      startStream();
    }
    renderHeader();
  }

  function toggleAmbient() {
    state.ambient = !state.ambient;
    renderHeader();
  }

  // Spartan real-time particles: ONLY animate on genuinely active edges, plus one-shot bursts on new events
  function refreshParticles(snap, isFreshBurst) {
    if (!snap) return;
    const edges = visibleEdges(snap);
    const activeEdges = edges.filter((e) => e.active);
    const activeSet = new Set(activeEdges.map((e) => e.id));

    // Keep in-flight one-shot burst packets until they finish; prune steady dots on now-idle edges
    particles = particles.filter((p) => p.oneShot || activeSet.has(p.edgeId));

    for (const edge of edges) {
      const prevAt = seenEdgeTimestamps.get(edge.id);
      const curAt = edge.last_at || "";
      if (prevAt !== undefined && curAt && curAt !== prevAt) {
        // Real entity just moved along this pipe — fire one bright one-shot burst packet
        particles.push({
          edgeId: edge.id,
          t: 0,
          speed: 0.42,
          color: entityColor(edge.entity_type),
          radius: 4.8,
          oneShot: true,
          label: edge.sample_entity?.entity_id || fmtEntityType(edge.entity_type),
        });
      }
      if (curAt) seenEdgeTimestamps.set(edge.id, curAt);
    }

    // Minimal steady pulse ONLY on edges actively carrying live work right now
    for (const edge of activeEdges) {
      const steady = particles.filter((p) => !p.oneShot && p.edgeId === edge.id).length;
      if (steady < 1) {
        particles.push({
          edgeId: edge.id,
          t: Math.random() * 0.3,
          speed: 0.22,
          color: entityColor(edge.entity_type),
          radius: 3.3,
          oneShot: false,
          label: edge.sample_entity?.entity_id || fmtEntityType(edge.entity_type),
        });
      }
    }

    if (isFreshBurst && state.ambient && snap.recent_entities?.length) {
      const top = snap.recent_entities[0];
      const key = `${top.id}:${top.at}`;
      if (key !== lastEntityKey) {
        lastEntityKey = key;
        const targetLoop = snap.loops.find((l) => l.id === top.to_node || l.id === top.from_node)?.id;
        if (targetLoop) {
          spotlightLoop = targetLoop;
          spotlightUntil = performance.now() + 2600;
        }
      }
    }
  }

  function visibleEdges(snap) {
    if (!snap) return [];
    let list = state.focusLoop
      ? snap.edges.filter((e) => e.from_loop === state.focusLoop || e.to_loop === state.focusLoop)
      : snap.edges.filter((e) => !e.intra);
    if (state.entityFilter !== "all") {
      list = list.filter((e) => e.entity_type === state.entityFilter);
    }
    return list;
  }

  function applySnapshot(data, transportMode) {
    if (state.disposed || !data) return;
    const isFresh = !state.snapshot || data.observed_epoch !== state.snapshot.observed_epoch;
    state.snapshot = data;
    state.transport = transportMode;
    state.lastUpdateMs = Date.now();
    refreshParticles(data, isFresh);
    renderHeader();
    renderSubnav();
    renderVitals();
    renderStallStrip();
    if (state.subpage === "map") {
      renderMapChrome();
      renderInspector();
      renderMobileDeck();
    } else {
      renderSubpageBody();
    }
  }

  async function fetchOnce(mode = "polling") {
    if (state.disposed || state.paused) return;
    try {
      const data = await api("architecture");
      applySnapshot(data, mode);
    } catch {
      if (!state.disposed && !state.paused) {
        state.transport = "error";
        renderHeader();
      }
    }
  }

  function stopStream() {
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (state.disposed || state.paused) return;
    pollTimer = setTimeout(async () => {
      await fetchOnce("polling");
      schedulePoll();
    }, 1500);
  }

  function startStream() {
    stopStream();
    if (state.disposed || state.paused) return;
    // Fast initial snapshot so first paint is instant
    fetchOnce(typeof EventSource === "function" ? "connecting" : "polling");
    if (typeof EventSource !== "function") {
      schedulePoll();
      return;
    }
    try {
      eventSource = new EventSource("./api/architecture/stream?interval=1");
      eventSource.addEventListener("snapshot", (event) => {
        if (state.disposed || state.paused) return;
        try {
          const parsed = JSON.parse(event.data);
          clearTimeout(pollTimer);
          pollTimer = null;
          applySnapshot(parsed, "sse");
        } catch {
          // Ignore malformed frame
        }
      });
      eventSource.onerror = () => {
        if (state.disposed || state.paused) return;
        if (eventSource) {
          eventSource.close();
          eventSource = null;
        }
        state.transport = "polling";
        renderHeader();
        schedulePoll();
      };
    } catch {
      schedulePoll();
    }
  }

  // --- Header, Subnav, Vitals, Stall Strip ---
  function renderHeader() {
    const statusText = {
      sse: "Live · SSE",
      polling: "Live · Polling",
      paused: "Stream paused",
      connecting: "Connecting…",
      error: "Reconnecting…",
    }[state.transport] || "Live";
    const pillClass = {
      sse: "arch-live-pill live",
      polling: "arch-live-pill live warn",
      paused: "arch-live-pill paused",
      connecting: "arch-live-pill warn",
      error: "arch-live-pill bad",
    }[state.transport] || "arch-live-pill";
    const ageLabel = state.snapshot ? `Updated ${fmtAge(state.snapshot.observed_at)}` : "Loading live telemetry…";

    headerEl.replaceChildren(
      el("div", { class: "arch-title-group" },
        el("h2", {}, "QA Architecture Observatory"),
        el("span", { class: pillClass, role: "status" }, statusText),
        el("span", { class: "sync" }, ageLabel),
      ),
      el("div", { class: "arch-controls" },
        el("button", {
          type: "button",
          class: state.ambient ? "secondary active" : "secondary",
          onclick: toggleAmbient,
          title: "Spotlight newly active bursts and entity flows",
        }, state.ambient ? "Ambient watch: On" : "Ambient watch: Off"),
        el("button", {
          type: "button",
          class: "secondary",
          onclick: togglePause,
        }, state.paused ? "Resume stream" : "Pause stream"),
        el("button", {
          type: "button",
          class: "secondary",
          onclick: () => focusLoop(null, null),
          title: "Zoom out to full universe (key 0)",
        }, "Fit universe"),
      ),
    );
  }

  function renderSubnav() {
    const snap = state.snapshot;
    const counts = {
      map: snap ? `${snap.summary.active_loops}/${snap.summary.total_loops}` : "",
      models: snap ? `${snap.summary.active_calls || snap.summary.active_workers}` : "",
      modalities: snap ? `${snap.summary.live_modalities}/${snap.summary.total_modalities}` : "",
      flow: snap ? `${snap.recent_entities.length}` : "",
      stalls: snap ? `${snap.summary.stall_count}` : "",
    };

    subnavEl.replaceChildren(
      el("div", { class: "arch-subtabs", role: "tablist", "aria-label": "Observatory views" },
        SUBPAGES.map((page) =>
          el("button", {
            type: "button",
            role: "tab",
            class: "arch-subtab",
            "aria-selected": String(state.subpage === page.id),
            onclick: () => switchSubpage(page.id),
          }, page.label, counts[page.id] ? el("span", { class: "arch-chip-count" }, counts[page.id]) : null),
        ),
      ),
    );
  }

  function renderVitals() {
    const snap = state.snapshot;
    if (!snap) {
      vitalsEl.replaceChildren(el("p", { class: "empty" }, "Connecting to Mushroom QA telemetry…"));
      return;
    }
    const mac = snap.hosts.find((h) => h.id === "mac") || {};
    const linux = snap.hosts.find((h) => h.id === "linux") || {};
    const spend = snap.summary.watcher_spend || {};
    const macMemUsedPct = mac.memory_total_gib && mac.memory_available_gib !== null
      ? Math.max(0, Math.min(100, Math.round(((mac.memory_total_gib - mac.memory_available_gib) / mac.memory_total_gib) * 100)))
      : 0;
    const spendPct = spend.daily_usd > 0 ? Math.min(125, Math.round(((spend.spent_usd || 0) / spend.daily_usd) * 100)) : 0;

    vitalsEl.replaceChildren(
      el("div", { class: "arch-vital" },
        el("div", { class: "arch-vital-head" },
          el("span", {}, "Mac host memory & disk"),
          el("span", {}, mac.load_avg ? `load ${mac.load_avg[0]}` : "online"),
        ),
        el("div", { class: `arch-vital-value ${mac.tone || "ok"}` },
          mac.memory_available_gib != null ? `${mac.memory_available_gib} GiB free` : "Sampling…",
        ),
        mac.memory_total_gib ? el("meter", { class: "arch-meter", min: 0, max: 100, low: 70, high: 88, optimum: 40, value: macMemUsedPct }) : null,
        el("div", { class: "arch-vital-sub" },
          `${mac.memory_total_gib ? `${mac.memory_total_gib} GiB RAM` : ""}${mac.disk_free_gib != null ? ` · ${mac.disk_free_gib} GiB disk free (${mac.disk_used_pct}%)` : ""}` || "Local host",
        ),
      ),
      el("div", { class: "arch-vital" },
        el("div", { class: "arch-vital-head" },
          el("span", {}, "Dad's Beast · Linux"),
          el("span", {}, linux.status || "unknown"),
        ),
        el("div", { class: `arch-vital-value ${linux.tone || "ok"}` },
          linux.memory_available_gib != null ? `${linux.memory_available_gib} GiB free` : (linux.status || "Offline"),
        ),
        linux.disk_used_pct != null ? el("meter", { class: "arch-meter", min: 0, max: 100, low: 70, high: 88, optimum: 40, value: linux.disk_used_pct }) : null,
        el("div", { class: "arch-vital-sub" },
          linux.disk_free_gib != null ? `${linux.disk_free_gib} GiB disk free · ${snap.summary.live_modalities}/${snap.summary.total_modalities} lanes live` : `${snap.summary.live_modalities}/${snap.summary.total_modalities} modalities live`,
        ),
      ),
      el("div", { class: "arch-vital" },
        el("div", { class: "arch-vital-head" },
          el("span", {}, "Models & watcher spend"),
          el("span", {}, spend.phase || "available"),
        ),
        el("div", { class: `arch-vital-value ${spend.phase === "paused" ? "bad" : spend.phase === "looks-only" ? "warn" : "ok"}` },
          `${snap.summary.active_calls} calls · ${snap.summary.active_workers} workers`,
        ),
        spend.daily_usd > 0 ? el("meter", { class: "arch-meter", min: 0, max: 125, low: 80, high: 100, optimum: 30, value: spendPct }) : null,
        el("div", { class: "arch-vital-sub" },
          `$${Number(spend.spent_usd || 0).toFixed(2)} / $${Number(spend.daily_usd || 0).toFixed(0)} daily watcher API budget`,
        ),
      ),
      el("div", { class: "arch-vital" },
        el("div", { class: "arch-vital-head" },
          el("span", {}, "Queues & stalls"),
          el("span", {}, `${snap.summary.active_loops}/${snap.summary.total_loops} loops active`),
        ),
        el("div", { class: `arch-vital-value ${snap.summary.overall_tone}` },
          `${snap.summary.total_queue_depth} queued · ${snap.summary.stall_count} alert${snap.summary.stall_count === 1 ? "" : "s"}`,
        ),
        el("div", { class: "arch-vital-sub" },
          snap.stalls.length ? snap.stalls[0].reason : "All heartbeats and loops healthy",
        ),
      ),
    );
  }

  function renderStallStrip() {
    const snap = state.snapshot;
    if (!snap || !snap.stalls.length) {
      stallStripEl.replaceChildren();
      return;
    }
    stallStripEl.replaceChildren(
      ...snap.stalls.slice(0, 6).map((stall) =>
        el("button", {
          type: "button",
          class: `arch-stall-pill ${stall.severity === "warn" ? "warn" : ""}`,
          onclick: () => focusLoop(stall.loop_id, stall.node_id),
          title: stall.reason,
        }, `${stall.label}: ${stall.stall_age_s ? `stale ${fmtDuration(stall.stall_age_s)}` : stall.kind}`),
      ),
    );
  }

  // --- Map Sub-Page (DOM Chrome + Canvas + Inspector) ---
  function mountMapView() {
    stageShellEl = el("div", { class: "arch-stage-shell" });
    const canvasCard = el("div", { class: "arch-canvas-card" });
    crumbsEl = el("div", { class: "arch-breadcrumbs" });
    loopBarEl = el("div", { class: "arch-loop-bar" });
    canvasWrap = el("div", { class: "arch-canvas-wrap" });
    canvasEl = el("canvas", { "aria-label": "Interactive Mushroom QA architecture topology map" });

    const hud = el("div", { class: "arch-canvas-hud" },
      el("button", { type: "button", onclick: () => zoomBy(1.25), "aria-label": "Zoom in" }, "+"),
      el("button", { type: "button", onclick: () => zoomBy(0.8), "aria-label": "Zoom out" }, "−"),
      el("button", { type: "button", onclick: resetCamera, "aria-label": "Reset view" }, "Reset"),
    );
    canvasWrap.append(canvasEl, hud);

    const legend = el("div", { class: "arch-canvas-legend" },
      el("div", { class: "arch-legend-items" },
        el("span", { class: "arch-legend-item" }, el("span", { class: "arch-swatch trial" }), "Trials & runs"),
        el("span", { class: "arch-legend-item" }, el("span", { class: "arch-swatch pr" }), "PRs & bets"),
        el("span", { class: "arch-legend-item" }, el("span", { class: "arch-swatch vision" }), "Vision & plans"),
        el("span", { class: "arch-legend-item" }, el("span", { class: "arch-swatch incident" }), "Incidents & stalls"),
        el("span", { class: "arch-legend-item" }, el("span", { class: "arch-swatch pin" }), "Pins, wakes & control"),
      ),
      el("span", {}, "Click any loop to zoom in · Drag to pan · Scroll/pinch to zoom · Keys 0–7"),
    );

    canvasCard.append(crumbsEl, loopBarEl, canvasWrap, legend);
    inspectorEl = el("aside", { class: "arch-inspector", "aria-label": "Module inspector" });
    mobileDeckEl = el("div", { class: "arch-mobile-deck" });

    stageShellEl.append(canvasCard, inspectorEl);
    bodyEl.replaceChildren(stageShellEl, mobileDeckEl);
    ctx = canvasEl.getContext("2d");
    bindCanvasInteractions();
    renderMapChrome();
    renderInspector();
    renderMobileDeck();
    startAnimationLoop();
  }

  function renderMapChrome() {
    const snap = state.snapshot;
    if (!crumbsEl || !loopBarEl || !snap) return;

    const focusedLoopObj = state.focusLoop ? snap.loops.find((l) => l.id === state.focusLoop) : null;
    const selectedNodeObj = state.selectedNode ? snap.nodes.find((n) => n.id === state.selectedNode) : null;

    const entityKinds = Array.from(new Set(snap.edges.map((e) => e.entity_type))).sort();

    crumbsEl.replaceChildren(
      el("div", { class: "arch-crumb-list" },
        el("button", {
          type: "button",
          class: !focusedLoopObj ? "current" : "",
          onclick: () => focusLoop(null, null),
        }, "Universe (L0)"),
        focusedLoopObj && el("span", { class: "arch-crumb-sep" }, "›"),
        focusedLoopObj && el("button", {
          type: "button",
          class: !selectedNodeObj ? "current" : "",
          onclick: () => focusLoop(focusedLoopObj.id, null),
        }, `${focusedLoopObj.short} (L1)`),
        selectedNodeObj && el("span", { class: "arch-crumb-sep" }, "›"),
        selectedNodeObj && el("button", {
          type: "button",
          class: "current",
          onclick: () => selectNode(selectedNodeObj.id),
        }, `${selectedNodeObj.label} (L2)`),
      ),
      el("div", { class: "arch-filter-row" },
        el("select", {
          "aria-label": "Filter entity flow type",
          onchange: (e) => {
            state.entityFilter = e.target.value;
            refreshParticles(state.snapshot, false);
          },
        },
          el("option", { value: "all", selected: state.entityFilter === "all" ? "" : null }, "All entity flows"),
          ...entityKinds.map((k) =>
            el("option", { value: k, selected: state.entityFilter === k ? "" : null }, fmtEntityType(k)),
          ),
        ),
      ),
    );

    loopBarEl.replaceChildren(
      el("button", {
        type: "button",
        class: `arch-loop-pill ${!state.focusLoop ? "selected" : ""}`,
        onclick: () => focusLoop(null, null),
      }, el("span", { class: `arch-dot ${snap.summary.overall_tone}` }), "All loops"),
      ...snap.loops.map((lp, idx) =>
        el("button", {
          type: "button",
          class: `arch-loop-pill ${state.focusLoop === lp.id ? "selected" : ""}`,
          onclick: () => focusLoop(lp.id, null),
          title: `${lp.name} (key ${idx + 1})`,
        },
          el("span", { class: `arch-dot ${lp.tone}` }),
          `${idx + 1}. ${lp.short}`,
          lp.active_count > 0 ? el("span", { class: "arch-chip-count" }, String(lp.active_count)) : null,
        ),
      ),
    );
  }

  function renderInspector() {
    if (!inspectorEl || !stageShellEl) return;
    const snap = state.snapshot;
    if (!snap) {
      inspectorEl.replaceChildren(el("p", { class: "empty" }, "Awaiting telemetry…"));
      return;
    }

    const node = state.selectedNode ? snap.nodes.find((n) => n.id === state.selectedNode) : null;
    const loopObj = state.focusLoop ? snap.loops.find((l) => l.id === state.focusLoop) : null;

    if (node) {
      stageShellEl.classList.remove("inspector-closed");
      const loopParent = snap.loops.find((l) => l.id === node.loop);
      const relatedIn = snap.recent_entities.filter((e) => e.to_node === node.id || e.to_node === node.loop).slice(0, 6);
      const relatedOut = snap.recent_entities.filter((e) => e.from_node === node.id || e.from_node === node.loop).slice(0, 6);
      const metricsEntries = Object.entries(node.metrics || {}).filter(([, v]) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length));

      inspectorEl.replaceChildren(
        ...[
          el("div", { class: "arch-inspector-head" },
            el("div", {},
              el("h3", {}, node.label),
              el("p", {}, `${loopParent?.name || node.loop} · ${node.kind}`),
            ),
            el("button", {
              type: "button",
              class: "arch-inspector-close",
              onclick: () => {
                state.selectedNode = null;
                syncHash();
                renderMapChrome();
                renderInspector();
              },
            }, "×"),
          ),
          el("div", { class: "arch-badges" },
            el("span", { class: `arch-badge ${node.tone}` }, node.state),
            node.harness && el("span", { class: "arch-badge" }, node.harness),
            node.model && el("span", { class: "arch-badge model" }, node.effort ? `${node.model} (${node.effort})` : node.model),
            node.queue_depth > 0 && el("span", { class: "arch-badge warn" }, `${node.queue_depth} queued`),
          ),
          node.stall_reason && el("div", { class: "arch-badge bad" }, node.stall_reason),
          metricsEntries.length > 0 && el("div", { class: "arch-reading-box" },
            el("dl", {},
              metricsEntries.flatMap(([k, v]) => [
                el("dt", {}, k.replaceAll("_", " ")),
                el("dd", {}, typeof v === "object" ? JSON.stringify(v) : String(v)),
              ]),
            ),
          ),
          el("div", { class: "arch-section-label" }, `Active workers (${(node.workers || []).length})`),
          (node.workers || []).length
            ? el("ul", { class: "arch-worker-list" },
                node.workers.map((w) =>
                  el("li", { class: "arch-worker-item" },
                    el("div", { class: "arch-worker-top" },
                      el("span", {}, w.label || w.id),
                      el("span", { class: "arch-badge ok" }, w.stage || "active"),
                    ),
                    el("div", { class: "arch-worker-meta" },
                      [w.model, w.rung, w.elapsed_s != null ? fmtDuration(w.elapsed_s) : null, w.pid ? `PID ${w.pid}` : null].filter(Boolean).join(" · "),
                    ),
                  ),
                ),
              )
            : el("p", { class: "arch-worker-meta" }, "No in-flight workers reported on this node."),
          relatedIn.length > 0 && el("div", { class: "arch-section-label" }, "Recent incoming entities"),
          relatedIn.length > 0 && el("ul", { class: "arch-entity-mini" },
            relatedIn.map((ent) =>
              el("li", {},
                el("div", { class: "arch-worker-top" },
                  el("span", {}, `${fmtEntityType(ent.entity_type)} · ${ent.entity_id}`),
                  el("span", { class: "arch-worker-meta" }, fmtAge(ent.at)),
                ),
                ent.summary && el("div", { class: "arch-worker-meta" }, ent.summary),
              ),
            ),
          ),
          relatedOut.length > 0 && el("div", { class: "arch-section-label" }, "Recent outgoing entities"),
          relatedOut.length > 0 && el("ul", { class: "arch-entity-mini" },
            relatedOut.map((ent) =>
              el("li", {},
                el("div", { class: "arch-worker-top" },
                  el("span", {}, `${fmtEntityType(ent.entity_type)} · ${ent.entity_id}`),
                  el("span", { class: "arch-worker-meta" }, fmtAge(ent.at)),
                ),
                ent.summary && el("div", { class: "arch-worker-meta" }, ent.summary),
              ),
            ),
          ),
          node.view_hash && el("div", { class: "actions" },
            el("button", {
              type: "button",
              class: "secondary",
              onclick: () => navigate(node.view_hash.replace(/^#/, "")),
            }, `Open ${node.view_hash.replace(/^#/, "")} view`),
          ),
        ].filter(Boolean),
      );
      return;
    }

    if (loopObj) {
      stageShellEl.classList.remove("inspector-closed");
      const members = snap.nodes.filter((n) => n.loop === loopObj.id);
      const loopStalls = snap.stalls.filter((s) => s.loop_id === loopObj.id);
      inspectorEl.replaceChildren(
        el("div", { class: "arch-inspector-head" },
          el("div", {},
            el("h3", {}, loopObj.name),
            el("p", {}, loopObj.subtitle),
          ),
          el("button", {
            type: "button",
            class: "arch-inspector-close",
            onclick: () => focusLoop(null, null),
            title: "Back to Universe view",
          }, "L0"),
        ),
        el("div", { class: "arch-badges" },
          el("span", { class: `arch-badge ${loopObj.tone}` }, `${loopObj.active_count} active`),
          el("span", { class: "arch-badge" }, `${loopObj.queue_depth} queued`),
          loopStalls.length > 0 && el("span", { class: "arch-badge bad" }, `${loopStalls.length} alert`),
          ...loopObj.models.map((m) => el("span", { class: "arch-badge model" }, m)),
        ),
        el("div", { class: "arch-section-label" }, `Modules in loop (${members.length})`),
        el("ul", { class: "arch-worker-list" },
          members.map((m) =>
            el("li", {
              class: "arch-worker-item",
              onclick: () => selectNode(m.id),
            },
              el("div", { class: "arch-worker-top" },
                el("span", {}, m.label),
                el("span", { class: `arch-badge ${m.tone}` }, m.state),
              ),
              el("div", { class: "arch-worker-meta" },
                [m.model, m.active_count ? `${m.active_count} active` : null, m.queue_depth ? `${m.queue_depth} queued` : null, m.stall_reason].filter(Boolean).join(" · ") || "Idle",
              ),
            ),
          ),
        ),
      );
      return;
    }

    // Default Universe summary inspector
    stageShellEl.classList.remove("inspector-closed");
    const liveEntities = snap.recent_entities.slice(0, 8);
    inspectorEl.replaceChildren(
      el("div", { class: "arch-inspector-head" },
        el("div", {},
          el("h3", {}, "Live Universe Pulse"),
          el("p", {}, "Click any loop or module on the canvas to inspect."),
        ),
      ),
      el("div", { class: "arch-section-label" }, `In-flight model calls (${snap.active_calls.length})`),
      snap.active_calls.length
        ? el("ul", { class: "arch-worker-list" },
            snap.active_calls.slice(0, 6).map((c) =>
              el("li", { class: "arch-worker-item" },
                el("div", { class: "arch-worker-top" },
                  el("span", {}, `${c.subsystem} · ${c.role}`),
                  el("span", { class: "arch-badge model" }, c.model || c.harness || "model"),
                ),
                el("div", { class: "arch-worker-meta" },
                  [c.target_id, c.rung, fmtDuration(c.elapsed_s)].filter(Boolean).join(" · "),
                ),
              ),
            ),
          )
        : el("p", { class: "arch-worker-meta" }, "No tracked model subprocesses in flight right now (workers and runners update live)."),
      el("div", { class: "arch-section-label" }, "Latest entity handoffs"),
      el("ul", { class: "arch-entity-mini" },
        liveEntities.map((ent) =>
          el("li", {
            onclick: () => {
              const target = snap.loops.find((l) => l.id === ent.to_node)?.id || snap.loops.find((l) => l.id === ent.from_node)?.id;
              if (target) focusLoop(target, null);
            },
          },
            el("div", { class: "arch-worker-top" },
              el("span", {}, `${fmtEntityType(ent.entity_type)}`),
              el("span", { class: "arch-worker-meta" }, fmtAge(ent.at)),
            ),
            el("div", { class: "arch-worker-meta" }, `${ent.from_node} → ${ent.to_node} · ${ent.entity_id}`),
          ),
        ),
      ),
    );
  }

  function renderMobileDeck() {
    if (!mobileDeckEl || !state.snapshot) return;
    mobileDeckEl.replaceChildren(
      el("div", { class: "arch-section-label" }, "Quick loop focus"),
      ...state.snapshot.loops.map((lp) =>
        el("button", {
          type: "button",
          class: "lane-item",
          onclick: () => focusLoop(lp.id, null),
        },
          `${lp.name} · ${lp.active_count} active · ${lp.queue_depth} queued`,
          el("small", {}, lp.subtitle),
        ),
      ),
    );
  }

  // --- Operational Sub-Pages (#1244) ---
  function renderSubpageBody() {
    const snap = state.snapshot;
    if (!snap) {
      bodyEl.replaceChildren(el("p", { class: "empty" }, "Loading live architecture snapshot…"));
      return;
    }
    if (state.subpage === "models") renderModelsPage(snap);
    else if (state.subpage === "modalities") renderModalitiesPage(snap);
    else if (state.subpage === "flow") renderFlowPage(snap);
    else if (state.subpage === "stalls") renderStallsPage(snap);
  }

  function renderModelsPage(snap) {
    const spend = snap.summary.watcher_spend || {};
    bodyEl.replaceChildren(
      el("div", { class: "arch-grid-3" },
        snap.models.map((m) =>
          el("article", { class: "arch-card" },
            el("div", { class: "arch-card-head" },
              el("div", {},
                el("h3", {}, m.model),
                el("small", {}, `${m.harness}${m.effort ? ` · ${m.effort} effort` : ""}`),
              ),
              el("span", { class: `arch-badge ${m.active_calls > 0 ? "ok" : m.status !== "available" ? "warn" : ""}` },
                m.active_calls > 0 ? `${m.active_calls} live` : m.status,
              ),
            ),
            el("div", { class: "arch-badges" },
              m.roles.map((r) => el("span", { class: "arch-badge" }, r)),
            ),
            m.calls.length
              ? el("ul", { class: "arch-worker-list" },
                  m.calls.map((c) =>
                    el("li", { class: "arch-worker-item" },
                      el("div", { class: "arch-worker-top" },
                        el("span", {}, `${c.subsystem} · ${c.target_id || c.role}`),
                        el("span", { class: "arch-badge ok" }, fmtDuration(c.elapsed_s)),
                      ),
                      el("div", { class: "arch-worker-meta" },
                        [c.stage, c.rung, c.lane, c.pid ? `PID ${c.pid}` : null].filter(Boolean).join(" · "),
                      ),
                    ),
                  ),
                )
              : el("p", { class: "arch-worker-meta" }, "Ready / standing by"),
          ),
        ),
      ),
      el("section", { class: "arch-card" },
        el("div", { class: "arch-card-head" },
          el("div", {},
            el("h3", {}, "Active workers across all loops"),
            el("small", {}, `OpenAI watcher spend: $${Number(spend.spent_usd || 0).toFixed(2)} / $${Number(spend.daily_usd || 0).toFixed(0)} (${spend.phase || "available"})`),
          ),
        ),
        el("div", { class: "arch-grid-2" },
          snap.nodes.filter((n) => (n.workers || []).length > 0).map((n) =>
            el("div", { class: "arch-worker-item", onclick: () => selectNode(n.id) },
              el("div", { class: "arch-worker-top" },
                el("span", {}, n.label),
                el("span", { class: `arch-badge ${n.tone}` }, `${n.workers.length} worker${n.workers.length === 1 ? "" : "s"}`),
              ),
              el("ul", { class: "arch-entity-mini" },
                n.workers.map((w) =>
                  el("li", {}, `${w.label || w.id} · ${w.stage || "active"}${w.elapsed_s != null ? ` · ${fmtDuration(w.elapsed_s)}` : ""}`),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function renderModalitiesPage(snap) {
    const filtered = state.modalityFilter === "all"
      ? snap.modalities
      : snap.modalities.filter((m) => m.family.toLowerCase() === state.modalityFilter);

    bodyEl.replaceChildren(
      el("div", { class: "arch-filter-row" },
        ["all", "java", "bedrock"].map((fam) =>
          el("button", {
            type: "button",
            class: state.modalityFilter === fam ? "arch-subtab" : "secondary",
            "aria-selected": String(state.modalityFilter === fam),
            onclick: () => {
              state.modalityFilter = fam;
              renderModalitiesPage(snap);
            },
          }, fam === "all" ? "All 7 modalities" : `${fam[0].toUpperCase()}${fam.slice(1)} lanes`),
        ),
      ),
      el("div", { class: "arch-grid-2" },
        filtered.map((mod) =>
          el("article", { class: "arch-card" },
            el("div", { class: "arch-card-head" },
              el("div", {},
                el("h3", {}, mod.platform),
                el("small", {}, `${mod.family} · host: ${mod.host}${mod.revision ? ` · ${mod.revision.slice(0, 10)}` : ""}`),
              ),
              el("span", { class: `arch-badge ${mod.tone}` }, mod.state),
            ),
            el("div", { class: "arch-reading-box" },
              el("dl", {},
                el("dt", {}, "Slots"),
                el("dd", {}, `${mod.slots_used} / ${mod.slots_total}${mod.starting ? ` (${mod.starting} starting)` : ""}`),
                mod.memory_gib != null && el("dt", {}, "Host RAM"),
                mod.memory_gib != null && el("dd", {}, `${mod.memory_gib} GiB free${mod.memory_pressure != null ? ` · pressure ${mod.memory_pressure}` : ""}`),
                mod.disk_free_gib != null && el("dt", {}, "Host disk"),
                mod.disk_free_gib != null && el("dd", {}, `${mod.disk_free_gib} GiB free`),
                mod.scenario && el("dt", {}, "Scenario"),
                mod.scenario && el("dd", {}, mod.scenario),
                mod.reason && el("dt", {}, "Status detail"),
                mod.reason && el("dd", {}, mod.reason),
              ),
            ),
            mod.slots.length > 0 && el("div", {},
              el("div", { class: "arch-section-label" }, "Slot ownership"),
              el("div", { class: "arch-slot-strip" },
                mod.slots.map((s) => {
                  const roleClass = !s.occupied ? "" : s.role === "exam" ? "exam" : s.role === "dojo" ? "dojo" : "occupied";
                  const label = s.occupied ? `#${s.slot} ${s.role || "live"}` : `#${s.slot}`;
                  const title = s.occupied ? `${s.owner_script || "worker"} (${s.role || "active"})${s.target ? ` · ${s.target}` : ""}` : "Open slot";
                  return el("span", { class: `arch-slot-cell ${roleClass}`, title }, label);
                }),
              ),
            ),
            Object.keys(mod.work_mix || {}).length > 0 && el("div", { class: "arch-badges" },
              Object.entries(mod.work_mix).map(([k, v]) => el("span", { class: "arch-badge" }, `${k}: ${v}%`)),
            ),
            el("div", { class: "actions" },
              el("button", { type: "button", class: "secondary", onclick: () => selectNode(mod.id) }, "Inspect on map"),
            ),
          ),
        ),
      ),
    );
  }

  function renderFlowPage(snap) {
    const q = state.flowQuery.trim().toLowerCase();
    const kinds = Array.from(new Set(snap.recent_entities.map((e) => e.entity_type))).sort();
    const list = snap.recent_entities.filter((ent) => {
      if (state.entityFilter !== "all" && ent.entity_type !== state.entityFilter) return false;
      if (!q) return true;
      return `${ent.entity_type} ${ent.entity_id} ${ent.from_node} ${ent.to_node} ${ent.summary || ""} ${ent.lane || ""} ${ent.rung || ""}`.toLowerCase().includes(q);
    });

    bodyEl.replaceChildren(
      el("div", { class: "arch-filter-row" },
        el("input", {
          type: "search",
          placeholder: "Filter entity ID, loop, lane, rung…",
          value: state.flowQuery,
          oninput: (e) => {
            state.flowQuery = e.target.value;
            renderFlowPage(state.snapshot);
          },
        }),
        el("select", {
          "aria-label": "Entity type filter",
          onchange: (e) => {
            state.entityFilter = e.target.value;
            renderFlowPage(state.snapshot);
          },
        },
          el("option", { value: "all", selected: state.entityFilter === "all" ? "" : null }, "All types"),
          ...kinds.map((k) =>
            el("option", { value: k, selected: state.entityFilter === k ? "" : null }, fmtEntityType(k)),
          ),
        ),
      ),
      list.length
        ? el("ul", { class: "arch-flow-list" },
            list.map((ent) =>
              el("li", {
                class: "arch-flow-row",
                onclick: () => {
                  if (ent.record_id) {
                    openRecord(ent.record_id);
                    return;
                  }
                  const targetLoop = snap.loops.find((l) => l.id === ent.to_node)?.id || snap.loops.find((l) => l.id === ent.from_node)?.id;
                  if (targetLoop) focusLoop(targetLoop, null);
                },
              },
                el("span", { class: "arch-badge" }, fmtEntityType(ent.entity_type)),
                el("div", {},
                  el("div", { class: "arch-flow-route" }, `${ent.from_node} → ${ent.to_node} · ${ent.entity_id}`),
                  el("div", { class: "arch-flow-summary" },
                    [ent.status, ent.lane, ent.rung, ent.summary].filter(Boolean).join(" · "),
                  ),
                ),
                el("div", { class: "arch-flow-time" }, fmtAge(ent.at)),
              ),
            ),
          )
        : el("p", { class: "empty" }, "No entity flows match the current filter."),
    );
  }

  function renderStallsPage(snap) {
    bodyEl.replaceChildren(
      el("div", { class: "arch-grid-2" },
        el("section", { class: "arch-card" },
          el("div", { class: "arch-card-head" },
            el("div", {},
              el("h3", {}, `Active stalls, plateaus & alerts (${snap.stalls.length})`),
              el("small", {}, "Normalized across mixed subsystem timestamps & heartbeats"),
            ),
          ),
          snap.stalls.length
            ? el("ul", { class: "arch-worker-list" },
                snap.stalls.map((s) =>
                  el("li", { class: "arch-worker-item", onclick: () => focusLoop(s.loop_id, s.node_id) },
                    el("div", { class: "arch-worker-top" },
                      el("span", {}, s.label),
                      el("span", { class: `arch-badge ${s.severity}` }, s.stall_age_s ? `stale ${fmtDuration(s.stall_age_s)}` : s.kind),
                    ),
                    el("div", { class: "arch-worker-meta" }, s.reason),
                  ),
                ),
              )
            : el("p", { class: "arch-worker-meta" }, "No stalled heartbeats or blocked lanes detected."),
        ),
        el("section", { class: "arch-card" },
          el("div", { class: "arch-card-head" },
            el("div", {},
              el("h3", {}, `Queues & backpressure (${snap.summary.total_queue_depth} total)`),
              el("small", {}, "Click any queue to inspect its loop on the map"),
            ),
          ),
          el("ul", { class: "arch-worker-list" },
            snap.queues.map((q) =>
              el("li", { class: "arch-worker-item", onclick: () => focusLoop(q.loop, null) },
                el("div", { class: "arch-worker-top" },
                  el("span", {}, q.label),
                  el("span", { class: `arch-badge ${q.tone}` },
                    `${q.depth} queued${q.active ? ` · ${q.active} active` : ""}${q.blocked ? " · BACKPRESSURE" : ""}`,
                  ),
                ),
                el("meter", { class: "arch-meter", min: 0, max: Math.max(20, q.depth), low: 8, high: 25, optimum: 0, value: q.depth }),
              ),
            ),
          ),
        ),
      ),
    );
  }

  // --- Canvas Rendering & Interactions ---
  function zoomBy(factor, anchorX = null, anchorY = null) {
    const next = Math.max(0.55, Math.min(2.6, cam.targetScale * factor));
    if (anchorX !== null && anchorY !== null && canvasWrap) {
      const rect = canvasWrap.getBoundingClientRect();
      const cx = anchorX - rect.width / 2;
      const cy = anchorY - rect.height / 2;
      const ratio = next / cam.targetScale;
      cam.targetX = cx - (cx - cam.targetX) * ratio;
      cam.targetY = cy - (cy - cam.targetY) * ratio;
    }
    cam.targetScale = next;
  }

  function screenToWorld(sx, sy, w, h) {
    return {
      x: (sx - w / 2 - cam.x) / cam.scale + w / 2,
      y: (sy - h / 2 - cam.y) / cam.scale + h / 2,
    };
  }

  function hitTest(wx, wy) {
    for (let i = hitTargets.length - 1; i >= 0; i--) {
      const t = hitTargets[i];
      if (t.shape === "circle") {
        const dx = wx - t.x;
        const dy = wy - t.y;
        if (dx * dx + dy * dy <= t.r * t.r) return t;
      } else {
        if (wx >= t.x - t.w / 2 && wx <= t.x + t.w / 2 && wy >= t.y - t.h / 2 && wy <= t.y + t.h / 2) {
          return t;
        }
      }
    }
    return null;
  }

  function bindCanvasInteractions() {
    if (!canvasWrap) return;

    canvasWrap.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;
      canvasWrap.setPointerCapture(e.pointerId);
      cam.dragging = true;
      cam.dragMoved = false;
      cam.dragStartX = e.clientX;
      cam.dragStartY = e.clientY;
      cam.camStartX = cam.targetX;
      cam.camStartY = cam.targetY;
      canvasWrap.classList.add("dragging");
    });

    canvasWrap.addEventListener("pointermove", (e) => {
      const rect = canvasWrap.getBoundingClientRect();
      if (cam.dragging) {
        const dx = e.clientX - cam.dragStartX;
        const dy = e.clientY - cam.dragStartY;
        if (Math.hypot(dx, dy) > 4) cam.dragMoved = true;
        cam.targetX = cam.camStartX + dx;
        cam.targetY = cam.camStartY + dy;
        return;
      }
      const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
      const hit = hitTest(world.x, world.y);
      cam.hoveredId = hit ? hit.id : null;
      canvasWrap.classList.toggle("hovering", Boolean(hit));
    });

    const endDrag = (e) => {
      if (!cam.dragging) return;
      cam.dragging = false;
      canvasWrap.classList.remove("dragging");
      if (!cam.dragMoved) {
        const rect = canvasWrap.getBoundingClientRect();
        const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
        const hit = hitTest(world.x, world.y);
        if (hit) {
          if (hit.kind === "loop" || hit.kind === "portal") {
            focusLoop(hit.id, null);
          } else if (hit.kind === "node") {
            selectNode(hit.id);
          }
        }
      }
    };
    canvasWrap.addEventListener("pointerup", endDrag);
    canvasWrap.addEventListener("pointercancel", endDrag);

    canvasWrap.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = canvasWrap.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomBy(factor, e.clientX - rect.left, e.clientY - rect.top);
    }, { passive: false });

    canvasWrap.addEventListener("dblclick", (e) => {
      const rect = canvasWrap.getBoundingClientRect();
      const world = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
      const hit = hitTest(world.x, world.y);
      if (!hit) {
        if (state.focusLoop) focusLoop(null, null);
        else resetCamera();
      }
    });

    // Touch pinch-to-zoom support for iPhone/iPad Safari
    canvasWrap.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2) {
        cam.pinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        cam.pinchScale = cam.targetScale;
      }
    }, { passive: true });

    canvasWrap.addEventListener("touchmove", (e) => {
      if (e.touches.length === 2 && cam.pinchDist > 0) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        cam.targetScale = Math.max(0.55, Math.min(2.6, cam.pinchScale * (dist / cam.pinchDist)));
      }
    }, { passive: true });
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  function drawCanvas(nowMs) {
    if (!canvasEl || !ctx || !canvasWrap || state.subpage !== "map") return;
    const rect = canvasWrap.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width));
    const h = Math.max(300, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvasEl.width !== w * dpr || canvasEl.height !== h * dpr) {
      canvasEl.width = w * dpr;
      canvasEl.height = h * dpr;
    }

    // Smooth spring camera interpolation
    cam.x += (cam.targetX - cam.x) * 0.16;
    cam.y += (cam.targetY - cam.y) * 0.16;
    cam.scale += (cam.targetScale - cam.scale) * 0.16;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle blueprint constellation rings
    ctx.save();
    ctx.translate(w / 2 + cam.x, h / 2 + cam.y);
    ctx.scale(cam.scale, cam.scale);
    ctx.translate(-w / 2, -h / 2);

    ctx.strokeStyle = "rgba(120, 92, 68, 0.14)";
    ctx.lineWidth = 1;
    for (const radius of [125, 225, 330]) {
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, radius, 0, Math.PI * 2);
      ctx.stroke();
    }

    const snap = state.snapshot;
    hitTargets = [];
    if (!snap) {
      ctx.fillStyle = "#cab7a4";
      ctx.font = '600 14px "Avenir Next", "Helvetica Neue", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("Connecting to live QA architecture telemetry…", w / 2, h / 2);
      ctx.restore();
      ctx.restore();
      return;
    }

    const reduced = REDUCED_MOTION();
    const phase = nowMs * 0.001;
    const edgeAnchors = new Map();

    if (!state.focusLoop) {
      // LEVEL 0: UNIVERSE CONSTELLATION
      const loopCoords = new Map();
      const scaleX = w / 1000;
      const scaleY = h / 620;
      for (const lp of snap.loops) {
        const lx = lp.pos.x * scaleX;
        const ly = lp.pos.y * scaleY;
        loopCoords.set(lp.id, { x: lx, y: ly });
      }

      // Draw inter-loop edges
      const edges = visibleEdges(snap);
      for (const edge of edges) {
        const a = loopCoords.get(edge.from_loop);
        const b = loopCoords.get(edge.to_loop);
        if (!a || !b) continue;
        const cp = controlPoint(a, b, edge.from_loop < edge.to_loop ? 0.14 : -0.14);
        edgeAnchors.set(edge.id, { a, cp, b });
        const color = entityColor(edge.entity_type);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(cp.x, cp.y, b.x, b.y);
        ctx.strokeStyle = edge.active ? `${color}88` : "rgba(130, 104, 82, 0.25)";
        ctx.lineWidth = edge.active ? 2.1 : 1.1;
        ctx.stroke();

        // Midpoint directional chevron
        const mid = bezierPoint(a, cp, b, 0.52);
        const ahead = bezierPoint(a, cp, b, 0.56);
        const ang = Math.atan2(ahead.y - mid.y, ahead.x - mid.x);
        ctx.save();
        ctx.translate(mid.x, mid.y);
        ctx.rotate(ang);
        ctx.fillStyle = edge.active ? color : "rgba(155, 132, 112, 0.45)";
        ctx.beginPath();
        ctx.moveTo(5, 0);
        ctx.lineTo(-4, -3.5);
        ctx.lineTo(-4, 3.5);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Draw animated entity packets (one-shot bursts retire cleanly at t >= 1)
      if (!reduced) {
        const surviving = [];
        for (const p of particles) {
          const geom = edgeAnchors.get(p.edgeId);
          if (!geom) {
            if (!p.oneShot) surviving.push(p);
            continue;
          }
          if (!state.paused) p.t += p.speed * 0.016;
          if (p.oneShot && p.t >= 1) continue;
          if (!p.oneShot) p.t %= 1;
          surviving.push(p);
          const pt = bezierPoint(geom.a, geom.cp, geom.b, p.t);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, p.radius * (p.oneShot ? 2.6 : 1.9), 0, Math.PI * 2);
          ctx.fillStyle = `${p.color}${p.oneShot ? "55" : "2c"}`;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, p.radius, 0, Math.PI * 2);
          ctx.fillStyle = p.color;
          ctx.fill();
        }
        particles = surviving;
      }

      // Draw Loop constellation nodes
      for (const lp of snap.loops) {
        const pt = loopCoords.get(lp.id);
        const isCenter = lp.id === "execution-fleet";
        const r = isCenter ? Math.min(64, w * 0.075) : Math.min(52, w * 0.06);
        const tone = TONE_HEX[lp.tone] || TONE_HEX.idle;
        const hovered = cam.hoveredId === lp.id;
        const spotlit = state.ambient && spotlightLoop === lp.id && nowMs < spotlightUntil;

        hitTargets.push({ kind: "loop", id: lp.id, shape: "circle", x: pt.x, y: pt.y, r: r + 8 });

        // Outer pulse ring ONLY on fresh bursts or loops with live active edges/calls
        const hasLiveEdge = edges.some((e) => e.active && (e.from_loop === lp.id || e.to_loop === lp.id));
        if ((spotlit || hasLiveEdge) && !reduced) {
          const pulse = ((phase * 0.75 + (isCenter ? 0 : 0.4)) % 1);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r + 5 + pulse * 18, 0, Math.PI * 2);
          ctx.strokeStyle = `${tone}${Math.round((1 - pulse) * (spotlit ? 190 : 95)).toString(16).padStart(2, "0")}`;
          ctx.lineWidth = spotlit ? 2.5 : 1.4;
          ctx.stroke();
        }

        // Glow backdrop
        const grad = ctx.createRadialGradient(pt.x, pt.y, r * 0.15, pt.x, pt.y, r * 1.35);
        grad.addColorStop(0, `${tone}30`);
        grad.addColorStop(1, "rgba(26,21,17,0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r * 1.35, 0, Math.PI * 2);
        ctx.fill();

        // Main loop body
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
        ctx.fillStyle = hovered ? "#37281e" : "#261c15";
        ctx.fill();
        ctx.lineWidth = hovered || spotlit ? 2.6 : 1.8;
        ctx.strokeStyle = hovered ? "#f6ca8f" : tone;
        ctx.stroke();

        // Orbital dots representing internal sub-nodes
        const members = snap.nodes.filter((n) => n.loop === lp.id);
        members.forEach((m, idx) => {
          const a = (idx / members.length) * Math.PI * 2 - Math.PI / 2 + (reduced ? 0 : phase * 0.12);
          const ox = pt.x + Math.cos(a) * (r - 8);
          const oy = pt.y + Math.sin(a) * (r - 8);
          ctx.beginPath();
          ctx.arc(ox, oy, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = TONE_HEX[m.tone] || TONE_HEX.idle;
          ctx.fill();
        });

        // Label & live counters
        ctx.fillStyle = "#fbefe2";
        ctx.font = `700 ${isCenter ? 13 : 12}px "Avenir Next", "Helvetica Neue", sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(lp.short, pt.x, pt.y - 3);

        ctx.fillStyle = tone;
        ctx.font = '600 10.5px "Avenir Next", "Helvetica Neue", sans-serif';
        ctx.fillText(`${lp.active_count} active · ${lp.queue_depth} q`, pt.x, pt.y + 13);

        // Stall beacon badge
        if (lp.stall_count > 0) {
          ctx.beginPath();
          ctx.arc(pt.x + r * 0.72, pt.y - r * 0.72, 10, 0, Math.PI * 2);
          ctx.fillStyle = lp.tone === "bad" ? "#ffa89c" : "#f1b669";
          ctx.fill();
          ctx.fillStyle = "#24160e";
          ctx.font = '800 10px "Avenir Next", sans-serif';
          ctx.fillText(String(lp.stall_count), pt.x + r * 0.72, pt.y - r * 0.72 + 3.5);
        }
      }
    } else {
      // LEVEL 1: LOOP FOCUS CIRCUIT
      const loopObj = snap.loops.find((l) => l.id === state.focusLoop);
      const members = snap.nodes.filter((n) => n.loop === state.focusLoop);
      const positions = computeLoopCircuitLayout(members, w, h);

      // Neighbor boundary portals along top/bottom edges
      const neighborIds = Array.from(new Set(
        snap.edges
          .filter((e) => !e.intra && (e.from_loop === state.focusLoop || e.to_loop === state.focusLoop))
          .map((e) => (e.from_loop === state.focusLoop ? e.to_loop : e.from_loop)),
      ));
      const portalPos = new Map();
      neighborIds.forEach((nid, idx) => {
        const px = neighborIds.length === 1 ? w / 2 : 95 + (idx / (neighborIds.length - 1)) * (w - 190);
        const py = 36;
        portalPos.set(nid, { x: px, y: py });
      });

      // Draw edges (intra-loop + boundary portal connections)
      const edges = visibleEdges(snap);
      const seenPortalPairs = new Set();
      for (const edge of edges) {
        const a = edge.from_loop === state.focusLoop ? positions.get(edge.from) : portalPos.get(edge.from_loop);
        const b = edge.to_loop === state.focusLoop ? positions.get(edge.to) : portalPos.get(edge.to_loop);
        if (!a || !b) continue;
        const pairKey = [edge.from, edge.to].sort().join("|");
        const curveSign = seenPortalPairs.has(pairKey) ? -1 : 1;
        seenPortalPairs.add(pairKey);
        const cp = controlPoint(a, b, (edge.intra ? 0.16 : 0.1) * curveSign);
        edgeAnchors.set(edge.id, { a, cp, b });
        const color = entityColor(edge.entity_type);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(cp.x, cp.y, b.x, b.y);
        ctx.strokeStyle = edge.active ? `${color}99` : "rgba(130, 104, 82, 0.3)";
        ctx.lineWidth = edge.intra ? 2.1 : 1.3;
        if (!edge.intra) ctx.setLineDash([5, 5]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (edge.intra) {
          const mid = bezierPoint(a, cp, b, 0.5);
          ctx.fillStyle = "rgba(251, 239, 226, 0.72)";
          ctx.font = '600 9.5px "Avenir Next", sans-serif';
          ctx.textAlign = "center";
          ctx.fillText(edge.label, mid.x, mid.y - 5);
        }
      }

      // Animated entity packets inside focused loop (one-shot bursts retire at t >= 1)
      if (!reduced) {
        const surviving = [];
        for (const p of particles) {
          const geom = edgeAnchors.get(p.edgeId);
          if (!geom) {
            if (!p.oneShot) surviving.push(p);
            continue;
          }
          if (!state.paused) p.t += p.speed * 0.016;
          if (p.oneShot && p.t >= 1) continue;
          if (!p.oneShot) p.t %= 1;
          surviving.push(p);
          const pt = bezierPoint(geom.a, geom.cp, geom.b, p.t);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, p.radius * (p.oneShot ? 2.4 : 1.9), 0, Math.PI * 2);
          ctx.fillStyle = `${p.color}${p.oneShot ? "55" : "2c"}`;
          ctx.fill();
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, p.radius, 0, Math.PI * 2);
          ctx.fillStyle = p.color;
          ctx.fill();
        }
        particles = surviving;
      }

      // Draw neighbor portals
      for (const nid of neighborIds) {
        const pt = portalPos.get(nid);
        const nlp = snap.loops.find((l) => l.id === nid);
        if (!pt || !nlp) continue;
        const pw = 118;
        const ph = 28;
        hitTargets.push({ kind: "portal", id: nid, shape: "rect", x: pt.x, y: pt.y, w: pw, h: ph });
        roundRect(ctx, pt.x - pw / 2, pt.y - ph / 2, pw, ph, 14);
        ctx.fillStyle = cam.hoveredId === nid ? "#3a2a1e" : "#221914";
        ctx.fill();
        ctx.strokeStyle = TONE_HEX[nlp.tone] || "#6e5540";
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.fillStyle = "#cab7a4";
        ctx.font = '650 10.5px "Avenir Next", sans-serif';
        ctx.textAlign = "center";
        ctx.fillText(`↗ ${nlp.short}`, pt.x, pt.y + 3.5);
      }

      // Draw internal module cards
      const cardW = Math.min(182, Math.max(138, (w - 80) / Math.min(4, Math.max(2, members.length)) - 18));
      const cardH = 84;
      for (const m of members) {
        const pt = positions.get(m.id);
        if (!pt) continue;
        const tone = TONE_HEX[m.tone] || TONE_HEX.idle;
        const selected = state.selectedNode === m.id;
        const hovered = cam.hoveredId === m.id;
        hitTargets.push({ kind: "node", id: m.id, shape: "rect", x: pt.x, y: pt.y, w: cardW, h: cardH });

        roundRect(ctx, pt.x - cardW / 2, pt.y - cardH / 2, cardW, cardH, 12);
        ctx.fillStyle = selected ? "#3d2c20" : hovered ? "#32241b" : "#261c15";
        ctx.fill();
        ctx.lineWidth = selected ? 2.6 : hovered ? 2.1 : 1.5;
        ctx.strokeStyle = selected ? "#f6ca8f" : tone;
        ctx.stroke();

        // Status dot
        ctx.beginPath();
        ctx.arc(pt.x - cardW / 2 + 14, pt.y - cardH / 2 + 18, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = tone;
        ctx.fill();

        // Title
        ctx.fillStyle = "#fbefe2";
        ctx.font = '700 11.5px "Avenir Next", sans-serif';
        ctx.textAlign = "left";
        const title = m.label.length > 21 ? `${m.label.slice(0, 20)}…` : m.label;
        ctx.fillText(title, pt.x - cardW / 2 + 24, pt.y - cardH / 2 + 22);

        // Model / Harness line
        ctx.fillStyle = m.model ? "#a8c7e8" : "#cab7a4";
        ctx.font = '600 10px "Avenir Next", sans-serif';
        const sub = m.model ? `${m.model}${m.effort ? ` (${m.effort})` : ""}` : (m.harness || m.kind);
        ctx.fillText(sub.slice(0, 24), pt.x - cardW / 2 + 14, pt.y + 2);

        // Counters / Slots line
        ctx.fillStyle = tone;
        ctx.font = '650 10px "Avenir Next", sans-serif';
        const slotStr = m.metrics?.slots_total ? `slots ${m.metrics.slots_used}/${m.metrics.slots_total}` : `${m.active_count} active · ${m.queue_depth} q`;
        ctx.fillText(`${m.state} · ${slotStr}`.slice(0, 26), pt.x - cardW / 2 + 14, pt.y + 22);
      }

      // Loop title watermark at bottom-left
      if (loopObj) {
        ctx.fillStyle = "rgba(246, 202, 143, 0.72)";
        ctx.font = '700 12px "Avenir Next", sans-serif';
        ctx.textAlign = "left";
        ctx.fillText(`${loopObj.name} — ${members.length} modules`, 16, h - 16);
      }
    }

    ctx.restore();
    ctx.restore();
  }

  function startAnimationLoop() {
    cancelAnimationFrame(rafId);
    const frame = (nowMs) => {
      if (state.disposed || state.subpage !== "map") return;
      drawCanvas(nowMs);
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  }

  function renderAll() {
    renderHeader();
    renderSubnav();
    renderVitals();
    renderStallStrip();
    if (state.subpage === "map") {
      mountMapView();
    } else {
      cancelAnimationFrame(rafId);
      canvasWrap = null;
      canvasEl = null;
      ctx = null;
      renderSubpageBody();
    }
  }

  // Keyboard shortcuts
  function onKeyDown(e) {
    if (e.target && ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "0") {
      focusLoop(null, null);
    } else if (e.key >= "1" && e.key <= "7" && state.snapshot?.loops) {
      const target = state.snapshot.loops[Number(e.key) - 1];
      if (target) focusLoop(target.id, null);
    } else if (e.key === "Escape") {
      if (state.selectedNode) {
        state.selectedNode = null;
        syncHash();
        renderMapChrome();
        renderInspector();
      } else if (state.focusLoop) {
        focusLoop(null, null);
      }
    } else if (e.key === " " && state.subpage === "map") {
      e.preventDefault();
      togglePause();
    }
  }
  document.addEventListener("keydown", onKeyDown);

  // 1s UI freshness clock
  clockTimer = setInterval(() => {
    if (!state.disposed && state.snapshot) renderHeader();
  }, 1000);

  renderAll();
  startStream();

  return {
    element: root,
    setRoute,
    dispose() {
      state.disposed = true;
      stopStream();
      clearInterval(clockTimer);
      cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", onKeyDown);
    },
  };
}

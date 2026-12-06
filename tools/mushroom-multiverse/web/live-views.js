export function createLiveViews({el, api}) {
  const selector = el("select", {"aria-label":"Gameplay run", disabled:""});
  const toggle = el("button", {type:"button", class:"secondary", disabled:""}, "Pause");
  const status = el("p", {class:"muted live-frame-status", role:"status"}, "Checking for active Java games…");
  const timestamp = el("time", {class:"muted"});
  const screen = el("div", {class:"live-game-screen"}, el("p", {}, "A game frame will appear here."));
  const thinking = el("p", {class:"live-game-thinking", "aria-label":"Controller decision", hidden:""});
  const debug = el("ul", {class:"live-game-debug", "aria-label":"Controller and Mushroom", hidden:""});
  const health = el("p", {class:"muted", "aria-label":"Fleet health", hidden:""});
  const hosts = el("ul", {class:"live-game-debug", "aria-label":"Java benchmark hosts", hidden:""});
  const element = el("section", {class:"live-gameplay"},
    el("div", {class:"heading-row"}, el("h2", {}, "Live gameplay"), timestamp),
    hosts, health,
    el("div", {class:"live-game-controls"}, selector, toggle),
    thinking, screen, debug, status);

  let closed = false, paused = false, selected = "", listVersion = "";
  let listTimer, frameTimer, pending = null, frameCounter = 0, lastFrameAt = 0, views = [];

  function showDebug() {
    const view = views.find(view => view.id === selected);
    const decision = view?.thinking ?? "";
    if (thinking.textContent !== decision) thinking.textContent = decision;
    thinking.hidden = !decision;
    const lines = (view?.debug_lines ?? []).filter(line => line !== `Decision · ${decision}` && line !== decision
      && !(line.match(/^(Avatar|Mushroom) · /) && decision.endsWith(line)));
    debug.replaceChildren(...lines.map(line => el("li", {}, line)));
    debug.hidden = lines.length === 0;
  }

  function showHosts(rows) {
    const labels = rows.map(host => {
      if (host.status === "offline" && host.reason) return `${host.label} · offline (${host.reason})`;
      const stats = [`${host.active ?? "—"}/${host.slots} active`];
      if (host.starting) stats.push(`${host.starting} starting`);
      if (host.available_gib != null) stats.push(`${host.available_gib} GiB available`);
      return `${host.label} · ${host.status} · ${stats.join(" · ")}`;
    });
    hosts.replaceChildren(...labels.map(label => el("li", {}, label)));
    hosts.hidden = !labels.length;
  }

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function stopFrame() {
    clearTimeout(frameTimer);
    if (pending) {
      pending.onload = pending.onerror = null;
      pending.removeAttribute("src");
      pending = null;
    }
  }

  function draw() {
    if (closed || paused || document.hidden || !selected || pending) return;
    const view = views.find(view => view.id === selected);
    if (view?.frame_available === false) {
      screen.replaceChildren(el("p", {}, "Live screenshot unavailable for this run."));
      setStatus(`Live · ${view.platform}`);
      return;
    }
    const next = el("img", {alt:"Live first-person view of the Minecraft player"});
    pending = next;
    next.onload = () => {
      if (closed || pending !== next) return;
      pending = null;
      screen.replaceChildren(next);
      lastFrameAt = Date.now();
      timestamp.dateTime = new Date(lastFrameAt).toISOString();
      timestamp.textContent = new Date(lastFrameAt).toLocaleTimeString();
      setStatus(`Live · ${view?.platform ?? "Java"}`);
      frameTimer = setTimeout(draw, view?.platform === "Windows · Java" ? 3000 : 350);
    };
    next.onerror = () => {
      if (closed || pending !== next) return;
      pending = null;
      if (Date.now() - lastFrameAt > 2000) setStatus("Waiting for a fresh frame…");
      frameTimer = setTimeout(draw, view?.platform === "Windows · Java" ? 3000 : 700);
    };
    next.src = "./api/live-views/" + encodeURIComponent(selected) + "/frame?" + (++frameCounter);
  }

  function select(id) {
    stopFrame();
    selected = id;
    showDebug();
    lastFrameAt = 0;
    timestamp.textContent = "";
    timestamp.removeAttribute("datetime");
    screen.replaceChildren(el("p", {}, "A game frame will appear here."));
    setStatus(id ? (paused ? "Paused" : "Waiting for a fresh frame…") : "No Java runs are broadcasting right now.");
    draw();
  }

  async function refresh() {
    if (closed) return;
    try {
      const response = await api("live-views");
      if (closed) return;
      const previous = views.find(view => view.id === selected);
      views = response.views;
      showHosts(response.hosts ?? []);
      health.hidden = !(response.health ?? []).length;
      health.textContent = health.hidden ? "" : "Dumb-seconds per logged hour · "
        + response.health.map(row => [row.host,
          row.dumb_seconds_per_hour == null ? "" : `${row.dumb_seconds_per_hour}s stalled (${row.runs} runs)`,
          row.trapped_share == null ? "" : `${Math.round(row.trapped_share * 100)}% of movement trapped`]
          .filter(Boolean).join(" ")).join(" · ");
      const signature = JSON.stringify(views.map(({id, title}) => ({id, title})));
      if (signature !== listVersion) {
        listVersion = signature;
        const options = views.map(view => el("option", {value:view.id}, `${view.title} · ${view.platform} · ${view.id}`));
        selector.replaceChildren(...(options.length ? options : [el("option", {value:""}, "No live runs")]));
        selector.disabled = toggle.disabled = !views.length;
        const id = views.some(view => view.id === selected) ? selected : views[0]?.id ?? "";
        selector.value = id;
        if (id !== selected || !id) select(id);
      }
      showDebug();
      const current = views.find(view => view.id === selected);
      if (current?.id === previous?.id && previous?.frame_available === false && current.frame_available) draw();
    } catch {
      if (!closed && !selected) setStatus("The live run list is unavailable. Retrying…");
    } finally {
      if (!closed) listTimer = setTimeout(refresh, 5000);
    }
  }

  selector.addEventListener("change", () => select(selector.value));
  toggle.addEventListener("click", () => {
    paused = !paused;
    toggle.textContent = paused ? "Resume" : "Pause";
    if (paused) {
      stopFrame();
      setStatus("Paused");
    } else {
      draw();
    }
  });

  function visibilityChanged() {
    if (document.hidden) stopFrame();
    else draw();
  }

  document.addEventListener("visibilitychange", visibilityChanged);
  refresh();
  return {element, dispose() {
    closed = true;
    clearTimeout(listTimer);
    stopFrame();
    document.removeEventListener("visibilitychange", visibilityChanged);
  }};
}

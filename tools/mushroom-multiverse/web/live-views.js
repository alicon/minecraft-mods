export function createLiveViews({el, api}) {
  const selector = el("select", {"aria-label":"Gameplay run", disabled:""});
  const toggle = el("button", {type:"button", class:"secondary", disabled:""}, "Pause");
  const status = el("p", {class:"muted live-frame-status", role:"status"}, "Checking for active Java games…");
  const timestamp = el("time", {class:"muted"});
  const screen = el("div", {class:"live-game-screen"}, el("p", {}, "A game frame will appear here."));
  const element = el("section", {class:"live-gameplay"},
    el("div", {class:"heading-row"}, el("h2", {}, "Live gameplay"), timestamp),
    el("div", {class:"live-game-controls"}, selector, toggle),
    screen, status);

  let closed = false, paused = false, selected = "", listVersion = "";
  let listTimer, frameTimer, pending = null, frameCounter = 0, lastFrameAt = 0;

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
    const next = el("img", {alt:"Live first-person view of the Minecraft player"});
    pending = next;
    next.onload = () => {
      if (closed || pending !== next) return;
      pending = null;
      screen.replaceChildren(next);
      lastFrameAt = Date.now();
      timestamp.dateTime = new Date(lastFrameAt).toISOString();
      timestamp.textContent = new Date(lastFrameAt).toLocaleTimeString();
      setStatus("Live · Mac Java");
      frameTimer = setTimeout(draw, 350);
    };
    next.onerror = () => {
      if (closed || pending !== next) return;
      pending = null;
      if (Date.now() - lastFrameAt > 2000) setStatus("Waiting for a fresh frame…");
      frameTimer = setTimeout(draw, 700);
    };
    next.src = "./api/live-views/" + encodeURIComponent(selected) + "/frame?" + (++frameCounter);
  }

  function select(id) {
    stopFrame();
    selected = id;
    lastFrameAt = 0;
    timestamp.textContent = "";
    timestamp.removeAttribute("datetime");
    screen.replaceChildren(el("p", {}, "A game frame will appear here."));
    setStatus(id ? (paused ? "Paused" : "Waiting for a fresh frame…") : "No Mac Java runs are broadcasting right now.");
    draw();
  }

  async function refresh() {
    if (closed) return;
    try {
      const {views} = await api("live-views");
      if (closed) return;
      const signature = JSON.stringify(views);
      if (signature !== listVersion) {
        listVersion = signature;
        const options = views.map(view => el("option", {value:view.id}, `${view.title} · ${view.id}`));
        selector.replaceChildren(...(options.length ? options : [el("option", {value:""}, "No live runs")]));
        selector.disabled = toggle.disabled = !views.length;
        const id = views.some(view => view.id === selected) ? selected : views[0]?.id ?? "";
        selector.value = id;
        if (id !== selected || !id) select(id);
      }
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

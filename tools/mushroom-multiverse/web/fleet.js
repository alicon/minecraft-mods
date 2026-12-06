// The status strip under the header: is the whole fleet doing its job? Refreshes every 30 seconds.
const STATE_WORD = {ok: "OK", warn: "Check", bad: "Problem", off: "Paused"};

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  element.append(...children.filter((child) => child !== null && child !== undefined));
  return element;
}

function chip(item) {
  const label = node("span", {class: "fleet-label"}, item.label);
  const word = node("span", {class: "fleet-word"}, STATE_WORD[item.state] || item.state);
  // Problems and checks show their detail inline; healthy items keep it in the tooltip to stay quiet.
  const detail = item.state === "warn" || item.state === "bad" ? node("span", {class: "fleet-detail"}, item.detail) : null;
  const attributes = {class: `fleet-chip ${item.state}`, title: `${item.label}: ${item.detail}`};
  if (item.link) return node("a", {...attributes, href: item.link, target: "_blank", rel: "noopener"}, node("span", {class: "fleet-dot", "aria-hidden": "true"}), label, word, detail);
  return node("span", attributes, node("span", {class: "fleet-dot", "aria-hidden": "true"}), label, word, detail);
}

async function refresh() {
  const strip = document.getElementById("fleet");
  if (!strip) return;
  try {
    const response = await fetch("./api/fleet-status");
    if (!response.ok) throw new Error(String(response.status));
    const status = await response.json();
    const problems = status.checks.filter((item) => item.state === "warn" || item.state === "bad");
    const summary = node("span", {class: `fleet-overall ${status.overall.state}`},
      node("span", {class: "fleet-dot", "aria-hidden": "true"}), status.overall.label,
      problems.length ? node("span", {class: "fleet-count"}, ` · ${problems.length} to look at`) : null);
    // Problems first so the eye lands on them, then everything that's fine.
    const order = {bad: 0, warn: 1, ok: 2, off: 3};
    const chips = [...status.checks].sort((a, b) => order[a.state] - order[b.state]).map(chip);
    strip.replaceChildren(summary, node("div", {class: "fleet-chips"}, ...chips));
    strip.dataset.state = status.overall.state;
  } catch (error) {
    strip.replaceChildren(node("span", {class: "fleet-overall bad"}, node("span", {class: "fleet-dot", "aria-hidden": "true"}),
      "Fleet status unavailable"));
  }
}

refresh();
setInterval(refresh, 30_000);

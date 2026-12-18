// Keep a hard safety priority. History can break close calls, never override an emergency.
const unit = (value, fallback) => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
export function chooseSkill(requests, { danger, urgent, rung }) {
  const proposals = [];
  function offer(source, name, urgency, prior, handle) {
    const rate = unit(prior, 0.5);
    proposals.push({ source, name, urgency, rate, handle, score: urgency + 0.2 * (rate - 0.5) });
  }
  if (danger) offer('reflex', 'protect', 2);
  offer('rules', 'continue', urgent ? 0.85 : 0.4, requests[0]?.request.history?.rules);
  for (const { handle, request } of requests) {
    const source = request.source === 'slow' ? 'slow' : 'fast';
    offer(source, request.name, unit(request.urgency, 0.6), request.history?.[source], handle);
  }
  const best = proposals.reduce((a, b) => b.score > a.score ? b : a);
  return { rung, proposals, winner: best.source, selected: best.handle,
    reason: danger ? 'immediate danger' : 'urgency and rung history' };
}

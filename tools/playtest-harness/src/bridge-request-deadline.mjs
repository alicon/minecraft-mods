const DEFAULT_REQUEST_MS = 20_000;
const DEFAULT_WALK_TICKS = 400;
const MAX_WALK_TICKS = 600;
const BRIDGE_TICK_MS = 50;

// GoToTool allows five seconds beyond its tick budget, and crosses the
// game thread before and after walking (up to three seconds each).
const WALK_OVERHEAD_MS = 12_000;

export function bridgeRequestTimeout(method, params) {
  if (method !== 'tools/call' || params?.name !== 'go_to') return DEFAULT_REQUEST_MS;

  const ticks = Math.trunc(Number(params.arguments?.maxTicks ?? DEFAULT_WALK_TICKS));
  if (!Number.isFinite(ticks) || ticks < 1 || ticks > MAX_WALK_TICKS) return DEFAULT_REQUEST_MS;

  return Math.max(DEFAULT_REQUEST_MS, ticks * BRIDGE_TICK_MS + WALK_OVERHEAD_MS);
}

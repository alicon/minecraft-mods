const DEFAULT_REQUEST_MS = 20_000;
const DEFAULT_WALK_TICKS = 400;
const DEFAULT_BREAK_TICKS = 200;
const MAX_ACTION_TICKS = 600;
const BRIDGE_TICK_MS = 50;

// GoToTool allows five seconds beyond its tick budget, and crosses the
// game thread before and after walking (up to three seconds each).
const WALK_OVERHEAD_MS = 12_000;

// uS8Uf5: let the native break finish its tick budget and five-second wait,
// including one game-thread call (up to three seconds) and time to reply.
const BREAK_OVERHEAD_MS = 9_000;

export function bridgeRequestTimeout(method, params) {
  if (method !== 'tools/call' || !['go_to', 'break_block'].includes(params?.name)) return DEFAULT_REQUEST_MS;

  const walking = params.name === 'go_to';
  const ticks = Math.trunc(Number(params.arguments?.maxTicks ?? (walking ? DEFAULT_WALK_TICKS : DEFAULT_BREAK_TICKS)));
  if (!Number.isFinite(ticks) || ticks < 1 || ticks > MAX_ACTION_TICKS) return DEFAULT_REQUEST_MS;

  const overhead = walking ? WALK_OVERHEAD_MS : BREAK_OVERHEAD_MS;
  return Math.max(DEFAULT_REQUEST_MS, ticks * BRIDGE_TICK_MS + overhead);
}

// A short jump toward the goal when native walking stalls on an ordinary obstacle (#301 dojo finding).
// Allowlist only: hop when go_to stopped against a solid block or ran out of time, never on hazards.

const HOPPABLE = /^(?:blocked by minecraft:[a-z0-9_]+ at -?\d+,-?\d+,-?\d+(?: \((?:feet|head)\))?|timed out)/;
const HAZARD = /lava|water|fire|magma|drop|cliff|void|damage|interrupted|_leaves|_door|_fence|_gate|cactus|berry|powder_snow/;

export function canHopToward(result) {
  const reason = String(result?.reason ?? '');
  return !result?.arrived && HOPPABLE.test(reason) && !HAZARD.test(reason);
}

export function headingTo(from, to) {
  return Math.atan2(-(to.x - from.x), to.z - from.z) * 180 / Math.PI;
}

/** One forward jump toward `target` ({x, z}); returns the move result. */
export function hopToward(action, from, target, ticks = 12) {
  return action('move', { yaw: headingTo(from, target), forward: true, jump: true, ticks });
}

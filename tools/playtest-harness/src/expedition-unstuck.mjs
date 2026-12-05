import { AGILITY, headingTo, steerToward } from './expedition-agility.mjs';

export { headingTo };

// A short jump toward the goal when native walking stalls on an ordinary obstacle (#301 dojo finding).
// Allowlist only: hop when go_to stopped against a solid block or ran out of time, never on hazards.

// Real go_to stalls (40 recent runs): "timed out N blocks away", "blocked by minecraft:X at x,y,z",
// "stuck N blocks away: blocked by minecraft:X". A "stuck ... no block directly ahead (a gap...)" is not hoppable.
const HOPPABLE = /^(?:blocked by minecraft:[a-z0-9_]+ at -?\d+,-?\d+,-?\d+(?: \((?:feet|head)\))?|timed out|stuck [\d.]+ blocks away: blocked by minecraft:[a-z0-9_]+)/;
const HAZARD = /lava|water|fire|magma|drop|cliff|void|damage|interrupted|_leaves|_door|_fence|_gate|cactus|berry|powder_snow/;

export function canHopToward(result) {
  const reason = String(result?.reason ?? '');
  return !result?.arrived && HOPPABLE.test(reason) && !HAZARD.test(reason);
}

/** One forward jump toward `target` ({x, z}); returns the move result. */
export function hopToward(action, from, target, ticks = AGILITY.hopTicks) {
  return steerToward(action, from, target, { jump: true, look: AGILITY.turnWithTravel, ticks });
}

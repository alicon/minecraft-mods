// Skill dojo (#301) drill 1: walk to a gold marker about 20 blocks away on natural terrain.
// The walking strategy is a parameter set so the dojo optimizer can anneal it.
import { canHopToward, hopToward } from './expedition-unstuck.mjs';

const SOFT = /^minecraft:(?:dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|sand|red_sand|gravel|clay|snow_block|moss_block|mud)$/;
const BLOCKED_AT = /blocked by (minecraft:[a-z0-9_]+) at (-?\d+),(-?\d+),(-?\d+)/;

/** Breaks a soft blocking block and the one above it (head room), so the walk can tunnel straight on. */
export async function digThrough(action, result) {
  const match = BLOCKED_AT.exec(String(result?.reason ?? ''));
  if (!match || !SOFT.test(match[1])) return false;
  const [x, y, z] = match.slice(2).map(Number);
  const broken = (await action('break_block', { pos: [x, y, z], maxTicks: 30 }))?.broken;
  if (broken) await action('break_block', { pos: [x, y + 1, z], maxTicks: 30 }).catch(() => null);
  return Boolean(broken);
}

export const PRODUCTION_WALK = Object.freeze({
  // How the production Rules controller walks today: a pitch-only look, then one long go_to.
  preTurn: false, // turn the camera to face the goal before each walking segment
  segmentTicks: 110, // go_to maxTicks per segment
  pitch: 4,
  stopDistance: 0.3,
  waypointSpacing: 0, // 0 = walk straight at the marker, otherwise aim at a point this far along the line
  unstuck: 'none', // none | jump | sidestep | both | dig | detour | dig_or_detour
  stuckSegments: 2,
});

export const WALK_SPACE = Object.freeze({
  preTurn: { type: 'bool' },
  segmentTicks: { type: 'int', min: 5, max: 160 },
  pitch: { type: 'int', min: -10, max: 30 },
  stopDistance: { type: 'float', min: 0.2, max: 1.4 },
  waypointSpacing: { type: 'int', min: 0, max: 16 },
  unstuck: { type: 'enum', values: ['none', 'jump', 'sidestep', 'both', 'dig', 'detour', 'dig_or_detour'] },
  stuckSegments: { type: 'int', min: 1, max: 5 },
});

const TRY_TICKS = 600;
const ARRIVED = 1.6;
const ARRIVED_HEIGHT = 1.5;

export function headingTo(from, to) {
  return Math.atan2(-(to.x - from.x), to.z - from.z) * 180 / Math.PI;
}

export function angleBetween(a, b) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

function horizontal(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** On the marker's own footing: close in X/Z, at its height, and standing. */
export function arrived(pose, target) {
  return horizontal(pose.position, target) <= ARRIVED
    && Math.abs(pose.position.y - target.y) <= ARRIVED_HEIGHT && pose.onGround !== false;
}

/** Composite fitness, higher is better. Reaching the marker dominates, then speed, then facing. */
export function walkScore({ reached, ticks, progress, facingError }) {
  if (!reached) return Math.round(35 * Math.max(0, Math.min(1, progress)) * 10) / 10;
  const speed = Math.max(0, 40 - Math.max(0, ticks - 100) / 10);
  const facing = Math.max(0, 20 - facingError / 4.5);
  return Math.round((40 + speed + facing) * 10) / 10;
}

/**
 * Runs one try. `action(name, args)` calls the bridge. Returns the scored outcome.
 * Facing error is the mean angle between where the player looks and where it actually moved,
 * weighted by distance moved: the crab-walk measure.
 */
export async function walkTry(action, arena, params) {
  const target = { x: arena.target[0] + 0.5, y: arena.target[1], z: arena.target[2] + 0.5 };
  let pose = await action('observe');
  const begin = pose.gameTime;
  const origin = { ...pose.position };
  const total = horizontal(origin, target);
  let walked = 0;
  let facingWeighted = 0;
  let stuck = 0;
  let segments = 0;
  let unstuckUsed = 0;
  let digs = 0;
  let detours = 0;
  let lastResult;
  const stuckReasons = {};
  while (pose.gameTime - begin < TRY_TICKS && !arrived(pose, target)) {
    const here = pose.position;
    let aim = target;
    const left = horizontal(here, target);
    if (params.waypointSpacing > 0 && left > params.waypointSpacing + 1) {
      const f = params.waypointSpacing / left;
      aim = { x: here.x + (target.x - here.x) * f, y: target.y, z: here.z + (target.z - here.z) * f };
    }
    const yaw = headingTo(here, aim);
    await action('look', params.preTurn ? { yaw, pitch: params.pitch } : { pitch: params.pitch });
    const goal = [Math.floor(aim.x), Math.round(aim === target ? target.y : here.y), Math.floor(aim.z)];
    const result = await action('go_to', {
      pos: goal, stopDistance: params.stopDistance, maxTicks: params.segmentTicks,
    });
    segments++;
    lastResult = result;
    const after = await action('observe');
    const step = horizontal(here, after.position);
    if (step > 0.3) {
      facingWeighted += angleBetween(after.yaw, headingTo(here, after.position)) * step;
      walked += step;
    }
    if (step < 0.5 && !result?.arrived) {
      stuck++;
      const kind = String(result?.reason ?? 'none').replace(/ at -?\d+,-?\d+,-?\d+.*$/, '');
      stuckReasons[kind] = (stuckReasons[kind] ?? 0) + 1;
    } else stuck = 0;
    if (stuck >= params.stuckSegments) {
      // Same allowlist as production: never hop on a hazard stop (drop, lava, water, damage...).
      if (params.unstuck === 'none' || !canHopToward(lastResult)) break;
      unstuckUsed++;
      const toward = headingTo(after.position, target);
      if (params.unstuck === 'jump' || params.unstuck === 'both') await hopToward(action, after.position, target);
      let dug = false;
      if (params.unstuck === 'dig' || params.unstuck === 'dig_or_detour') {
        dug = await digThrough(action, lastResult);
        if (dug) digs++;
      }
      if (params.unstuck === 'detour' || (params.unstuck === 'dig_or_detour' && !dug)) {
        // Step four blocks to the side (alternating), then let the next segment head for the target again.
        const side = (toward + (unstuckUsed % 2 ? 90 : -90)) * Math.PI / 180;
        const { x, y, z } = after.position;
        await action('go_to', { pos: [Math.floor(x - Math.sin(side) * 4), Math.floor(y), Math.floor(z + Math.cos(side) * 4)],
          stopDistance: 1, maxTicks: 60 });
        detours++;
      }
      if (params.unstuck === 'sidestep' || (params.unstuck === 'both' && unstuckUsed % 2 === 0)) {
        await action('move', { yaw: toward + (unstuckUsed % 2 ? 70 : -70), forward: true, jump: true, ticks: 14 });
      }
      stuck = 0;
    }
    pose = await action('observe');
    if (pose.dead || !pose.inWorld) break;
  }
  const end = pose.position;
  const remaining = horizontal(end, target);
  const outcome = {
    reached: arrived(pose, target),
    ticks: pose.gameTime - begin,
    progress: total > 0 ? (total - remaining) / total : 1,
    facingError: walked > 0 ? facingWeighted / walked : 0,
    efficiency: walked > 0 ? Math.min(1, (total - remaining) / walked) : 0,
    segments,
    unstuck: unstuckUsed,
    digs,
    detours,
    stuckReasons,
    healthLost: 20 - (pose.health ?? 20),
  };
  return { ...outcome, score: walkScore(outcome) };
}

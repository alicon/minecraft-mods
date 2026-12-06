import { setTimeout as sleep } from 'node:timers/promises';
// Skill dojo (#301) drill 1: walk to a gold marker about 20 blocks away on natural terrain.
// The walking strategy is a parameter set so the dojo optimizer can anneal it.
import { canHopToward, hopToward } from './expedition-unstuck.mjs';
import { useShelterDoor } from './expedition-shelter.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { headingError as angleBetween, headingTo, steerToward } from './expedition-agility.mjs';
import { baritoneClient } from './baritone-walk.mjs';
import { movementShare, observeWalk } from './walk-progress.mjs';

export { angleBetween, headingTo };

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

const TOOLS = [
  [/(?:dirt|grass_block|podzol|mycelium|sand|gravel|clay|snow|mud|soul)/, /_shovel$/],
  [/(?:stone|cobble|andesite|diorite|granite|deepslate|tuff|terracotta|sandstone|ore|calcite)/, /_pickaxe$/],
  [/(?:_log|_wood|planks|_stem)/, /_axe$/],
];

/** Puts the right tool for `block` in hand if the hotbar has one; returns whether one was found. */
export async function holdToolFor(action, block) {
  const wanted = TOOLS.find(([pattern]) => pattern.test(block))?.[1];
  if (!wanted) return false;
  const inventory = await action('get_inventory').catch(() => null);
  const slot = inventory?.slots?.find(stack => stack.slot < 9 && wanted.test(stack.id ?? ''))?.slot;
  if (!Number.isInteger(slot)) return false;
  await action('select_slot', { slot });
  return true;
}

/**
 * The player's trick for a wall two blocks high: mine the top block (and the head room above it), so the
 * bottom block becomes a one-block step, then hop up onto it. Climbs instead of tunnelling.
 */
export async function carveStep(action, result, feetY, toward) {
  const match = BLOCKED_AT.exec(String(result?.reason ?? ''));
  if (!match) return false;
  const [x, , z] = match.slice(2).map(Number);
  const block = match[1];
  const tool = await holdToolFor(action, block);
  if (!tool && !SOFT.test(block)) return false; // bare hands on stone is too slow to be worth it
  const ticks = tool ? 60 : 30;
  let cleared = 0;
  for (const y of [feetY + 1, feetY + 2]) {
    const outcome = await action('break_block', { pos: [x, y, z], maxTicks: ticks }).catch(() => null);
    // "nothing to break" means the space is already open, which is what we want.
    if (outcome?.broken || /air|nothing|no block/i.test(String(outcome?.reason ?? ''))) cleared++;
  }
  if (cleared < 2) return false;
  await action('move', { yaw: toward, forward: true, jump: true, ticks: 12 });
  return true;
}

const DOORWAY_AT = /blocked by minecraft:[a-z0-9_]+_(?:door|fence_gate|trapdoor) at (-?\d+),(-?\d+),(-?\d+)/;

/** Opens a door, gate or trapdoor that stopped the walk (either half of a door). */
export async function openDoorway(action, result) {
  const match = DOORWAY_AT.exec(String(result?.reason ?? ''));
  if (!match) return false;
  const [x, y, z] = match.slice(1).map(Number);
  return await useShelterDoor(action, [x, y, z]) || await useShelterDoor(action, [x, y - 1, z]);
}

export const PRODUCTION_WALK = Object.freeze({
  // How the production Rules controller walks today: a pitch-only look, then one long go_to.
  preTurn: false, // turn the camera to face the goal before each walking segment
  sprint: false,
  segmentTicks: 110, // go_to maxTicks per segment
  pitch: 4,
  stopDistance: 0.3,
  waypointSpacing: 0, // 0 = walk straight at the marker, otherwise aim at a point this far along the line
  pathfinder: 'go_to', // go_to | baritone
  allowBreak: false, // baritone only
  allowPlace: false, // baritone only
  openDoors: false, // production walking treats a closed door as a wall
  unstuck: 'none', // none | jump | sidestep | both | dig | detour | dig_or_detour | step | step_or_dig
  stuckSegments: 2,
});

export const WALK_SPACE = Object.freeze({
  preTurn: { type: 'bool' },
  sprint: { type: 'bool' },
  segmentTicks: { type: 'int', min: 5, max: 160 },
  pitch: { type: 'int', min: -10, max: 30 },
  stopDistance: { type: 'float', min: 0.2, max: 1.4 },
  waypointSpacing: { type: 'int', min: 0, max: 16 },
  pathfinder: { type: 'enum', values: ['go_to', 'baritone'] },
  allowBreak: { type: 'bool' },
  allowPlace: { type: 'bool' },
  openDoors: { type: 'bool' },
  unstuck: { type: 'enum', values: ['none', 'jump', 'sidestep', 'both', 'dig', 'detour', 'dig_or_detour', 'step', 'step_or_dig'] },
  stuckSegments: { type: 'int', min: 1, max: 5 },
});

const TRY_TICKS = 600;
const ARRIVED = 1.6;
const ARRIVED_HEIGHT = 1.5;

function horizontal(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

/** On the marker's own footing: close in X/Z, at its height, and standing. */
export function arrived(pose, target) {
  return horizontal(pose.position, target) <= ARRIVED
    && Math.abs(pose.position.y - target.y) <= ARRIVED_HEIGHT && pose.onGround !== false;
}

/** Composite fitness, higher is better. Reaching the marker dominates, then speed, then facing. */
export function walkScore({ reached, ticks, progress, facingError, wastedMotion = 0 }) {
  if (!reached) return Math.round(35 * Math.max(0, Math.min(1, progress)) * 10) / 10;
  const speed = Math.max(0, 40 - Math.max(0, ticks - 55) / 10 - Math.min(12, wastedMotion));
  const facing = Math.max(0, 20 - facingError / 4.5);
  return Math.round((40 + speed + facing) * 10) / 10;
}

async function clearSprintLine(action, pose, aim) {
  if (!pose.onGround || pose.inWater || horizontal(pose.position, aim) < 3) return false;
  const { x, y, z } = pose.position;
  const floor = Math.floor(y);
  const length = horizontal(pose.position, aim);
  const view = await action('get_blocks', { center: [x, y, z].map(Math.floor), size: [7, 5, 7], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const blocks = new Map(view.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  for (const distance of [0, 0.5, 1, 1.5, 2]) {
    const px = x + (aim.x - x) * distance / length;
    const pz = z + (aim.z - z) * distance / length;
    for (const ox of [-0.32, 0.32]) for (const oz of [-0.32, 0.32]) {
      const bx = Math.floor(px + ox);
      const bz = Math.floor(pz + oz);
      if (!hasDrySupport(blocks.get(String([bx, floor - 1, bz])))) return false;
      for (const by of [floor, floor + 1]) {
        if (!/^(?:minecraft:(?:air|cave_air|void_air))?$/.test(blocks.get(String([bx, by, bz])) ?? '')) return false;
      }
    }
  }
  return true;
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
  let steps = 0;
  let doors = 0;
  let detours = 0;
  let lastResult;
  const stuckReasons = {};
  const route = new Set();
  const movement = [];
  const measure = (from, result, began) => {
    const observedAt = performance.now();
    const checked = observeWalk(route, from, result, arena.target, observedAt, began);
    if (checked?.goalProgress) movement.push({ ...checked.goalProgress, elapsedMs: observedAt - began });
    return checked;
  };
  if (params.pathfinder === 'baritone') {
    // Baritone plans the whole route (breaking and placing if allowed); we only sample how it walks.
    const baritone = params.baritone ?? baritoneClient(arena.save);
    const accepted = await baritone('/path_to', {
      pos: { x: arena.target[0], y: arena.target[1], z: arena.target[2] },
      maxTicks: TRY_TICKS, allowBreak: Boolean(params.allowBreak), allowPlace: Boolean(params.allowPlace),
    });
    lastResult = { reason: accepted?.reason };
    let state = accepted?.state;
    while (state === 'pathing' && pose.gameTime - begin < TRY_TICKS) {
      const began = performance.now();
      await sleep(200);
      const here = pose.position;
      pose = await action('observe');
      const step = horizontal(here, pose.position);
      if (step > 0.3) {
        facingWeighted += angleBetween(pose.yaw, headingTo(here, pose.position)) * step;
        walked += step;
      }
      const status = await baritone('/path_status', {});
      state = status?.state;
      measure(here, { position: pose.position, arrived: state === 'arrived' }, began);
      lastResult = { reason: status?.reason };
      segments++;
      if (pose.dead || !pose.inWorld) break;
    }
    if (state === 'pathing') await baritone('/path_cancel', {}).catch(() => null);
    if (lastResult.reason && lastResult.reason !== 'goal_reached') stuckReasons[lastResult.reason] = 1;
    pose = await action('observe');
  }
  while (params.pathfinder !== 'baritone' && pose.gameTime - begin < TRY_TICKS && !arrived(pose, target)) {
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
    const began = performance.now();
    const result = params.sprint && await clearSprintLine(action, pose, aim)
      ? await steerToward(action, pose, aim, { look: params.preTurn, sprint: true, ticks: 5 })
      : await action('go_to', {
        pos: goal, stopDistance: params.stopDistance, maxTicks: params.segmentTicks,
      });
    segments++;
    lastResult = result;
    const after = await action('observe');
    const progress = measure(here, { ...result, position: after.position }, began);
    const step = horizontal(here, after.position);
    if (step > 0.3) {
      facingWeighted += angleBetween(after.yaw, headingTo(here, after.position)) * step;
      walked += step;
    }
    if (progress?.trapped) {
      stuckReasons.trapped = (stuckReasons.trapped ?? 0) + 1;
      lastResult = { ...lastResult, reason: 'trapped with no goal progress' };
      pose = after;
      break;
    }
    if (step < 0.5 && !progress?.arrived) {
      stuck++;
      const kind = String(result?.reason ?? 'none').replace(/ at -?\d+,-?\d+,-?\d+.*$/, '');
      stuckReasons[kind] = (stuckReasons[kind] ?? 0) + 1;
    } else stuck = 0;
    if (params.openDoors && !result?.arrived && await openDoorway(action, result)) {
      doors++;
      stuck = 0;
    } else if (stuck >= params.stuckSegments) {
      // Same allowlist as production: never hop on a hazard stop (drop, lava, water, damage...).
      if (params.unstuck === 'none' || !canHopToward(lastResult)) break;
      unstuckUsed++;
      const toward = headingTo(after.position, target);
      if (params.unstuck === 'jump' || params.unstuck === 'both') await hopToward(action, after.position, target);
      let dug = false;
      if (params.unstuck === 'step' || params.unstuck === 'step_or_dig') {
        dug = await carveStep(action, lastResult, Math.floor(after.position.y), toward);
        if (dug) steps++;
      }
      if (params.unstuck === 'dig' || params.unstuck === 'dig_or_detour' || (params.unstuck === 'step_or_dig' && !dug)) {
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
    const recovery = horizontal(after.position, pose.position);
    if (recovery > 0.3) {
      walked += recovery;
      facingWeighted += angleBetween(pose.yaw, headingTo(after.position, pose.position)) * recovery;
    }
    if (pose.dead || !pose.inWorld) break;
  }
  const end = pose.position;
  const remaining = horizontal(end, target);
  const outcome = {
    ...movementShare(movement),
    reached: arrived(pose, target),
    ticks: pose.gameTime - begin,
    progress: total > 0 ? (total - remaining) / total : 1,
    facingError: walked > 0 ? facingWeighted / walked : 0,
    wastedMotion: Math.max(0, walked - Math.max(0, total - remaining)),
    efficiency: walked > 0 ? Math.min(1, (total - remaining) / walked) : 0,
    segments,
    unstuck: unstuckUsed,
    digs,
    steps,
    doors,
    detours,
    stuckReasons,
    healthLost: 20 - (pose.health ?? 20),
  };
  return { ...outcome, score: walkScore(outcome) };
}

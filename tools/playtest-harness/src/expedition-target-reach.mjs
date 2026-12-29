import { setTimeout as sleep } from 'node:timers/promises';
import { hold } from './expedition-home.mjs';
import { bowAim } from './expedition-ballistics.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { STALL_MS } from './walk-progress.mjs';
import { useShelterDoor } from './expedition-shelter.mjs';

const PROJECTILE_DRAW = new Map([
  ['minecraft:bow', 24],
  ['minecraft:trident', 12],
]);
const BLOCKS = ['minecraft:cobblestone', 'minecraft:end_stone', 'minecraft:dirt', 'minecraft:netherrack'];
const DIRECT = new Map([
  ['attack_entity', 'melee'], ['interact_entity', 'melee'],
  ['break_block', 'block'], ['interact_block', 'block'], ['place_block', 'place'],
]);

export const targetPoint = ([x, y, z]) => ({ x, y, z });
export const needsClearance = result => ['blocked', 'out_of_range'].includes(result?.status);
const missingReach = observation => observation?.error === 'unknown tool: can_reach';
const uncheckedReach = new WeakSet();

// oxOArG: a step down is not taken until the feet are down. A tight walk "arrived" 0.26 short of the center with the
// hitbox still resting on the higher block, so the scout paced (6,80,-47)<->(7,81,-47) and (8,93,-57)<->(8,94,-56)
// for 90 seconds. A player keeps walking until they drop; nudge to the center when the target has a floor.
export async function stepOffLip(send, args, observation, wait = sleep) {
  const at = observation?.position;
  if (!observation?.arrived || !Array.isArray(args.pos) || !Array.isArray(at)
      || (args.stopDistance ?? 1) > 0.5) return observation;
  const [x, y, z] = args.pos;
  const above = Math.floor(at[1] + 0.01) - y;
  const [dx, dz] = [x + 0.5 - at[0], z + 0.5 - at[2]];
  // Within 0.2 of the center the 0.6-wide hitbox is already clear of the neighbouring column.
  // TdNDLz: only a one-block step. Stopped on a ledge 3 above the target (y22 -> 19), the 2-tick nudge's momentum
  // carried the bot past that column and down a 22-block chasm (20 -> 4 HP). A deeper drop is left to the walker.
  if (above !== 1 || Math.floor(at[0]) !== x || Math.floor(at[2]) !== z
      || Math.hypot(dx, dz) <= 0.2) return observation;
  const floor = await send('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
  if (!hasDrySupport(floor?.cells?.[0]?.b)) return observation;
  // PigJQR: the target was the last block before a cliff (x=33 grass, nothing at x>=34). The 2-tick nudge east
  // plus its momentum carried the bot off the edge: 22 blocks, 20 -> 1 HP. Nudge only when the column the
  // momentum runs into, one step past the target, has ground within a 3-block drop.
  const [sx, sz] = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
  const beyond = await send('get_blocks', { center: [x + sx, y - 3, z + sz], size: [1, 4, 1], format: 'json' });
  if (!beyond?.cells?.some(cell => hasDrySupport(cell.b))) return observation;
  await send('move', { forward: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 2 });
  let player;
  for (let attempt = 0; attempt < 6; attempt++) {
    await wait(150);
    player = await send('observe');
    if (!player?.position || player.onGround) break;
  }
  if (!player?.position) return observation;
  const position = [player.position.x, player.position.y, player.position.z];
  return { ...observation, position,
    ...(observation.player && { player: { ...observation.player, position } }) };
}

export function checkStepArrival(perchedOn, args, observation) {
  const at = observation?.position;
  if (!observation?.arrived || !Array.isArray(args.pos) || !Array.isArray(at)
      || (args.stopDistance ?? 1) > 0.5) return observation;
  const key = String(args.pos);
  const height = Math.floor(at[1] + 0.01);
  // rjBkP9: reaching the quarry stair proves earlier high landings no longer count against it.
  if (height === args.pos[1]) perchedOn.delete(key);
  // CSrf5p: three arrivals on top of the same step mean the route needs to dig or go around.
  if (height - args.pos[1] >= 1) {
    perchedOn.set(key, (perchedOn.get(key) ?? 0) + 1);
    if (perchedOn.get(key) >= 3) {
      return { ...observation, arrived: false,
        reason: `landed at y ${height} on top of ${args.pos} instead of in it` };
    }
  }
  return observation;
}

export function bridgeActionObservation(name, result, observation) {
  // ATeZlC: a closed client cannot supply inventory. Preserve the bridge failure for the native verdict.
  if (result.isError && observation?.error === 'not in a world') {
    throw new Error(`Native bridge world unavailable: ${observation.error}`);
  }
  if (name === 'go_to' && result.isError && /^action still running after \d+ ms\b/.test(observation?.error ?? '')) {
    return { arrived: false, bridgeTimeout: true, reason: `Native bridge movement unavailable: ${observation.error}` };
  }
  return !result.isError || (name === 'can_reach' && missingReach(observation)) ? observation : null;
}

// N1tiiE: the bridge can stop waiting while the player is still walking. Let that input finish
// and require a fresh landing at the original waypoint before continuing.
export async function finishPendingWalk({ pos: [tx, ty, tz], stopDistance = 1.5 }, timeout, observe, wait = sleep) {
  const deadline = performance.now() + STALL_MS;
  while (performance.now() < deadline) {
    const player = await observe();
    if (!player?.inWorld || player.dead || !player.agent || !player.position) break;
    if (!player.agent.goTo) {
      const { x, y, z } = player.position;
      if (player.agent.moveTicksLeft === 0 && Math.floor(y + 0.01) === ty
          && Math.hypot(x - tx - 0.5, z - tz - 0.5) <= stopDistance) {
        const position = [x, y, z];
        const pose = { position, player: { ...player, position } };
        if (player.onGround) return { arrived: true, ...pose };
        // PFRrUT: walking can end over a step before touchdown. Let the route verify the landing.
        if (player.onGround === false && !player.inWater && y > ty) {
          return { ...timeout, ...pose, landingPending: true };
        }
      }
      break;
    }
    await wait(500);
  }
  throw new Error(timeout.reason);
}

export function feltTarget(result) {
  return result?.status === 'blocked' && Array.isArray(result.blockedAt)
    ? `target line hit terrain at ${result.blockedAt.join(',')}`
    : undefined;
}

// A bridge without the reach tool cannot veto an action (QhUtzo: the pinned bridge answered every can_reach with
// "unknown tool", so 16 crystal shots were never fired and the player stood under the dragon until it died). A player
// with no way to predict the line still takes the shot and judges by what happens.
export async function askReach(action, args) {
  if (!uncheckedReach.has(action)) {
    const reach = await action('can_reach', args);
    if (!missingReach(reach)) return reach;
    uncheckedReach.add(action);
  }
  return { ok: true, status: 'unchecked' };
}

export async function findClearTarget(action, args, { allowStep = true, allowPillar = true, accept } = {}) {
  let reach = await askReach(action, { ...args, suggest: allowStep });
  if (!needsClearance(reach) || !reach.reposition || !allowStep) return reach;
  const { reposition, pillar } = reach;
  const pose = await action('observe');
  if (!pose?.onGround || pose.inWater || pose.onFire || pose.health < 8
      || (accept && !accept(reposition)) || (pillar && !allowPillar)) return reach;
  if (pillar) {
    const stock = await action('get_inventory');
    const block = BLOCKS.find(id => stock?.slots?.some(stack => stack.id === id && stack.count > 1));
    if (!block || !Number.isInteger(pose.selectedSlot)) return reach;
    let placed;
    try {
      if (await hold(action, block)) {
        const { x, y, z } = pose.position;
        placed = await action('place_block', { pos: [x, y, z].map(Math.floor) });
      }
    } finally {
      await action('select_slot', { slot: pose.selectedSlot });
      if (stock.mainHand?.id && stock.mainHand.id !== block) {
        await hold(action, stock.mainHand.id, { allowConsumed: true });
      }
    }
    if (!placed?.placed) return reach;
  } else {
    let moved = await action('go_to', { pos: reposition, stopDistance: 0.3, maxTicks: 40 });
    // slZWjL: the step to the clear spot was blocked by a closed wooden door (the bed room's inner door) and the
    // bot retried the same walk for twenty minutes. A player opens the door in the way, then walks through.
    const door = /minecraft:(?!iron_)\w+_door at (-?\d+),(-?\d+),(-?\d+) \(/.exec(moved?.reason ?? '')?.slice(1).map(Number);
    if (!moved?.arrived && door && await useShelterDoor(action, door)) {
      moved = await action('go_to', { pos: reposition, stopDistance: 0.3, maxTicks: 40 });
    }
    if (!moved?.arrived) return reach;
  }
  reach = await askReach(action, args);
  return reach;
}

export async function retryTargetedAction(action, name, args, first, { allowPillar = name !== 'place_block' } = {}) {
  if (!DIRECT.has(name) || !needsClearance(first)) return first;
  const target = { ...args, operation: DIRECT.get(name) };
  // d088fC: a bed, torch or table lands in the cell above the clicked face. A player never steps into that cell
  // to reach it, because the placement then fails with the avatar standing in the way.
  const normal = { up: [0, 1, 0], down: [0, -1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] }[args.face];
  const filled = name === 'interact_block' && normal && Array.isArray(args.pos) ? args.pos.map((v, i) => v + normal[i]) : undefined;
  const accept = filled ? ([x, y, z]) => ![0, 1].some(dy => String([x, y + dy, z]) === String(filled)) : undefined;
  const reach = await findClearTarget(action, target, { allowPillar, accept });
  return reach?.ok ? action(name, args) : first;
}

export async function fireAtTarget(action, target, item, options = {}) {
  if (!await hold(action, item)) return null;
  const ticks = options.ticks ?? PROJECTILE_DRAW.get(item) ?? 0;
  const shot = { ...target, highArc: options.highArc };
  const reach = await findClearTarget(action, { ...shot, item, chargeTicks: ticks, operation: 'projectile' }, options);
  if (!reach?.ok) return reach;
  let aim = reach.aim;
  let fallbackTarget;
  if (reach.status === 'unchecked' && item === 'minecraft:bow') {
    // Unchecked: aim with our own arrow ballistics, as the harness did before the bridge could.
    fallbackTarget = Number.isFinite(target.x) ? [target.x, target.y, target.z] : options.fallbackPoint;
    if (!fallbackTarget) return null;
    const player = await action('observe');
    aim = player?.position && bowAim(player, fallbackTarget, options.highArc ? 'high' : 'low');
    if (!aim) return null;
  }
  if (aim) await action('look', aim);
  if (fallbackTarget && options.checkFallbackOcclusion) {
    const { position, crosshair } = await action('observe') ?? {};
    if (position && crosshair?.type === 'block' && crosshair.pos && hasDrySupport(crosshair.block)) {
      const range = ([x, y, z]) => Math.hypot(x - position.x, y - position.y - 1.52, z - position.z);
      if (range(crosshair.pos.map(axis => axis + 0.5)) + 1 < range(fallbackTarget)) {
        return { ok: false, status: 'blocked', blockedAt: crosshair.pos };
      }
    }
  }
  // An older bridge's use_item knows no target, so the unchecked shot goes where we look.
  const release = reach.status === 'unchecked' ? { ticks } : { ...shot, ticks };
  const result = await action('use_item', release);
  if (result?.status !== 'uncharged') return result;
  if (!(await action('use_item', { ticks: 30 }))?.completed) return result;
  return action('use_item', release);
}

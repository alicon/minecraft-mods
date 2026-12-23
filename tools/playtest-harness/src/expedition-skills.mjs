import { chooseSkill } from './skill-gate.mjs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { shootBlaze } from './expedition-blaze-rods.mjs';
import { shootFlyingDragon } from './expedition-dragon-fight.mjs';
import { placeBridgeStep } from './expedition-end-route.mjs';
import { breakVisible, durableExpeditionSword, eatExpeditionMeal, expeditionPlayerMeal, hold,
  pillarUp, settleOnDryStep, strongholdFeet, swimToDryGround, takeCover } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { findClearTarget, fireAtTarget, targetPoint } from './expedition-target-reach.mjs';
import { controllerWheelReason } from './expedition-wheel.mjs';

const HANDLE = /^[0-9a-f]{32}$/;
const MAX_QUEUE_AGE_MS = 30_000;
const MAX_QUEUED_PER_SCAN = 12;
const DRAGON = 'minecraft:ender_dragon';
const BLAZE = 'minecraft:blaze';
const BUILDING_BLOCKS = ['minecraft:cobblestone', 'minecraft:end_stone', 'minecraft:dirt', 'minecraft:netherrack'];
const DIRECTIONS = new Map([['north', [0, -1]], ['south', [0, 1]], ['east', [1, 0]], ['west', [-1, 0]]]);

function targetPosition({ x, y, z }) {
  const position = [x, y, z];
  if (!position.every(value => Number.isFinite(value) && Math.abs(value) <= 30_000_000)) {
    throw new Error('Supply finite x, y and z coordinates inside the world');
  }
  return position.map(Math.floor);
}

function entityId(id) {
  if (!Number.isSafeInteger(id) || id < 0) throw new Error('Supply an integer entity_id');
  return id;
}

async function placedBlock(action, pos) {
  const result = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  if (!result || result.stats?.unloadedChunks) throw new Error('Target block is outside loaded terrain');
  return result.cells?.[0]?.b;
}

async function buildingMaterial(action, count) {
  const stock = await action('get_inventory');
  const material = BUILDING_BLOCKS.find(item => (stock?.slots ?? [])
    .reduce((sum, stack) => sum + (stack.id === item ? stack.count : 0), 0) >= count);
  if (!material || !await hold(action, material)) throw new Error('Need enough solid building blocks');
  return material;
}

function footingCondition(pose) {
  return !pose?.onGround || pose.inWater || pose.onFire || pose.health < 12
    || pose.threats?.some(threat => threat.distance <= 4);
}

async function placeWater(action, args) {
  const pos = targetPosition(args);
  const player = await action('observe');
  if (player?.dimension === 'minecraft:the_nether') throw new Error('Water evaporates in the Nether');
  if (!await hold(action, 'minecraft:water_bucket')) throw new Error('Need a filled water bucket');
  await action('look', { at: pos });
  const hit = (await action('observe'))?.crosshair;
  if (String(hit?.pos) !== String(pos) || !hasDrySupport(hit?.block)) throw new Error('No clear view of support');
  await action('use_item');
  const inventory = await action('get_inventory');
  if (inventory?.mainHand?.id !== 'minecraft:bucket') throw new Error('Water was not placed');
  return { support: pos, face: hit.face };
}

function skillTarget({ entity_id: id, x, y, z, operation }) {
  if (id !== undefined) return { entityId: entityId(id) };
  targetPosition({ x, y, z });
  return operation === 'block' || operation === 'place' ? { pos: [x, y, z].map(Math.floor) }
    : targetPoint([x, y, z]);
}

export const expeditionSkills = {
  async can_reach(action, { item, operation, charge_ticks: chargeTicks, ...target }) {
    return action('can_reach', { ...skillTarget({ ...target, operation }), item,
      operation, chargeTicks, suggest: true });
  },
  async throw(action, { item, ...target }) {
    if (typeof item !== 'string' || !/^minecraft:[a-z_]+$/.test(item)) throw new Error('Supply a projectile item ID');
    const result = await fireAtTarget(action, skillTarget(target), item);
    if (!(result?.completed || result?.success)) throw new Error(result?.reason || 'No clear throw');
    return result;
  },
  async go_to(action, args) {
    const pos = targetPosition(args);
    const player = await action('observe');
    if (!player?.inWorld || !player.onGround || player.inWater || player.onFire || player.dead) {
      throw new Error('Need dry footing before walking');
    }
    let here = strongholdFeet(player);
    if (String(here) === String(pos)) return { arrived: true, pos };

    // ELVrp2: the old sheep coordinate was dry, but the straight walk fell into a flooded ravine.
    // Survey the connection, then walk only the short segments the dry planner verifies.
    const size = here.map((value, axis) => Math.abs(value - pos[axis]) + (axis === 1 ? 9 : 13));
    if (size[0] > 63 || size[1] > 23 || size[2] > 63) throw new Error('Choose a closer dry waypoint');
    const center = here.map((value, axis) => Math.floor((value + pos[axis]) / 2));
    const survey = await action('get_blocks', { center, size, format: 'json' });
    if (!survey?.cells || survey.stats?.unloadedChunks) throw new Error('No surveyed dry route to the destination');
    for (let segment = 0; String(here) !== String(pos); segment++) {
      if (segment >= 8) throw new Error('Walk limit reached. Continue from the new position');
      const next = dryWaypoint(survey.cells, here, [], undefined, undefined, undefined, undefined, [pos],
        { longDryRoute: true, survey });
      if (!next) throw new Error('No surveyed dry route to the destination');
      const result = await action('go_to', { pos: next, stopDistance: 0.3, maxTicks: 60 }, { nativeWalkOnly: true });
      if (!result?.arrived || !await settleOnDryStep(action, next, sleep, true, 8, strongholdFeet)) {
        throw new Error(result?.reason || 'Did not reach dry footing at the waypoint');
      }
      here = next;
    }
    return { arrived: true, pos };
  },
  async eat(action) {
    const player = await action('observe');
    const inventory = await action('get_inventory');
    const meal = inventory && expeditionPlayerMeal(inventory);
    if (!meal) throw new Error('No suitable food in inventory');
    if (player.food >= 20) throw new Error('Already full');
    if (!await eatExpeditionMeal(action, player, meal)) throw new Error('The meal was interrupted');
    return { meal };
  },
  async shoot_at(action, { entity_id: id }) {
    entityId(id);
    const player = await action('observe');
    const view = await action('get_entities', { radius: 96, max: 128 });
    const entity = view?.entities.find(candidate => candidate.id === id);
    if (!entity) throw new Error('Target is out of view');
    const outcome = async part => {
      const result = { target: id, released: true, part };
      if (!Number.isFinite(entity.health) || entity.recentlyHurt) return result;
      const after = await action('get_entities', { radius: 96, max: 128 });
      const seen = after?.entities?.find(e => e.id === id && e.uuid === entity.uuid);
      if (Number.isFinite(seen?.health) && seen.health < entity.health) result.hit = true;
      // A projectile may still be in flight. Only a confirmed miss is negative evidence.
      return result;
    };
    if (entity.type === DRAGON && !entity.perched && entity.parts?.length) {
      const shot = await shootFlyingDragon(action, player, entity);
      if (shot) return outcome(shot.part);
    } else if (entity.type === BLAZE) {
      if (await shootBlaze(action, entity)) return outcome();
    } else {
      const shot = await fireAtTarget(action, { entityId: id }, 'minecraft:bow');
      if (shot?.completed) return outcome();
    }
    throw new Error('No safe shot or bow draw was interrupted');
  },
  async strike(action, { entity_id: id }) {
    entityId(id);
    const stock = await action('get_inventory');
    const sword = stock && durableExpeditionSword(stock);
    if (sword) await hold(action, sword);
    const result = await action('attack_entity', { entityId: id });
    if (!result || result.success === false) throw new Error(result?.reason || 'No strike was registered');
    return result;
  },
  async flee_to_cover(action, args, { cleanup = action } = {}) {
    if (Object.keys(args).length) {
      const cover = await action('cover_retreat', { pos: targetPosition(args), exposureTicks: 1 });
      if (cover?.state !== 'armed') throw new Error('The requested cover is outside safe retreat range');
      try {
        for (let poll = 0; poll < 30; poll++) {
          const status = await action('cover_retreat');
          if (status?.state === 'arrived') return status;
          if (!['armed', 'retreating'].includes(status?.state)) throw new Error('The route to cover became blocked');
          await sleep(100);
        }
        throw new Error('The retreat did not reach cover in time');
      } finally {
        await cleanup('cover_retreat', { disarm: true });
      }
    }
    const player = await action('observe');
    if (!await takeCover(action, player?.threats ?? [], { urgent: true, maxDrop: 1 })) {
      throw new Error('No reachable shelter nearby');
    }
    return { reached: true };
  },
  async pillar_up(action, { height }) {
    if (!Number.isInteger(height) || height < 1 || height > 12) throw new Error('Choose a height from one to twelve blocks');
    const player = await action('observe');
    if (footingCondition(player)) throw new Error('Need safe dry footing to pillar up');
    const [x, y, z] = targetPosition(player.position);
    const top = y + height;
    const summit = [x, top, z];
    // aFLruZ: before spending blocks on a climb, check for a dry step off onto higher ground.
    const survey = await action('get_blocks', { center: summit, size: [3, 7, 3], format: 'json' });
    if (!survey?.cells || survey.stats?.unloadedChunks
        || !dryWaypoint(survey.cells, summit, [], summit, 'elevation', undefined, undefined, undefined,
          { survey, searchSteps: 1, acceptEndpoint: step => step[1] > y })) {
      throw new Error('No dry step off the pillar. Choose a climb with a nearby landing.');
    }
    await buildingMaterial(action, height);
    const end = await pillarUp(action, player, top, footingCondition);
    if (!end.onGround || Math.floor(end.position.y) !== top) throw new Error('Pillar was blocked or became unsafe');
    return { top };
  },
  async bridge_across(action, { direction, length }) {
    if (!DIRECTIONS.has(direction) || !Number.isInteger(length) || length < 1 || length > 16) {
      throw new Error('Choose a cardinal direction and a length from one to sixteen blocks');
    }
    const pose = await action('observe');
    if (footingCondition(pose)) throw new Error('Need safe dry footing to start a bridge');
    const [dx, dz] = DIRECTIONS.get(direction);
    const [x, y, z] = targetPosition(pose.position);
    const material = await buildingMaterial(action, length);
    let next;
    for (let step = 1; step <= length; step++) {
      if (footingCondition(await action('observe'))) throw new Error('Bridge footing became unsafe');
      next = [x + step * dx, y, z + step * dz];
      const support = [next[0], y - 1, next[2]];
      const block = await placedBlock(action, support);
      const place = hasDrySupport(block) ? [] : [support];
      await placeBridgeStep(action, { next, place }, material);
    }
    return { arrived: true, pos: next };
  },
  async mine_block(action, args) {
    const pos = targetPosition(args);
    const reach = await findClearTarget(action, { pos, operation: 'block' });
    if (!reach?.ok) throw new Error(reach?.reason || 'Block cannot be reached');
    const result = await breakVisible(action, pos);
    if (!result?.broken) throw new Error('Block cannot be seen or mined with the available tools');
    return { broken: true, pos, ...(!result.already && typeof result.block === 'string' && { block: result.block }) };
  },
  async mine_vein(action, args) {
    const pos = targetPosition(args);
    const ore = await placedBlock(action, pos);
    if (!ore?.endsWith('_ore')) throw new Error('The target is not ore');
    const pending = [pos];
    const checked = new Set();
    let mined = 0;
    while (pending.length && checked.size < 30) {
      const next = pending.shift();
      if (checked.has(String(next))) continue;
      checked.add(String(next));
      if (await placedBlock(action, next) !== ore) continue;
      const reach = await findClearTarget(action, { pos: next, operation: 'block' });
      if (!reach?.ok || !(await breakVisible(action, next))?.broken) continue;
      mined++;
      for (let axis = 0; axis < 3; axis++) for (const direction of [-1, 1]) {
        const neighbor = [...next];
        neighbor[axis] += direction;
        if (!checked.has(String(neighbor))) pending.push(neighbor);
      }
    }
    if (!mined) throw new Error('No reachable ore was mined');
    return { ore, mined };
  },
  place_water: placeWater,
  waterfall: placeWater,
  async escape_water(action) {
    const player = await action('observe');
    if (!player?.inWater) throw new Error('The player is already out of water');
    if (!await swimToDryGround(action, player)) throw new Error('No safe route from water to dry ground');
    return { outOfWater: true };
  },
};

class SkillCancelled extends Error {}

export async function openSkillMailbox(report, record, skills = expeditionSkills) {
  const root = join(report, 'skill-api');
  const requests = join(root, 'requests');
  const statuses = join(root, 'statuses');
  const cancels = join(root, 'cancels');
  for (const dir of [requests, statuses, cancels]) await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(root, 'gate-v1'), '1', { mode: 0o600 });
  const lastChecked = new Map();
  let busy = false;

  async function publish(path, row) {
    const temporary = path + '.tmp';
    await writeFile(temporary, JSON.stringify(row), { mode: 0o600 });
    await rename(temporary, path);
    record('avatar_skill', row);
  }

  async function cancelled(handle) {
    return readFile(join(cancels, handle), 'utf8').then(() => true, () => false);
  }

  return async function runAtBoundary(action, lastArrival = 0, situation = () => ({})) {
    // ptqbo4: keep the current driver through reserved work, including the check after aiming at a dugout floor.
    if (busy || controllerWheelReason()) return false;
    busy = true;
    try {
      const pending = [];
      const files = (await readdir(requests)).filter(file => HANDLE.test(file) && !lastChecked.has(file));
      for (const handle of files.slice(0, MAX_QUEUED_PER_SCAN)) {
        const path = join(statuses, handle);
        const prior = await readFile(path, 'utf8').then(JSON.parse, () => null);
        lastChecked.set(handle, true);
        if (prior && prior.state !== 'running') continue;
        const request = await readFile(join(requests, handle), 'utf8').then(JSON.parse).catch(() => ({}));
        const row = { handle, name: typeof request.name === 'string' ? request.name : null };
        const status = (state, more) => publish(path, { ...row, state, ...more });
        if (prior || !Number.isFinite(request.at) || Math.abs(Date.now() - request.at) > MAX_QUEUE_AGE_MS
            || await cancelled(handle)) {
          await status('cancelled', { error: prior ? 'Controller restarted' : 'Cancelled or expired' });
          continue;
        }
        // o8oEDS: a walk that finished while the watcher was planning can leave its waypoint behind us.
        // 3kjq8I: the arrival can also happen between frame capture and submission.
        const observedAt = Number.isFinite(request.observedAt) ? Math.min(request.observedAt, request.at) : request.at;
        if (request.name === 'go_to' && observedAt < lastArrival) {
          await status('cancelled', { error: 'A walk finished. Choose a waypoint from the new position.' });
          continue;
        }
        if (!Object.hasOwn(skills, request.name) || !request.args || typeof request.args !== 'object'
            || Array.isArray(request.args)) {
          await status('failed', { error: 'Unknown skill or invalid arguments' });
          continue;
        }
        pending.push({ handle, request, row, status });
      }
      if (!pending.length) return false;
      const decision = chooseSkill(pending, situation());
      record('skill_gate', decision);
      for (const item of pending) {
        if (item.handle !== decision.selected) {
          await item.status('cancelled', { error: 'Yielded to ' + decision.winner });
        }
      }
      const selected = pending.find(item => item.handle === decision.selected);
      if (!selected) return false;
      const { handle, request, row, status } = selected;
      const prediction = skills === expeditionSkills && predictions[request.name];
      const started = Date.now();
      const measure = (matched, reason) => {
        if (prediction) record('prediction_error', { ...row, source: decision.winner, expected: prediction[0],
          mismatch: typeof matched === 'boolean' ? !matched : null, elapsedMs: Date.now() - started, reason });
      };
      await status('running');
      const call = async (...args) => {
        if (await cancelled(handle)) throw new SkillCancelled();
        const live = situation();
        if (live.danger) {
          record('skill_gate', chooseSkill([selected], live));
          throw new SkillCancelled('Reflex took over in danger');
        }
        return action(...args);
      };
      try {
        const result = await skills[request.name](call, request.args, { cleanup: action });
        const stopped = await cancelled(handle);
        if (!stopped && prediction) measure(prediction[1](result));
        await status(stopped ? 'cancelled' : 'succeeded', { result });
      } catch (error) {
        const stopped = error instanceof SkillCancelled || await cancelled(handle);
        if (!stopped) measure(false, error.message);
        await status(stopped ? 'cancelled' : 'failed', { error: error.message });
      }
      return true;
    } finally {
      busy = false;
    }
  };
}

// An undefined verdict is unobserved. Releasing a projectile alone cannot prove a hit.
const pour = ['empty bucket on visible support', r => Array.isArray(r?.support)];
export const predictions = {
  can_reach: ['target within reach', r => r?.ok],
  throw: ['projectile released', r => Boolean(r?.completed || r?.success)],
  go_to: ['reach the dry waypoint within eight segments', r => r?.arrived],
  eat: ['consume a meal', r => Boolean(r?.meal)],
  shoot_at: ['target loses health after shot', r => r?.hit],
  strike: ['strike registered', r => r?.success],
  flee_to_cover: ['reach cover', r => Boolean(r?.reached || r?.state === 'arrived')],
  pillar_up: ['stand at requested height', r => Number.isInteger(r?.top)],
  bridge_across: ['stand across the bridge', r => r?.arrived],
  mine_block: ['break target block', r => r?.broken],
  mine_vein: ['mine reachable ore', r => r?.mined > 0],
  place_water: pour,
  waterfall: pour,
  escape_water: ['regain dry ground', r => r?.outOfWater],
};

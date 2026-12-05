import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { shootBlaze } from './expedition-blaze-rods.mjs';
import { shootFlyingDragon } from './expedition-dragon-fight.mjs';
import { eatExpeditionMeal, expeditionPlayerMeal } from './expedition-home.mjs';

const HANDLE = /^[0-9a-f]{32}$/;
const MAX_QUEUE_AGE_MS = 30_000;
const MAX_QUEUED_PER_SCAN = 12;
const DRAGON = 'minecraft:ender_dragon';
const BLAZE = 'minecraft:blaze';

function targetPosition({ x, y, z }) {
  const position = [x, y, z];
  if (!position.every(value => Number.isFinite(value) && Math.abs(value) <= 30_000_000)) {
    throw new Error('Supply finite x, y and z coordinates inside the world');
  }
  return position.map(Math.floor);
}

export const expeditionSkills = {
  async go_to(action, args) {
    const pos = targetPosition(args);
    const result = await action('go_to', { pos, stopDistance: 1.3, maxTicks: 125 });
    if (!result?.arrived) throw new Error(result?.reason || 'Did not reach the destination');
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
    if (!Number.isSafeInteger(id) || id < 0) throw new Error('Supply an integer entity_id');
    const player = await action('observe');
    const view = await action('get_entities', { radius: 96, max: 128 });
    const entity = view?.entities.find(candidate => candidate.id === id);
    if (!entity) throw new Error('Target is out of view');
    if (entity.type === DRAGON && !entity.perched && entity.parts?.length) {
      const shot = await shootFlyingDragon(action, player, entity);
      if (shot) return { target: id, part: shot.part, released: true };
    } else if (entity.type === BLAZE) {
      if (await shootBlaze(action, player, entity)) return { target: id, released: true };
    } else {
      throw new Error('Use ranged aim for a flying dragon or blaze');
    }
    throw new Error('No safe shot or bow draw was interrupted');
  },
};

class SkillCancelled extends Error {}

export async function openSkillMailbox(report, record, skills = expeditionSkills) {
  const root = join(report, 'skill-api');
  const requests = join(root, 'requests');
  const statuses = join(root, 'statuses');
  const cancels = join(root, 'cancels');
  for (const dir of [requests, statuses, cancels]) await mkdir(dir, { recursive: true, mode: 0o700 });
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

  return async function runAtBoundary(action) {
    if (busy) return false;
    busy = true;
    try {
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
        if (!Object.hasOwn(skills, request.name) || !request.args || typeof request.args !== 'object'
            || Array.isArray(request.args)) {
          await status('failed', { error: 'Unknown skill or invalid arguments' });
          continue;
        }
        await status('running');
        const call = async (...args) => {
          if (await cancelled(handle)) throw new SkillCancelled();
          return action(...args);
        };
        try {
          const result = await skills[request.name](call, request.args);
          await status(await cancelled(handle) ? 'cancelled' : 'succeeded', { result });
        } catch (error) {
          await status(error instanceof SkillCancelled ? 'cancelled' : 'failed', { error: error.message });
        }
        return true;
      }
    } finally {
      busy = false;
    }
    return false;
  };
}

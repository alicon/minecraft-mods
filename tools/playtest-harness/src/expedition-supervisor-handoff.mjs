import { AssertionError } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { askCampaignAdviser } from './expedition-coach.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { breakVisible, hold, settleOnDryStep } from './expedition-home.mjs';
import { enterShelter, leaveShelter } from './expedition-shelter.mjs';

const overworld = 'minecraft:overworld';
const air = /^(?:minecraft:(?:cave_|void_)?air)?$/;
const doorBlock = /^minecraft:(?:\w+)_door$/;
const rock = /^minecraft:(?:stone|cobblestone|andesite|diorite|granite|deepslate|tuff)$/;
const pickaxe = /^minecraft:\w+_pickaxe$/;
const clearable = /^minecraft:(?:dirt|grass_block|netherrack|stone|cobblestone|andesite|diorite|granite|deepslate|tuff)$/;
const fillBlock = /^minecraft:(?:\w+_planks|dirt|cobblestone|netherrack)$/;
const offset = ([x, y, z], dx = 0, dy = 0, dz = 0) => [x + dx, y + dy, z + dz];
const distance = (a, b) => Math.hypot(...a.map((axis, index) => axis - b[index]));
const point = p => p?.length === 3 && p.every(Number.isSafeInteger);
const tile = player => ['x', 'y', 'z'].map(axis => Math.floor(player.position[axis]));
const safe = player => player?.inWorld && !player.dead && player.dimension === overworld
  && player.onGround && !player.inWater && !player.onFire && !player.screen && player.health >= 8
  && !player.threats?.some(threat => threat.distance <= 8);
const blockMap = volume => new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
const readOptional = path => readFile(path, 'utf8').catch(error => {
  if (error.code !== 'ENOENT') throw error;
});

/** Find a short egress through a known entrance or a directly observed, supported corridor. */
export function planSurvivalEgress(volume, from, camp, stock) {
  if (!volume?.cells || volume.stats?.unloadedChunks) return;
  const blocks = blockMap(volume);
  const at = pos => blocks.get(String(pos)) ?? '';
  const clear = pos => air.test(at(pos));
  const supported = pos => hasDrySupport(at(offset(pos, 0, -1)));
  const passable = pos => clear(pos) && clear(offset(pos, 0, 1));
  const supplies = stock?.slots ?? [];
  if (point(camp?.door) && point(camp.entrance) && distance(camp.door, camp.entrance) === 1
      && camp.door[1] === camp.entrance[1]) {
    const door = camp.door;
    const outside = camp.entrance;
    const delta = outside.map((axis, index) => axis - door[index]);
    const inside = door.map((axis, index) => axis - delta[index]);
    if (String(from) === String(inside) && passable(inside) && passable(outside) && supported(outside)) {
      const footing = [door, inside].map(pos => offset(pos, 0, -1)).filter(clear);
      const fill = supplies.find(item => item.count >= footing.length && fillBlock.test(item.id))?.id;
      const doorItem = supplies.find(item => doorBlock.test(item.id) && item.id !== 'minecraft:iron_door')?.id;
      const existingDoor = doorBlock.test(at(door)) && at(door) !== 'minecraft:iron_door'
        && at(offset(door, 0, 1)) === at(door);
      if (footing.length && fill && (existingDoor || (passable(door) && doorItem))) {
        return { tactic: 'repair-doorway', footing, fill, door, inside, entrance: outside, doorItem,
          existingDoor: existingDoor ? at(door) : null };
      }
    }
    // An attested home entrance is protected from excavation.
    if (distance(from, door) <= 3) return;
  }

  const directions = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  if (directions.some(([dx, dz]) => {
    const neighbor = offset(from, dx, 0, dz);
    return passable(neighbor) && supported(neighbor);
  })) return;
  const canMine = supplies.some(item => pickaxe.test(item.id));
  for (const [dx, dz] of directions) {
    const opening = offset(from, dx, 0, dz);
    const landing = offset(from, dx * 2, 0, dz * 2);
    const head = offset(opening, 0, 1);
    const cuts = [head, opening].filter(pos => !clear(pos));
    if (cuts.length && cuts.every(pos => clearable.test(at(pos)) && (canMine || !rock.test(at(pos)))) && supported(opening)
        && supported(landing) && passable(landing)) {
      return { tactic: 'mine-blocked-exit', opening, landing, cuts: cuts.map(pos => ({ pos, block: at(pos) })) };
    }
  }
}

async function observeBlock(action, position) {
  const volume = await action('get_blocks', { center: position, size: [1, 1, 1], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) throw new Error('Cannot verify the recovery block');
  return blockMap(volume).get(String(position)) ?? '';
}

async function placeVerified(action, item, pos) {
  if (!air.test(await observeBlock(action, pos)) || !await hold(action, item)) return false;
  await action('place_block', { pos });
  return await observeBlock(action, pos) === item;
}

async function walkVerified(action, pos) {
  await action('go_to', { pos, stopDistance: 0.3, maxTicks: 40 });
  return settleOnDryStep(action, pos);
}

export async function executeSurvivalEgress(action, plan) {
  if (plan.tactic === 'repair-doorway') {
    for (const pos of plan.footing) if (!await placeVerified(action, plan.fill, pos)) return;
    if (!plan.existingDoor && !await placeVerified(action, plan.doorItem, plan.door)) return;
    const door = plan.existingDoor ?? plan.doorItem;
    if (await observeBlock(action, offset(plan.door, 0, 1)) !== door) return;
    if (!await leaveShelter(action, plan) || !await settleOnDryStep(action, plan.entrance)) return;
    if (!await enterShelter(action, plan) || !await settleOnDryStep(action, plan.inside)) return;
    if (!await leaveShelter(action, plan) || !await settleOnDryStep(action, plan.entrance)) return;
    return { landing: plan.entrance, door, crossedOut: true, crossedIn: true, footing: plan.footing };
  }
  for (const { pos, block } of plan.cuts) {
    if (await observeBlock(action, pos) !== block || !(await breakVisible(action, pos))?.broken
        || !air.test(await observeBlock(action, pos))) return;
  }
  if (await walkVerified(action, plan.opening) && await walkVerified(action, plan.landing)) {
    return { landing: plan.landing, mined: plan.cuts };
  }
}

async function writeReceipt(path, receipt) {
  const pending = `${path}.${process.pid}.pending`;
  await writeFile(pending, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 });
  await rename(pending, path);
}

export async function recoverSurvivalAssertion(supervisor, action, error, checkpoint) {
  if (!(error instanceof AssertionError) || !checkpoint) return;
  return supervisor(action, await action('observe'), {
    objective: checkpoint.phase, reason: error.message, camp: checkpoint.camp, trigger: 'assertion',
  });
}

/** Rules call this only after their synchronous job has yielded. */
export function createSurvivalSupervisor(report, ownsInput, {
  limitMs = 45_000, repairInbox = process.env.MUSHROOM_EXPEDITION_RECOVERY_INBOX,
  plan = planSurvivalEgress, recover = executeSurvivalEgress, clock = Date.now,
  advise = (evidence, remainingMs) => askCampaignAdviser(report, evidence.incident, evidence, {
    recover: 'Use the verified local Survival egress, then return control to Rules.',
    continue: 'Leave the terrain alone and return control to Rules for normal fallback.',
  }, { captureView: false, includeRecent: false, totalTimeoutMs: Math.min(22_000, remainingMs) }),
} = {}) {
  const recent = [];
  const directory = join(report, 'survival-takeovers');
  let active = false;
  let assertionReviews = 0;
  return async function onYield(action, player, { objective, reason, camp, observedFailures = [], trigger = 'stall' }) {
    if (!await ownsInput() || !safe(player) || active) return;
    const position = tile(player);
    const now = clock();
    while (recent.length && now - recent[0].at > 300_000) recent.shift();
    const sameStall = recent.filter(candidate => candidate.objective === objective && candidate.reason === reason
      && candidate.dimension === player.dimension && distance(candidate.position, position) <= 5);
    if (sameStall.some(candidate => candidate.incident)) return;
    const failure = { at: now, objective, reason, dimension: player.dimension, position, tick: player.gameTime };
    recent.push(failure);
    const observed = observedFailures.filter(proof => proof?.dimension === player.dimension
      && Number.isInteger(proof.tick) && proof.tick <= player.gameTime
      && proof.position?.length === 3 && proof.position.every(Number.isFinite)
      && distance(proof.position, position) <= 8);
    if (trigger === 'stall' && !sameStall.length && new Set(observed.map(proof => proof.tick)).size < 2) return;

    active = true;
    failure.incident = randomUUID();
    const incident = failure.incident;
    const path = join(directory, `${incident}.json`);
    const receipt = { id: incident, kind: 'harness', trigger, run: basename(report),
      at: new Date(now).toISOString(), objective, reason, dimension: player.dimension,
      position, failures: [...observed, ...sameStall, failure].map(({ position, tick }) => ({ position, tick })), events: [], inputs: [] };
    let accepted = false;
    let leaseOpen = true;
    let pending = false;
    const deadline = now + limitMs;
    const record = async (event, fields = {}) => {
      receipt.events.push({ event, at: new Date(clock()).toISOString(), ...fields });
      await writeReceipt(path, receipt);
      if (repairInbox && fields.repair) {
        try {
          const build = await readOptional(join(report, 'source-build.txt'));
          const revision = /^Revision ([a-f0-9]{40})$/m.exec(build ?? '')?.[1];
          await mkdir(repairInbox, { recursive: true });
          await writeReceipt(join(repairInbox, `${incident}.json`),
            { ...receipt, revision, report, repair: fields.repair });
        } catch (error) {
          receipt.repairQueueError = error.message;
          await writeReceipt(path, receipt);
        }
      }
    };
    async function checkLease() {
      if (!leaseOpen) throw new Error('handoff-ended');
      if (clock() >= deadline) throw new Error('timeout');
      if (!await ownsInput()) throw new Error('ownership-lost');
      if (await readOptional(join(directory, `${incident}.cancel`)) !== undefined) throw new Error('cancelled');
    }
    async function leasedAction(name, args) {
      if (pending) throw new Error('competing input');
      pending = true;
      try {
        await checkLease();
        const mutates = !name.startsWith('get_') && name !== 'observe';
        if (mutates) {
          const current = await action('observe');
          if (!safe(current) || distance(tile(current), position) > 6) throw new Error('unsafe');
          await checkLease();
        }
        const reply = await action(name, args);
        if (mutates) receipt.inputs.push({ name, at: new Date(clock()).toISOString(),
          returned: reply != null, ...(args?.pos && { pos: args.pos }) });
        return reply;
      } finally {
        pending = false;
      }
    }

    try {
      await mkdir(directory, { recursive: true });
      await record('requested');
      const terrain = await leasedAction('get_blocks', { center: position, size: [7, 5, 7], format: 'json' });
      const stock = await leasedAction('get_inventory');
      const choice = plan(terrain, position, camp, stock);
      if (!choice) {
        await record('unavailable', { repair: { owner: 'harness', replay: 'disposable', reason: 'No supported safe egress' } });
        return;
      }
      await checkLease();
      if (trigger === 'assertion') {
        if (assertionReviews >= 3) {
          await record('unavailable', { repair: {
            owner: 'harness', replay: 'disposable', reason: 'Assertion recovery review budget exhausted',
          } });
          return;
        }
        assertionReviews++;
        const advice = await advise({ incident, objective, reason, position, dimension: player.dimension,
          health: player.health, food: player.food, plan: choice }, Math.max(1, deadline - clock()));
        await checkLease();
        const authorized = advice.goal === 'recover';
        await record(authorized ? 'advised' : 'declined', { advice: {
          goal: advice.goal, reason: advice.reason, provider: advice.provider,
        }, ...(!authorized && { repair: {
          owner: 'harness', replay: 'disposable', reason: 'Adviser declined the observed egress',
        } }) });
        if (!authorized) return;
        const current = await leasedAction('observe');
        if (!safe(current) || String(tile(current)) !== String(position)) throw new Error('unsafe');
      }
      accepted = true;
      await record('accepted', { tactic: choice.tactic, deadline });
      await checkLease();
      await record('attempted', { plan: choice });
      const outcome = await recover(leasedAction, choice);
      await checkLease();
      const after = await leasedAction('observe');
      if (outcome && safe(after) && String(tile(after)) === String(outcome.landing)
          && String(tile(after)) !== String(position)) {
        await record('verified', { outcome, tick: after.gameTime });
        return after;
      }
      await record('failed', { repair: { owner: 'harness', replay: 'disposable', reason: 'Egress outcome was not verified' } });
    } catch (error) {
      if (['timeout', 'cancelled', 'ownership-lost', 'unsafe'].includes(error.message)) {
        await record(error.message);
      } else {
        await record('failed', { repair: { owner: 'harness', replay: 'disposable', reason: error.message } });
      }
    } finally {
      leaseOpen = false;
      try {
        if (accepted && await ownsInput()) {
          const stopped = await action('stop') ?? await action('stop');
          if (!stopped) {
            await record('handback-failed', { repair: {
              owner: 'harness', replay: 'disposable', reason: 'Could not confirm that pending native input stopped',
            } });
            throw new Error('Unable to confirm that the supervisor released native input');
          }
          await record('returned-to-rules');
        }
      } finally {
        active = false;
      }
    }
  };
}

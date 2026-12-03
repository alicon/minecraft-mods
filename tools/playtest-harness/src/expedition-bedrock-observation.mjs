import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { expeditionPlayerFoodCount } from './expedition-home.mjs';
import { verifyExpeditionTask } from './expedition-task-evidence.mjs';

const navigationMarker = 'MUSHROOM_SWITCH_NAVIGATION_STATE ';
// The probe samples every two ticks. Permit one missed sample at either boundary.
const maximumSampleAgeTicks = 4;

function position(value) {
  return value && ['x', 'y', 'z'].every(axis => Number.isFinite(value[axis]));
}

function distance(from, to) {
  return Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
}

/** Select live evidence for the client that owns the input lease. */
export function bedrockExpeditionObservation(frame, playerId, previousTick, companionId) {
  if (!playerId || frame?.playerId !== playerId || !Number.isInteger(frame.tick) || frame.tick <= previousTick
      || typeof frame.dimension !== 'string' || !position(frame.position)) return null;
  const inventory = (Array.isArray(frame.stacks) ? frame.stacks : undefined)?.filter(([slot, id, count]) => Number.isInteger(slot)
    && typeof id === 'string' && Number.isInteger(count) && count > 0)
    .map(([slot, id, count]) => ({ slot, id, count }));
  const dogs = Array.isArray(frame.dogs) ? frame.dogs : [];
  const dog = companionId && dogs.find(candidate =>
    candidate.id === companionId && candidate.ownerId === playerId && position(candidate.pos));
  return {
    playerId, tick: frame.tick, dimension: frame.dimension, position: frame.position,
    health: frame.health, food: frame.food, timeOfDay: frame.time, onGround: frame.floor,
    inventory, foodUnits: inventory && expeditionPlayerFoodCount({ slots: inventory }),
    threats: (Array.isArray(frame.nearby) ? frame.nearby : undefined)?.filter(entity => entity.hostile && !entity.screened && position(entity.pos))
      .map(entity => ({ type: entity.type, distance: distance(frame.position, entity.pos) })),
    companion: dog ? { id: dog.id, dimension: frame.dimension, health: dog.health, distance: distance(frame.position, dog.pos) }
      : undefined,
  };
}

function validWindow({ playerId, startTick, endTick }) {
  return typeof playerId === 'string' && playerId.length > 0
    && Number.isSafeInteger(startTick) && Number.isSafeInteger(endTick)
    && startTick >= 0 && endTick > startTick;
}

async function nativeObservations(path, windows) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  const bounds = windows.map(window => ({ ...window }));
  for await (const line of lines) {
    const marker = line.indexOf(navigationMarker);
    if (marker < 0) continue;
    let frame;
    try {
      frame = JSON.parse(line.slice(marker + navigationMarker.length));
    } catch {
      continue;
    }
    for (const window of bounds) {
      if (frame?.playerId !== window.playerId || frame.tick < window.startTick - maximumSampleAgeTicks
          || frame.tick > window.endTick) continue;
      const next = bedrockExpeditionObservation(frame, window.playerId, window.after?.tick ?? window.before?.tick ?? -1);
      if (!next) continue;
      if (next.tick <= window.startTick) window.before = next;
      else window.after = next;
    }
  }
  return bounds.map(({ before, after, endTick }) => {
    if (!before || !after || endTick - after.tick > maximumSampleAgeTicks) {
      throw new Error('Missing two fresh native observations for the selected client');
    }
    return { before, after };
  });
}

export async function bedrockFoodEvidence(path, playerId, startTick, endTick) {
  const window = { playerId, startTick, endTick };
  if (!validWindow(window)) throw new Error('Expected an ordered native input window for one client');
  const [{ before, after }] = await nativeObservations(path, [window]);
  const outcome = verifyExpeditionTask('gather-food', before, after);
  return { playerId, beforeTick: before.tick, afterTick: after.tick, ...outcome };
}

function completeClientSample(sample) {
  return Number.isFinite(sample.health) && Number.isFinite(sample.food)
    && Array.isArray(sample.inventory) && Array.isArray(sample.threats);
}

export async function bedrockPairedControlEvidence(path, actions) {
  if (!Array.isArray(actions) || actions.length !== 2 || actions.some(action =>
    !action || !validWindow(action) || typeof action.inputPath !== 'string' || !action.inputPath.trim()
    || (action.task !== undefined && action.task !== 'gather-food'))
    || new Set(actions.map(action => action.playerId)).size !== 2
    || new Set(actions.map(action => action.inputPath.trim())).size !== 2) {
    throw new Error('Expected two independent native players and input paths');
  }
  const [first, second] = [...actions].sort((a, b) => a.startTick - b.startTick);
  if (first.endTick >= second.startTick) throw new Error('Use disjoint input windows for the two players');

  const [firstActive, firstOther, secondActive, secondOther] = await nativeObservations(path, [
    first, { ...first, playerId: second.playerId }, second, { ...second, playerId: first.playerId },
  ]);
  const horizontalMotion = ({ before, after }) => Math.hypot(
    after.position.x - before.position.x, after.position.z - before.position.z);
  const assess = (action, active, other) => {
    const samples = [active.before, active.after, other.before, other.after];
    const complete = samples.every(completeClientSample);
    const sameDimension = new Set(samples.map(sample => sample.dimension)).size === 1;
    const aligned = Math.abs(active.before.tick - other.before.tick) <= 2
      && Math.abs(active.after.tick - other.after.tick) <= 2;
    const moved = horizontalMotion(active);
    const otherMoved = horizontalMotion(other);
    const outcome = action.task && verifyExpeditionTask(action.task, active.before, active.after);
    return {
      ...action, beforeTick: active.before.tick, afterTick: active.after.tick,
      otherBeforeTick: other.before.tick, otherAfterTick: other.after.tick,
      moved, otherMoved, complete, sameDimension, aligned, outcome,
      completed: complete && sameDimension && aligned && moved >= 1 && otherMoved <= 0.7
        && (!outcome || outcome.completed),
    };
  };
  const turns = [assess(first, firstActive, firstOther), assess(second, secondActive, secondOther)];
  return { completed: turns.every(turn => turn.completed), turns };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , path, playerId, start, end] = process.argv;
  if (!path || !playerId || !start) {
    throw new Error('Usage: node expedition-bedrock-observation.mjs SERVER_LOG (PLAYER_ID START_TICK END_TICK | --paired INPUT_WINDOWS_JSON)');
  }
  const receipt = playerId === '--paired'
    ? await bedrockPairedControlEvidence(path, JSON.parse(await readFile(start, 'utf8')))
    : await bedrockFoodEvidence(path, playerId, Number(start), Number(end));
  console.log(JSON.stringify(receipt));
  process.exitCode = receipt.completed ? 0 : 1;
}

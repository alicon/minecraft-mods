import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { expeditionPlayerFoodCount } from './expedition-home.mjs';
import { verifyExpeditionTask } from './expedition-task-evidence.mjs';

const navigationMarker = 'MUSHROOM_SWITCH_NAVIGATION_STATE ';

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
    threats: frame.nearby?.filter(entity => entity.hostile && !entity.screened && position(entity.pos))
      .map(entity => ({ type: entity.type, distance: distance(frame.position, entity.pos) })),
    companion: dog ? { id: dog.id, dimension: frame.dimension, health: dog.health, distance: distance(frame.position, dog.pos) }
      : undefined,
  };
}

export async function bedrockFoodEvidence(path, playerId, startTick, endTick) {
  const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let before;
  let after;
  for await (const line of lines) {
    const marker = line.indexOf(navigationMarker);
    if (marker < 0) continue;
    let frame;
    try {
      frame = JSON.parse(line.slice(marker + navigationMarker.length));
    } catch {
      continue;
    }
    if (frame.tick > endTick) continue;
    const next = bedrockExpeditionObservation(frame, playerId, after?.tick ?? before?.tick ?? -1);
    if (!next) continue;
    if (next.tick <= startTick) before = next;
    else after = next;
  }
  if (!before || !after) throw new Error('Missing two ordered native observations for the selected client');
  const outcome = verifyExpeditionTask('gather-food', before, after);
  return { playerId, beforeTick: before.tick, afterTick: after.tick, ...outcome };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , path, playerId, start, end] = process.argv;
  const startTick = Number(start);
  const endTick = Number(end);
  if (!path || !playerId || !Number.isSafeInteger(startTick) || !Number.isSafeInteger(endTick) || startTick >= endTick) {
    throw new Error('Usage: node expedition-bedrock-observation.mjs SERVER_LOG PLAYER_ID START_TICK END_TICK');
  }
  const receipt = await bedrockFoodEvidence(path, playerId, startTick, endTick);
  console.log(JSON.stringify(receipt));
  process.exitCode = receipt.completed ? 0 : 1;
}

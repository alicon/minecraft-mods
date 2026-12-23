import { blockAt, distanceSquared, hasSafeExpeditionSupport, isExpeditionHazard } from "./home-blocks.js";

export const CAMP_MAT = "mushroom_yorkie:camp_mat";
const CAMP_RANGE = 24;
// #1640: real Dragon magic killed a dog 5.95 blocks from the cloud.
// Leave another block of clearance and search far enough to escape from the center.
const CLOUD_RADIUS = 7;
const ESCAPE_RANGE = CLOUD_RADIUS + 1;
const SEARCH_LIMIT = 512;
const HOSTILE_RADIUS = 5;
const HOSTILE_REFUGE_RADIUS = 6;
const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function dryCampFooting(dimension, location) {
  const block = blockAt(dimension, location);
  return (block?.isAir || (block?.typeId === CAMP_MAT && !block.isWaterlogged))
    && blockAt(dimension, { ...location, y: location.y + 1 })?.isAir
    && hasSafeExpeditionSupport(dimension, location);
}

function inCloud(cloud, point) {
  return Math.abs(cloud.y - point.y) < 2
    && Math.hypot(cloud.x - point.x, cloud.z - point.z) <= (cloud.radius ?? CLOUD_RADIUS);
}

export function outsideClouds(clouds, point) {
  return !clouds.some(cloud => inCloud(cloud, point));
}

export function outsideAttackerRange(attacker, point) {
  return !attacker || distanceSquared(attacker, point) >= HOSTILE_RADIUS ** 2;
}

export function isRetreatRefuge(dimension, clouds, attacker, point) {
  return dryCampFooting(dimension, point) && outsideClouds(clouds, point)
    && (!attacker || distanceSquared(attacker, point) >= HOSTILE_REFUGE_RADIUS ** 2);
}

export function canStepTo(dimension, clouds, from, to, attacker) {
  return dryCampFooting(dimension, { ...to, y: Math.floor(to.y) })
    && (!attacker || distanceSquared(attacker, to) >= Math.min(HOSTILE_RADIUS ** 2, distanceSquared(attacker, from)))
    && clouds.every(cloud => !inCloud(cloud, to)
      || (inCloud(cloud, from) && distanceSquared(cloud, to) > distanceSquared(cloud, from)));
}

function exposedFooting(dimension, point, includeLiquidBlocks = false) {
  const ground = dimension.getBlockFromRay({ x: point.x + 0.5, y: point.y + 0.9, z: point.z + 0.5 },
    { x: 0, y: -1, z: 0 }, { maxDistance: 3.9, includePassableBlocks: false, includeLiquidBlocks })?.block;
  if (!ground) return true;
  for (let y = point.y; y >= ground.y; y--) {
    const block = blockAt(dimension, { ...point, y });
    if (!block || isExpeditionHazard(block)) return true;
  }
  return false;
}

export function unsafeTrailStep(dimension, step, dx, dz, approachingEdge, handlerOnDryGround) {
  const block = blockAt(dimension, step);
  if (block?.typeId === "minecraft:portal" || block?.typeId === "minecraft:nether_portal") return false;
  const support = blockAt(dimension, { ...step, y: step.y - 1 });
  if (!block || isExpeditionHazard(block) || isExpeditionHazard(support)) {
    return true;
  }
  if (approachingEdge && handlerOnDryGround && (block.isLiquid || support?.isLiquid)) return true;
  if (approachingEdge && exposedFooting(dimension, step, true)) return true;
  return exposedFooting(dimension, { x: step.x + dz, y: step.y, z: step.z + dx })
    && exposedFooting(dimension, { x: step.x - dz, y: step.y, z: step.z - dx });
}

export function dryTrailRecovery(dimension, location, handlerLocation) {
  const x = Math.floor(location.x), y = Math.floor(location.y), z = Math.floor(location.z);
  if (!blockAt(dimension, { x, y: y - 1, z })?.isLiquid) return undefined;
  const neighbors = STEPS.map(([dx, dz]) => ({ x: x + dx + 0.5, y, z: z + dz + 0.5 }));
  return neighbors.filter(spot => dryCampFooting(dimension, spot))
    .sort((a, b) => distanceSquared(a, location) - distanceSquared(b, location)
      || distanceSquared(a, handlerLocation) - distanceSquared(b, handlerLocation))[0];
}

export function dryCausewayEntrance(dimension, location, handler, { dx, dz }) {
  const center = point => ({
    x: Math.floor(point.x) + 0.5, y: Math.floor(point.y), z: Math.floor(point.z) + 0.5,
  });
  const start = center(location);
  const target = center(handler);
  const along = dx ? "x" : "z";
  const across = dx ? "z" : "x";
  const direction = dx || dz;
  const remaining = (target[along] - start[along]) * direction;
  if (start.y !== target.y || remaining < 2 || remaining > 12
    || !dryCampFooting(dimension, start) || !dryCampFooting(dimension, target)) return [];
  if (!isCausewayGap(dimension, { ...start, [along]: start[along] + direction })) return [];
  const lateral = Math.sign(target[across] - start[across]);
  const path = [];
  const width = Math.min(4, Math.abs(target[across] - start[across]));
  for (let offset = 1; offset <= width; offset++) {
    const entrance = { ...start, [across]: start[across] + offset * lateral };
    if (!dryCampFooting(dimension, entrance)) break;
    path.push(entrance);
    let connected = true;
    for (let step = 1; step <= remaining; step++) {
      if (!dryCampFooting(dimension, { ...entrance, [along]: entrance[along] + step * direction })) {
        connected = false;
        break;
      }
    }
    if (connected) return [...path, { ...entrance, [along]: entrance[along] + direction }];
  }
  return [];
}

function isCausewayGap(dimension, point) {
  const block = blockAt(dimension, point);
  const support = blockAt(dimension, { ...point, y: point.y - 1 });
  const isWater = block => block?.typeId === "minecraft:water" || block?.typeId === "minecraft:flowing_water";
  return isWater(block) || isWater(support)
    || (block?.isAir && support?.isAir && exposedFooting(dimension, block.location, true));
}

export function findRetreat(dimension, location, camp, clouds, attacker) {
  const start = { x: Math.floor(location.x) + 0.5, y: Math.floor(location.y), z: Math.floor(location.z) + 0.5 };
  const isRefuge = point => isRetreatRefuge(dimension, clouds, attacker, point);
  const safeHere = isRefuge(start);
  if (safeHere && (!camp || distanceSquared(start, camp) === 0)) {
    return isRefuge(location) ? [] : [start];
  }

  const queue = [{ step: start, parent: undefined }];
  const seen = new Set([`${start.x},${start.z}`]);
  const escapeRange = clouds.reduce((range, cloud) => inCloud(cloud, location)
    ? Math.max(range, (cloud.radius ?? CLOUD_RADIUS) + 1) : range, ESCAPE_RANGE);
  const searchRadius = camp ? CAMP_RANGE : escapeRange;
  let escape;
  for (let i = 0; i < queue.length && i < SEARCH_LIMIT; i++) {
    const node = queue[i];
    const { step } = node;
    if (camp && step.x === camp.x && step.z === camp.z && step.y === camp.y) {
      return routeTo(node);
    }
    if (!escape && !safeHere && distanceSquared(step, start) <= escapeRange ** 2
        && isRefuge(step)) {
      escape = node;
      if (!camp) break;
    }
    // The first impulse starts at the dog's feet. Rounding them to the
    // tile center can make an inward step look safe on every replan (#3025).
    const from = node.parent ? step : location;
    for (const [dx, dz] of STEPS) {
      const to = { x: step.x + dx, y: step.y, z: step.z + dz };
      const key = `${to.x},${to.z}`;
      if (seen.has(key) || distanceSquared(to, start) > searchRadius ** 2
          || !canStepTo(dimension, clouds, from, to, attacker)) continue;
      // A farther tile can still start with a turn into breath. Check the
      // direction, since the controller travels only part of a tile per tick.
      if (!node.parent && clouds.some(cloud => inCloud(cloud, from)
          && (to.x - from.x) * (from.x - cloud.x) + (to.z - from.z) * (from.z - cloud.z) < 0)) continue;
      seen.add(key);
      queue.push({ step: to, parent: node });
    }
  }
  // A low moving body can cover the whole dry pad. Take one checked outward
  // step while looking for a complete route beyond its warning.
  const shortRetreat = escapeRange > ESCAPE_RANGE ? queue[1] : undefined;
  return routeTo(escape ?? shortRetreat);
}

function routeTo(node) {
  const steps = [];
  for (let current = node; current?.parent; current = current.parent) steps.push(current.step);
  return steps.reverse();
}

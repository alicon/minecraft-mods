import { hasDrySupport } from './expedition-navigation.mjs';

const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const LAVA = 'minecraft:lava';
const LOOSE_FLOOR = /:(?:gravel|(?:red_)?sand)$/;
export const CASTING_GROUND_COVER = /^minecraft:(?:short_grass|tall_grass|fern|large_fern|dead_bush|short_dry_grass|tall_dry_grass|bush|wildflowers|leaf_litter|pink_petals|dandelion|poppy|cornflower|oxeye_daisy|azure_bluet|allium|blue_orchid|lily_of_the_valley|[a-z_]+_tulip|torchflower|snow)$/;
const TALL_COVER = /^minecraft:(?:tall_grass|large_fern|tall_dry_grass)$/;
const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const RISES = [0, -1, 1];
const CELLS_PER_FRAME = 10;
const AT_MOST_BANK_STEPS = 28;

const offset = ([x, y, z], [dx, dz], dy = 0) => [x + dx, y + dy, z + dz];
const below = ([x, y, z]) => [x, y - 1, z];
const key = pos => pos.join(',');

export function portalSiteBlock({ origin: [x, y, z], front: [dx, dz] }, across, height, depth) {
  return [x + across * dz + depth * dx, y + height, z - across * dx + depth * dz];
}

export function castingPark(site) {
  // Leave the last dry tile for the player so a following dog can stop behind them.
  return portalSiteBlock(site, -7, 0, 3);
}

function dryRoutes(start, dry, maxSteps, clearHead = () => true) {
  if (!dry(start)) return new Map();
  const queue = [{ pos: start, path: [start] }];
  const paths = new Map([[key(start), queue[0].path]]);
  for (const { pos, path } of queue) {
    if (path.length > maxSteps) continue;
    for (const dy of RISES) {
      for (const direction of DIRECTIONS) {
        const next = offset(pos, direction, dy);
        const id = key(next);
        if (paths.has(id) || !dry(next)) continue;
        if (dy > 0 && !clearHead([pos[0], pos[1] + 2, pos[2]])) continue;
        if (dy < 0 && !clearHead([next[0], next[1] + 2, next[2]])) continue;
        const route = [...path, next];
        paths.set(id, route);
        queue.push({ pos: next, path: route });
      }
    }
  }
  return paths;
}

function fitsMold(site, dry, clearAt) {
  // The front row is also a staircase. The ring and its two-cell molds
  // occupy the four center columns, facing the dry approach.
  if (!dry(portalSiteBlock(site, -7, 0, 4))) return false;
  for (let across = -7; across <= 3; across++) {
    for (let depth = -2; depth <= 3; depth++) {
      if (!dry(portalSiteBlock(site, across, 0, depth))) return false;
      const ceiling = depth <= 0 && across >= -2 ? 5
        : depth === 1 && across >= -6 && across <= 2 ? Math.min(6, across + 8) : 1;
      for (let height = 2; height <= ceiling; height++) {
        if (!clearAt(portalSiteBlock(site, across, height, depth), height)) return false;
      }
    }
  }
  return true;
}

function moldAt(site, [x, , z]) {
  const dx = x - site.origin[0];
  const dz = z - site.origin[2];
  const across = dx * site.front[1] - dz * site.front[0];
  const depth = dx * site.front[0] + dz * site.front[1];
  return (depth >= -2 && depth <= 0 && across >= -2 && across <= 3)
    || (depth === 1 && across >= -6 && across <= 2);
}

function connectedPools(lava, minimum = CELLS_PER_FRAME) {
  const remaining = new Map(lava.map(pos => [key(pos), pos]));
  const pools = [];
  for (const [id, start] of remaining) {
    remaining.delete(id);
    const pool = [start];
    for (const pos of pool) {
      for (const direction of DIRECTIONS) {
        const next = offset(pos, direction);
        if (remaining.delete(key(next))) pool.push(next);
      }
    }
    if (pool.length >= minimum) pools.push(pool);
  }
  return pools;
}

function intakeRoutes(pool, paths) {
  return pool.flatMap(pos => {
    let best;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) + Math.abs(dz) > 3) continue;
        for (const dy of [1, 2, 0]) {
          const stance = [pos[0] + dx, pos[1] + dy, pos[2] + dz];
          const path = paths.get(key(stance));
          if (path && (!best || path.length < best.path.length)) best = { pos, path };
        }
      }
    }
    return best ? [best] : [];
  }).sort((a, b) => a.path.length - b.path.length);
}

function castingTerrain(view) {
  const blocks = new Map(view.cells.map(cell => [key([cell.x, cell.y, cell.z]), cell.b]));
  const inside = pos => pos.every((v, axis) => v >= view.origin[axis] && v < view.origin[axis] + view.size[axis]);
  const air = pos => inside(pos) && (!blocks.has(key(pos)) || AIR.test(blocks.get(key(pos))));
  const clearHead = pos => air(pos) || (inside(pos) && TALL_COVER.test(blocks.get(key(pos))));
  const clearAt = (pos, height) => air(pos) || (height === 2 && clearHead(pos));
  const dry = pos => {
    const floor = below(pos);
    const support = blocks.get(key(floor));
    const atFoot = blocks.get(key(pos));
    return inside(floor) && hasDrySupport(support)
      && (!LOOSE_FLOOR.test(support) || hasDrySupport(blocks.get(key(below(floor)))))
      && (air(pos) || inside(pos) && CASTING_GROUND_COVER.test(atFoot)) && clearHead([pos[0], pos[1] + 1, pos[2]]);
  };
  const lavaPools = (height, minimum) => connectedPools(view.cells.filter(cell => cell.b === LAVA
    && Math.abs(cell.y - (height - 1)) <= 4
    && air([cell.x, cell.y + 1, cell.z])).map(cell => [cell.x, cell.y, cell.z]), minimum);
  return { dry, clearAt, clearHead, lavaPools };
}

export function refreshCastingIntakes(view, site, remaining) {
  if (!view?.cells || !view.origin || !view.size || view.stats?.unloadedChunks
      || !Number.isInteger(remaining) || remaining < 1 || remaining > CELLS_PER_FRAME) return null;
  const { dry, clearHead, lavaPools } = castingTerrain(view);
  const departure = portalSiteBlock(site, -7, 0, 1);
  const bank = dryRoutes(departure, pos => dry(pos) && !moldAt(site, pos), AT_MOST_BANK_STEPS, clearHead);
  const sources = lavaPools(site.origin[1], remaining).map(pool => intakeRoutes(pool, bank))
    .find(routes => routes.length >= remaining);
  return sources ? { ...site, path: [departure], sources } : null;
}

export function findPortalCastingSite(view, player, companionPosition) {
  if (!view?.cells || !view.origin || !view.size || view.stats?.unloadedChunks) return null;
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  const { dry, clearAt, clearHead, lavaPools } = castingTerrain(view);
  const pools = lavaPools(start[1]);
  if (!pools.length) return null;
  const approaches = dryRoutes(start, dry, AT_MOST_BANK_STEPS, clearHead);
  const reachable = pools.filter(pool => intakeRoutes(pool, approaches).length >= CELLS_PER_FRAME);
  if (!reachable.length) return null;
  const candidates = [...approaches.values()].flatMap(path =>
    DIRECTIONS.map(front => ({ origin: path.at(-1), front })));
  function firstUsable(sites, maxApproach = Infinity) {
    for (const site of sites) {
      if (!fitsMold(site, dry, clearAt)) continue;
      const departure = portalSiteBlock(site, -7, 0, 1);
      const pathToDeparture = approaches.get(key(departure));
      if (!pathToDeparture || pathToDeparture.length > maxApproach) continue;
      const bank = dryRoutes(departure, pos => dry(pos) && !moldAt(site, pos), AT_MOST_BANK_STEPS, clearHead);
      for (const pool of reachable) {
        const sources = intakeRoutes(pool, bank);
        if (sources.length >= CELLS_PER_FRAME) return { ...site, path: pathToDeparture, sources };
      }
    }
    return null;
  }

  const initial = firstUsable(candidates);
  if (!initial || !Array.isArray(companionPosition) || companionPosition.length !== 3
      || !companionPosition.every(Number.isFinite)) return initial;
  const fromDog = dryRoutes(companionPosition.map(Math.floor), dry, AT_MOST_BANK_STEPS, clearHead);
  if (!fromDog.size) return initial;
  const routeLength = site => fromDog.get(key(castingPark(site)))?.length ?? Infinity;
  const originalDistance = routeLength(initial);
  const lava = view.cells.filter(({ b }) => b === LAVA);
  const lavaClearance = ([x, y, z]) => Math.min(...lava
    .filter(cell => Math.abs(cell.y - y) <= 4)
    .map(cell => (cell.x - x) ** 2 + (cell.z - z) ** 2));
  const originalClearance = lavaClearance(castingPark(initial));
  // Move the work to a bank the dog can reach sooner while preserving the
  // player's dry approach and the original parking spot's lava clearance.
  const closer = candidates.filter(site => routeLength(site) < originalDistance
      && lavaClearance(castingPark(site)) >= originalClearance)
    .sort((a, b) => routeLength(a) - routeLength(b));
  return firstUsable(closer, initial.path.length) ?? initial;
}

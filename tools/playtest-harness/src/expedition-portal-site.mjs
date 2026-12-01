import { hasDrySupport } from './expedition-navigation.mjs';

const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const LAVA = 'minecraft:lava';
const LOOSE_FLOOR = /:(?:gravel|(?:red_)?sand)$/;
export const CASTING_GROUND_COVER = /^minecraft:(?:short_grass|fern|dead_bush|dandelion|poppy)$/;
const DIRECTIONS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const CELLS_PER_FRAME = 10;
const AT_MOST_BANK_STEPS = 24;

const offset = ([x, y, z], [dx, dz]) => [x + dx, y, z + dz];
const below = ([x, y, z]) => [x, y - 1, z];
const key = pos => pos.join(',');

export function portalSiteBlock({ origin: [x, y, z], front: [dx, dz] }, across, height, depth) {
  return [x + across * dz + depth * dx, y + height, z - across * dx + depth * dz];
}

function dryRoutes(start, dry, maxSteps) {
  if (!dry(start)) return new Map();
  const queue = [{ pos: start, path: [start] }];
  const paths = new Map([[key(start), queue[0].path]]);
  for (const { pos, path } of queue) {
    if (path.length > maxSteps) continue;
    for (const direction of DIRECTIONS) {
      const next = offset(pos, direction);
      const id = key(next);
      if (paths.has(id) || !dry(next)) continue;
      const route = [...path, next];
      paths.set(id, route);
      queue.push({ pos: next, path: route });
    }
  }
  return paths;
}

function fitsMold(site, dry, air) {
  // The front row is also a staircase. The ring and its two-cell molds
  // occupy the four center columns, facing the dry approach.
  if (!dry(portalSiteBlock(site, -7, 0, 4))) return false;
  for (let across = -7; across <= 3; across++) {
    for (let depth = -2; depth <= 3; depth++) {
      if (!dry(portalSiteBlock(site, across, 0, depth))) return false;
      const ceiling = depth <= 0 && across >= -2 ? 5
        : depth === 1 && across >= -6 && across <= 2 ? Math.min(6, across + 8) : 1;
      for (let height = 2; height <= ceiling; height++) {
        if (!air(portalSiteBlock(site, across, height, depth))) return false;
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

function connectedPools(lava) {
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
    if (pool.length >= CELLS_PER_FRAME) pools.push(pool);
  }
  return pools;
}

function intakeRoutes(pool, paths) {
  return pool.flatMap(pos => {
    let best;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        if (Math.abs(dx) + Math.abs(dz) > 3) continue;
        const stance = [pos[0] + dx, pos[1] + 1, pos[2] + dz];
        const path = paths.get(key(stance));
        if (path && (!best || path.length < best.path.length)) best = { pos, path };
      }
    }
    return best ? [best] : [];
  }).sort((a, b) => a.path.length - b.path.length);
}

export function findPortalCastingSite(view, player) {
  if (!view?.cells || !view.origin || !view.size || view.stats?.unloadedChunks) return null;
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  const blocks = new Map(view.cells.map(cell => [key([cell.x, cell.y, cell.z]), cell.b]));
  const inside = pos => pos.every((v, axis) => v >= view.origin[axis] && v < view.origin[axis] + view.size[axis]);
  const air = pos => inside(pos) && (!blocks.has(key(pos)) || AIR.test(blocks.get(key(pos))));
  const dry = pos => {
    const floor = below(pos);
    const support = blocks.get(key(floor));
    const atFoot = blocks.get(key(pos));
    return inside(floor) && hasDrySupport(support)
      && (!LOOSE_FLOOR.test(support) || hasDrySupport(blocks.get(key(below(floor)))))
      && (air(pos) || inside(pos) && CASTING_GROUND_COVER.test(atFoot)) && air([pos[0], pos[1] + 1, pos[2]]);
  };
  const pools = connectedPools(view.cells.filter(cell => cell.b === LAVA && cell.y === start[1] - 1
    && air([cell.x, cell.y + 1, cell.z])).map(cell => [cell.x, cell.y, cell.z]));
  if (!pools.length) return null;
  const approaches = dryRoutes(start, dry, AT_MOST_BANK_STEPS);
  const reachable = pools.filter(pool => intakeRoutes(pool, approaches).length >= CELLS_PER_FRAME);
  if (!reachable.length) return null;
  for (const path of approaches.values()) {
    const origin = path.at(-1);
    for (const front of DIRECTIONS) {
      const site = { origin, front };
      if (!fitsMold(site, dry, air)) continue;
      const departure = portalSiteBlock(site, -7, 0, 1);
      const pathToDeparture = approaches.get(key(departure));
      if (!pathToDeparture) continue;
      const bank = dryRoutes(departure, pos => dry(pos) && !moldAt(site, pos), AT_MOST_BANK_STEPS);
      for (const pool of reachable) {
        const sources = intakeRoutes(pool, bank);
        if (sources.length >= CELLS_PER_FRAME) return { ...site, path: pathToDeparture, sources };
      }
    }
  }
  return null;
}

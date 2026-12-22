import { dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';

const radians = Math.PI / 180;
const air = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']);
const headings = [-45, 45, -90, 90, -135, 135, 0];
const horizontalDistance = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const bucket = pos => pos.map(Math.floor);
const headingTo = (a, b) => Math.atan2(a[0] - b[0], b[2] - a[2]) / radians;
const normalize = yaw => ((yaw % 360 + 540) % 360) - 180;
const cardinal = [[1, 0], [-1, 0], [0, 1], [0, -1]];

export function stalledNavigation(samples, failedMoves = 0) {
  const latest = samples.at(-1);
  if (!latest) return;
  const window = samples.filter(pose => pose.dimension === latest.dimension && latest.gameTime - pose.gameTime <= 210);
  const start = window[0];
  const ticks = latest.gameTime - start.gameTime;
  if (ticks < 110 || window.length < 5) return;
  const displacement = Math.max(...window.map(pose => horizontalDistance(
    [pose.position.x, pose.position.y, pose.position.z],
    [start.position.x, start.position.y, start.position.z],
  )));
  const turned = window.slice(1).reduce((total, pose, i) => total + Math.abs(normalize(pose.yaw - window[i].yaw)), 0);
  if (displacement < 1.4 && (turned >= 300 || failedMoves >= 3)) return {
    ticks, displacement: Math.round(displacement * 100) / 100, turned: Math.round(turned), failedMoves,
  };
}

function ray(grid, eye, direction, distance, seen) {
  const tile = bucket(eye);
  const signs = direction.map(Math.sign);
  const crossing = direction.map((d, axis) => d ? (tile[axis] + Number(d > 0) - eye[axis]) / d : Infinity);
  const intervals = direction.map(d => d ? Math.abs(1 / d) : Infinity);
  let traveled = 0;
  while (traveled <= distance) {
    if (tile.some((coord, i) => coord < grid.origin[i] || coord >= grid.origin[i] + grid.size[i])) return 'unknown';
    const key = String(tile);
    const block = grid.blocks.get(key);
    if (block && !air.has(block)) return { key, block };
    seen?.add(key);
    traveled = Math.min(...crossing);
    for (let axis = 0; axis < 3; axis++) {
      if (Math.abs(crossing[axis] - traveled) > 1e-8) continue;
      tile[axis] += signs[axis];
      crossing[axis] += intervals[axis];
    }
  }
  return null;
}

function terrainView(volume, pose) {
  if (!volume?.origin || !volume.size || volume.stats?.unloadedChunks || !volume.cells) return;
  const source = new Map(volume.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const grid = { origin: volume.origin, size: volume.size, blocks: source };
  const eye = [pose.position.x, pose.position.y + 1.62, pose.position.z];
  return { grid, eye };
}

export function visibleBlockCenters(volume, pose, positions) {
  const visible = new Set();
  const view = terrainView(volume, pose);
  if (!view) return visible;
  const { grid, eye } = view;
  for (const pos of positions) {
    const delta = pos.map((value, axis) => value + 0.5 - eye[axis]);
    const distance = Math.hypot(...delta);
    const hit = ray(grid, eye, delta.map(d => d / distance), distance);
    if (hit?.key === String(pos)) visible.add(hit.key);
  }
  return visible;
}

export function firstPersonTerrain(volume, pose, entities = []) {
  const empty = new Set();
  const blocks = new Map();
  const view = terrainView(volume, pose);
  if (!view) return { empty, blocks, animals: [] };
  const { grid, eye } = view;
  for (let yawOffset = -42; yawOffset <= 42; yawOffset += 3) {
    const yaw = (pose.yaw + yawOffset) * radians;
    for (let pitchOffset = -28; pitchOffset <= 28; pitchOffset += 2) {
      const pitch = (pose.pitch + pitchOffset) * radians;
      const unit = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
      const along = new Set();
      const hit = ray(grid, eye, unit, 28, along);
      for (const key of along) empty.add(key);
      if (hit?.key) blocks.set(hit.key, hit.block);
    }
  }
  const animals = entities.filter(entity => {
    if (!entity.pos || entity.distance > 28) return false;
    const center = [entity.pos[0], entity.pos[1] + 0.55, entity.pos[2]];
    const delta = center.map((coordinate, i) => coordinate - eye[i]);
    const range = Math.hypot(...delta);
    if (range < 0.1 || Math.abs(normalize(headingTo(eye, center) - pose.yaw)) > 40
        || Math.abs(-Math.asin(delta[1] / range) / radians - pose.pitch) > 26) return false;
    return !ray(grid, eye, delta.map(n => n / range), range - 0.15);
  }).map(({ id, type, pos, distance }) => ({ id, type, pos: bucket(pos), distance: Math.round(distance) }));
  return { empty, blocks, animals };
}

function supportsSteps(memory, x, y, z) {
  return hasDrySupport(memory.blocks.get(String([x, y - 1, z])))
    && memory.empty.has(String([x, y, z])) && memory.empty.has(String([x, y + 1, z]));
}

export function straightVisibleStep(memory, pose, destination, avoided = new Set()) {
  const start = bucket([pose.position.x, pose.position.y, pose.position.z]);
  const dx = destination[0] + 0.5 - pose.position.x;
  const dz = destination[2] + 0.5 - pose.position.z;
  const length = Math.hypot(dx, dz);
  for (let distance = Math.min(10, Math.floor(length)); distance >= 3; distance--) {
    const end = [Math.floor(pose.position.x + dx * distance / length), start[1],
      Math.floor(pose.position.z + dz * distance / length)];
    let clear = true;
    for (let sample = 1; sample <= distance * 4; sample++) {
      const fraction = sample / (distance * 4);
      const x = Math.floor(pose.position.x + (end[0] + 0.5 - pose.position.x) * fraction);
      const z = Math.floor(pose.position.z + (end[2] + 0.5 - pose.position.z) * fraction);
      if ((x !== start[0] || z !== start[2]) && (avoided.has(String([x, z])) || !supportsSteps(memory, x, start[1], z))) {
        clear = false;
        break;
      }
    }
    if (clear) return end;
  }
}

export function visibleRouteStep(memory, pose, destination, visited, rejectedSteps, minimumRange = 2, avoided = new Set()) {
  const here = bucket([pose.position.x, pose.position.y, pose.position.z]);
  const cells = [...memory.blocks].map(([key, b]) => {
    const [x, y, z] = key.split(',').map(Number);
    return { x, y, z, b };
  });
  const knownAir = !avoided.size ? memory.empty : new Set([...memory.empty].filter(key => {
    const [x, , z] = key.split(',');
    return !avoided.has(String([x, z]));
  }));
  let waypoint;
  const next = dryWaypoint(cells, here, visited, destination, 'surface', rejectedSteps, undefined, undefined, {
    longDryRoute: true, searchSteps: 24, minimumRange, knownAir,
    plannedRoute: route => { waypoint = route.at(-1); },
  });
  return next && { next, waypoint };
}

export function nearbyExitRoute(memory, pose, visited = new Set(), rejected = new Set(), remembered = []) {
  const start = bucket([pose.position.x, pose.position.y, pose.position.z]);
  const cells = [...memory.blocks].map(([key, b]) => {
    const [x, y, z] = key.split(',').map(Number);
    return { x, y, z, b };
  });
  const known = key => memory.empty.has(key) || memory.blocks.has(key);
  const uncovered = ([x, y, z]) => [2, 3].every(dy => memory.empty.has(String([x, y + dy, z])));
  const candidates = cells.filter(cell => hasDrySupport(cell.b))
    .map(({ x, y, z }) => [x, y + 1, z])
    .filter(([x, y, z]) => Math.abs(y - start[1]) <= 1 && horizontalDistance([x, y, z], start) <= 6
      && !visited.has(String([x, y, z])) && supportsSteps(memory, x, y, z));
  const score = ([x, y, z]) => Number(remembered.some(tile => String(tile) === String([x, y, z]))) * 100
    + Number(uncovered([x, y, z])) * 10
    + cardinal.filter(([dx, dz]) => !known(String([x + dx, y, z + dz]))).length
    + horizontalDistance([x, y, z], start) * 0.1;
  candidates.sort((a, b) => score(b) - score(a));
  for (const target of candidates) {
    const next = dryWaypoint(cells, start, [], undefined, 'surface', rejected, undefined, [target], {
      longDryRoute: true, knownAir: memory.empty,
    });
    if (next) return { next, target, openOverhead: uncovered(target) };
  }
}

export async function surveyNearbyExit(action, pose, visited, rejected, remembered = [], { stopInOpen = false } = {}) {
  const center = bucket([pose.position.x, pose.position.y, pose.position.z]);
  const volume = await action('get_blocks', { center, size: [17, 13, 17], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return;
  await action('look', { pitch: -80 });
  const upward = await action('observe');
  if (!upward?.inWorld || upward.dead || !upward.position) return;
  const { blocks } = firstPersonTerrain(volume, upward);
  const underRoof = blocks.has(String([center[0], center[1] + 2, center[2]]));
  if (!underRoof && stopInOpen) return { underRoof };
  const memory = { empty: new Set(), blocks: new Map() };
  const look = async (yaw, pitch) => {
    await action('look', { yaw, pitch });
    const view = await action('observe');
    if (!view?.inWorld || view.dead || view.threats?.some(threat => threat.distance <= 6)) return false;
    const seen = firstPersonTerrain(volume, view);
    for (const key of seen.empty) memory.empty.add(key);
    for (const [key, block] of seen.blocks) memory.blocks.set(key, block);
    return true;
  };
  const nextMemory = remembered.find(tile => !visited.has(String(tile)));
  let route;
  if (nextMemory) {
    const yaw = headingTo([pose.position.x, pose.position.y, pose.position.z], nextMemory.map(value => value + 0.5));
    if (!await look(yaw, 12) || !await look(yaw, 42)) return;
    route = nearbyExitRoute(memory, pose, visited, rejected, remembered);
    if (!remembered.some(tile => String(tile) === String(route?.target))) route = undefined;
  }
  if (!route) {
    for (let turn = 0; turn < 8; turn++) {
      if (!await look(turn % 4 * 90, turn < 4 ? 12 : 42)) return;
    }
    route = nearbyExitRoute(memory, pose, visited, rejected, remembered);
  }
  const covered = [...memory.blocks.keys()].map(key => key.split(',').map(Number))
    .filter(([x, y, z]) => y === center[1] + 2 && Math.hypot(x - center[0], z - center[2]) <= 4)
    .map(([x, , z]) => String([x, z]));
  const door = [...memory.blocks].filter(([, block]) => /^minecraft:(?!iron_).*_door$/.test(block))
    .map(([key]) => key.split(',').map(Number))
    .filter(([x, y, z]) => y === center[1] && Math.hypot(x + 0.5 - pose.position.x, z + 0.5 - pose.position.z) <= 3)
    .sort((a, b) => horizontalDistance(center, a) - horizontalDistance(center, b))[0];
  return { route, door, underRoof, covered };
}

export function visibleLandingAcrossWater(memory, pose, destination) {
  const start = bucket([pose.position.x, pose.position.y, pose.position.z]);
  const banks = [];
  for (const [key, block] of memory.blocks) {
    if (!hasDrySupport(block)) continue;
    const [x, floor, z] = key.split(',').map(Number);
    if (Math.abs(floor + 1 - start[1]) > 1 || !supportsSteps(memory, x, floor + 1, z)) continue;
    const end = [x, floor + 1, z];
    const span = Math.ceil(horizontalDistance(start, end));
    if (span < 7 || span > 27) continue;
    let seenWater = 0;
    for (let index = 1; index < span; index++) {
      const tx = Math.floor(pose.position.x + (x + 0.5 - pose.position.x) * index / span);
      const tz = Math.floor(pose.position.z + (z + 0.5 - pose.position.z) * index / span);
      if (memory.blocks.get(String([tx, start[1] - 1, tz])) === 'minecraft:water') seenWater++;
    }
    if (seenWater >= Math.max(4, (span - 1) * 0.7)) banks.push({ end, span });
  }
  return banks.sort((a, b) => horizontalDistance(a.end, destination) + a.span * 0.5
    - horizontalDistance(b.end, destination) - b.span * 0.5)[0]?.end;
}

export function fieldVision() {
  const memory = { empty: new Set(), blocks: new Map() };
  const views = [];
  let previous;
  let lastTurn;
  return {
    memory,
    async observe(action, pose, destination, { side = false, avoided } = {}) {
      const here = [pose.position.x, pose.position.y, pose.position.z];
      if (!side && previous && pose.gameTime - previous.tick < 85
          && horizontalDistance(here, previous.from) < 8) {
        return { ...previous, openWalk: straightVisibleStep(memory, pose, destination, avoided) };
      }
      const direct = headingTo(here, destination);
      const yaw = side ? direct + headings[(lastTurn = ((lastTurn ?? -1) + 1) % headings.length)] : direct;
      await action('look', { yaw, pitch: 18 });
      const view = await action('observe');
      if (!view?.inWorld || !view.position || !Number.isFinite(view.yaw) || !Number.isFinite(view.pitch)) return previous;
      const center = bucket([view.position.x, view.position.y - 2, view.position.z]);
      const volume = await action('get_blocks', { center, size: [57, 23, 57], format: 'json' });
      const entities = await action('get_entities', { radius: 28, max: 56 });
      const seen = firstPersonTerrain(volume, view, entities?.entities);
      views.push(seen);
      if (views.length > 8) views.shift();
      memory.empty.clear();
      memory.blocks.clear();
      for (const frame of views) {
        for (const cell of frame.empty) {
          memory.empty.add(cell);
          memory.blocks.delete(cell);
        }
        for (const [cell, type] of frame.blocks) {
          memory.blocks.set(cell, type);
          memory.empty.delete(cell);
        }
      }
      const nearest = [...seen.blocks].map(([key, block]) => ({ pos: key.split(',').map(Number), block }))
        .sort((a, b) => horizontalDistance(a.pos, here) - horizontalDistance(b.pos, here));
      const distinctSurfaces = new Map();
      for (const hit of nearest) {
        if (!distinctSurfaces.has(hit.block)) distinctSurfaces.set(hit.block, hit);
      }
      previous = {
        tick: view.gameTime, from: here, facing: Math.round(normalize(view.yaw)),
        openWalk: straightVisibleStep(memory, view, destination, avoided),
        blocksInView: [...distinctSurfaces.values()].slice(0, 12),
        entitiesInView: seen.animals.slice(0, 12),
      };
      return previous;
    },
  };
}

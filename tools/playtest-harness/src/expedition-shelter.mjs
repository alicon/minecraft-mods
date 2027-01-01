import { setTimeout } from 'node:timers/promises';
import { dryWaypoint, gap, hasDrySupport, hasPlacedBed, isQuarryHazard } from './expedition-navigation.mjs';

const BEDS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray',
  'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'].map(color => `minecraft:${color}_bed`);
export const SHELTER_BED_SCAN_RADIUS = 32;
const DOOR = /^minecraft:(?:oak|birch|spruce|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo)_door$/;
const OPENABLE_PASSAGE = /^minecraft:[a-z0-9_]+_(?:door|fence_gate|trapdoor)$/;
export const canOpenPassage = block => OPENABLE_PASSAGE.test(block ?? '')
  && block !== 'minecraft:iron_door' && block !== 'minecraft:iron_trapdoor';
const ROOF = /^minecraft:(?:packed_ice|blue_ice|snow_block|cobblestone|stone_bricks|(?:(?:cut|smooth|chiseled)_)?(?:red_)?sandstone|terracotta|\w+_(?:planks|stairs|slab|log))$/;
const STAIRS = /^minecraft:\w+_stairs$/;
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const distance = (from, to) => Math.hypot(...from.map((value, axis) => value - to[axis]));
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);

// VKGxPg: a snow layer at foot level leaves the same supported doorway walkable in both directions.
// iUzpFU: use walking clearance at shelter doors so grass doesn't hide a usable bed.
function canStand(at, pos) {
  return hasDrySupport(at(pos, -1)) && (gap(at(pos)) || at(pos) === 'minecraft:snow') && gap(at(pos, 1));
}

// S4VTIs: Use the same dry landing both ways, walking past a clear doorstep stair to the yard.
function outsideLanding(at, [x, y, z], dx, dz) {
  const porch = [x + dx, y, z + dz];
  if (STAIRS.test(at(porch, -1) ?? '')) {
    const yard = [x + 2 * dx, y - 1, z + 2 * dz];
    if (gap(at(porch)) && gap(at(porch, 1)) && canStand(at, yard)) return yard;
    return;
  }
  return [porch, [x + dx, y - 1, z + dz]].find(pos => canStand(at, pos));
}

function roomBlocks(cells) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  return ([x, y, z], offset = 0) => blocks.get(`${x},${y + offset},${z}`);
}

// W4i97X: an igloo's mouth is a tunnel, not a gap beside the bed. Walk from the
// bedside to the first footing under the sky, and remember where the way turns.
function walkOut(at, covered, inside) {
  const paths = [[inside]];
  const seen = new Set([String(inside)]);
  for (const path of paths) {
    const [x, y, z] = path.at(-1);
    if (!covered(path.at(-1))) {
      const way = path.toReversed();
      const route = way.filter((pos, i) => i && (i === way.length - 1
        || [0, 2].some(axis => pos[axis] - way[i - 1][axis] !== way[i + 1][axis] - pos[axis])));
      return { entrance: way[0], route };
    }
    for (const [dx, dz] of CARDINAL) {
      const next = [x + dx, y, z + dz];
      if (seen.has(String(next)) || !canStand(at, next)) continue;
      seen.add(String(next));
      paths.push([...path, next]);
    }
  }
}

function roomDoor(cells, at, target, reachable) {
  for (const { x, y, z, b } of cells) {
    const door = [x, y, z];
    if (!DOOR.test(b) || at(door, 1) !== b || !hasDrySupport(at(door, -1))) continue;
    for (const [dx, dz] of CARDINAL) {
      const inside = [x + dx, y, z + dz];
      if (!canStand(at, inside) || !reachable(inside)) continue;
      const entrance = outsideLanding(at, door, -dx, -dz);
      if (entrance && distance(entrance, target) > distance(inside, target)) return { door, entrance, inside };
    }
  }
}

export function chestDoor(cells, chest) {
  const at = roomBlocks(cells);
  if (at(chest) !== 'minecraft:chest' || !hasDrySupport(at(chest, -1))) return;
  return roomDoor(cells, at, chest, inside => distance(inside, chest) < 3.8);
}

export function shelteredBed(cells, bed, { allowOpen = false } = {}) {
  const at = roomBlocks(cells);
  const covered = pos => [2, 3, 4, 5].some(height => ROOF.test(at(pos, height) ?? ''));
  const item = at(bed);
  if (!BEDS.includes(item) || !hasPlacedBed(cells, bed, item) || !covered(bed) || !hasDrySupport(at(bed, -1))) return;
  const site = roomDoor(cells, at, bed, inside => covered(inside) && distance(inside, bed) <= 3);
  if (site) return { bed, ...site };
  // n5d9iR: a furnished shelter can have a walk-in entrance or a lip of soft snow instead of a door.
  if (!allowOpen) return;
  const table = cells.find(c => c.b === 'minecraft:crafting_table' && distance([c.x, c.y, c.z], bed) <= 5);
  if (!table) return;
  const [x, y, z] = bed;
  const bedsides = CARDINAL.map(([dx, dz]) => [x + dx, y, z + dz])
    .filter(inside => canStand(at, inside) && covered(inside));
  let cut;
  for (const inside of bedsides) {
    for (const [ax, az] of CARDINAL) {
      const threshold = [inside[0] + ax, y, inside[2] + az];
      if (!hasDrySupport(at(threshold, -1))) continue;
      const entrance = outsideLanding(at, threshold, ax, az);
      // W4i97X: a landing under the same roof is still indoors, not a way in.
      if (!entrance || covered(entrance) || (entrance[1] < y && at(entrance, 2))) continue;
      const passage = [[threshold[0], y + 1, threshold[2]], threshold];
      // dgdmdl: walk across carpet just as on the approach to the bed.
      const snow = passage.filter(pos => !gap(at(pos)));
      if (snow.some(pos => at(pos) !== 'minecraft:snow_block')) continue;
      if (cells.some(c => Math.abs(c.x - threshold[0]) + Math.abs(c.z - threshold[2]) <= 1
          && c.y >= y && c.y <= y + 2 && isQuarryHazard(c.b))) continue;
      const site = { bed, inside, entrance, snow, table: [table.x, table.y, table.z] };
      if (!snow.length) return site;
      cut ??= site;
    }
  }
  // Walk in by an open way before cutting through a wall.
  for (const inside of bedsides) {
    const out = walkOut(at, covered, inside);
    if (out) return { bed, inside, ...out, snow: [], table: [table.x, table.y, table.z] };
  }
  return cut;
}

export async function findShelteredBed(action, player, excluded, options) {
  const scan = await action('scan_blocks', { blocks: BEDS, radius: SHELTER_BED_SCAN_RADIUS, max: 8,
    ...(options?.center && { center: options.center }) });
  const here = feet(player);
  const beds = scan?.matches.flatMap(match => match.positions).filter(pos => !excluded.has(String(pos))) ?? [];
  for (const bed of beds.sort((a, b) => distance(a, here) - distance(b, here)).slice(0, 4)) {
    const area = await action('get_blocks', { center: bed, size: [11, 13, 11], format: 'json' });
    if (!area?.cells || area.stats?.unloadedChunks) continue;
    const site = shelteredBed(area.cells, bed, options);
    if (site) {
      const entrance = site.entrance;
      if (distance(entrance, here) <= 8 && Math.abs(entrance[1] - here[1]) <= 3) return site;
      // A distant sighting guides local walking until a bounded approach survey can cover the route.
      if (options?.center && distance(entrance, here) > SHELTER_BED_SCAN_RADIUS) {
        options.onSighted?.(site);
        continue;
      }
      // A porch can be level with the scout while the route to it winds around a ridge.
      const center = here.map((value, axis) => Math.floor((value + entrance[axis]) / 2));
      const size = here.map((value, axis) => Math.abs(value - entrance[axis]) + (axis === 1 ? 21 : 27));
      const survey = await action('get_blocks', { center, size, format: 'json' });
      if (survey?.cells && !survey.stats?.unloadedChunks) {
        // Dirt paths sit one sixteenth below the walking height of a full block.
        const [x, y, z] = here;
        const loweredPath = player.position.y - y >= 0.9 && survey.cells.some(cell =>
          cell.x === x && cell.y === y && cell.z === z && cell.b === 'minecraft:dirt_path');
        const start = loweredPath ? [x, y + 1, z] : here;
        if (dryWaypoint(survey.cells, start, [], entrance, 'surface', undefined, undefined,
          [entrance], { longDryRoute: true, survey })) return { ...site, approach: survey };
      }
      // From a different hillside the same bed might be reachable.
      options?.onSighted?.(site);
      continue;
    }
    excluded.add(String(bed));
  }
}

function hitDoor(player, [x, y, z]) {
  const pos = player?.crosshair?.pos;
  return pos?.[0] === x && pos[2] === z && (pos[1] === y || pos[1] === y + 1);
}

export async function useShelterDoor(action, door) {
  // FdxCUb: use the half already in sight. Aiming at the center from the threshold can hit the floor.
  const use = async player => Boolean((await action('interact_block', { pos: player.crosshair.pos }))?.success);
  const current = await action('observe');
  if (hitDoor(current, door)) return use(current);
  if (!await action('look', { at: door })) return false;
  const player = await action('observe');
  if (hitDoor(player, door)) return use(player);
  if (!player?.position) return false;
  // An open door rests against the side of its cell. Aim at each exposed edge.
  for (const [sideX, sideZ] of CARDINAL) {
    const dx = door[0] + 0.5 + sideX * 0.43 - player.position.x;
    const dz = door[2] + 0.5 + sideZ * 0.43 - player.position.z;
    const dy = door[1] + 0.85 - player.position.y - 1.62;
    await action('look', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
      pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI });
    const aimed = await action('observe');
    if (hitDoor(aimed, door)) return use(aimed);
  }
  return false;
}

// fJxMAW: the walk home from a village animal pen paced inside the fence for 24 s and missed the door. Fence gates
// are not walkable until used. A player in a pen opens the nearest closed gate, so pick the nearest unused one.
export function nearestFenceGate(cells, [px, py, pz], tried = new Set(), reach = 8) {
  let best;
  for (const { x, y, z, b } of cells ?? []) {
    if (!/^minecraft:[a-z0-9_]*fence_gate$/.test(b) || tried.has(`${x},${y},${z}`) || Math.abs(y - py) > 1) continue;
    const d = Math.hypot(x + 0.5 - px, z + 0.5 - pz);
    if (d <= reach && (!best || d < best.d)) best = { pos: [x, y, z], d };
  }
  return best?.pos;
}

export async function openFenceGate(action, gate) {
  const [x, y, z] = gate;
  await action('go_to', { pos: [x, y, z], stopDistance: 2.2, maxTicks: 60 }, { nativeWalkOnly: true }).catch(() => {});
  return Boolean((await action('interact_block', { pos: gate }))?.success);
}

export async function enterShelter(action, site, { beforeClosing, requireClosed = false } = {}) {
  if (!await crossShelterDoor(action, site.door, site.inside, 0.3, 24)) return false;
  if (beforeClosing && !await beforeClosing()) return false;
  if (await useShelterDoor(action, site.door)) return true;
  if (requireClosed) return false;
  // A villager can block Use after the player has already crossed the door.
  // Keep the verified bed when the owner is standing safely inside the room.
  const inside = await action('observe');
  return Boolean(inside?.inWorld && inside.onGround && !inside.inWater && !inside.dead && inside.health >= 14
    && !inside.threats?.some(threat => threat.distance <= 8) && String(feet(inside)) === String(site.inside));
}

export async function leaveShelter(action, { door, entrance }) {
  return crossShelterDoor(action, door, entrance, 0.35, 35);
}

export function shelterExitBeside(cells, [x, y, z], table) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = ([x, y, z], offset = 0) => blocks.get(`${x},${y + offset},${z}`);
  if (![2, 3, 4, 5].some(height => ROOF.test(at([x, y, z], height) ?? ''))) return;
  for (const [dx, dz] of CARDINAL) {
    for (const steps of [1, 2]) {
      const door = [x + steps * dx, y, z + steps * dz];
      const block = at(door);
      if (!DOOR.test(block ?? '') || at(door, 1) !== block || !hasDrySupport(at(door, -1))) continue;
      if (steps === 2 && !canStand(at, [x + dx, y, z + dz])) continue;
      const entrance = outsideLanding(at, door, dx, dz);
      if (entrance && (table ? distance(entrance, table) === 1
        : ![2, 3].some(height => ROOF.test(at(entrance, height) ?? '')))) return { door, entrance };
    }
  }
}

async function crossShelterDoor(action, door, pos, stopDistance, maxTicks) {
  const [x, y, z] = door;
  let blockedByThisDoor = false;
  let openedOther = false;
  for (let attempt = 0; attempt < 4; attempt++) {
    // 9ZB1qx: a second door in the passage was opened last turn; keep the first one as it is.
    if (attempt && !openedOther && !await useShelterDoor(action, door)) {
      // The frame can mask the same threshold while a villager uses its door.
      if (!blockedByThisDoor) break;
      continue;
    }
    openedOther = false;
    // fU8ogt: let the door handler open the way before path recovery can mine the frame.
    const result = await action('go_to', { pos, stopDistance, maxTicks }, { nativeWalkOnly: true });
    if (result?.arrived) return true;
    // vftG11: the drop beyond the porch can stop a walk already on the doorstep.
    // Confirm the landing without another step or another click on the door.
    if (Array.isArray(result?.position) && String(result.position.map(Math.floor)) === String(pos)) {
      const { settleOnDryStep } = await import('./expedition-home.mjs');
      return settleOnDryStep(action, pos, setTimeout, true, 8, undefined, { allowNudge: false });
    }
    const reason = result?.reason ?? '';
    // 9ZB1qx: a room with two doors in a row (the bed room's own door, then the porch door)
    // reports the one that blocks the walk. A player opens whichever closed door is in the way.
    const other = /_door at (-?\d+),(-?\d+),(-?\d+) \(feet\)/.exec(reason)?.slice(1).map(Number);
    if (other && String(other) !== String(door) && other[1] === y && Math.hypot(other[0] - x, other[2] - z) <= 4
      && await useShelterDoor(action, other)) {
      openedOther = true;
      continue;
    }
    // SpUjt9: from a path just below floor level the walker reports the sill instead of the door.
    const frame = reason.includes(` at ${x},${y - 1},${z} (feet)`)
      || reason.includes(` at ${x},${y + 2},${z} (above head (blocks jumping))`)
      // BhK4Rr: the post beside the opening catches a diagonal approach and hides the door from Use.
      || [-1, 1].some(side => {
        const [px, pz] = pos[0] === x ? [x + side, z] : [x, z + side];
        return reason.includes(` at ${px},${y},${pz} (`) || reason.includes(` at ${px},${y + 1},${pz} (`);
      });
    blockedByThisDoor = frame || reason.includes(`_door at ${x},${y},${z} (`)
      || reason.includes(`_door at ${x},${y + 1},${z} (`);
    // b6abVp: a doorstep raised one block over the path ("blocked by grass_block at 254,69,11 (feet)") stopped
    // the walk three times and the bot gave the house up. A player jumps up a one-block step toward the door.
    const step = /blocked by minecraft:(?!\w*_door)\w+ at (-?\d+),(-?\d+),(-?\d+) \(feet\)/.exec(reason)?.slice(1).map(Number);
    if (step && Array.isArray(result?.position) && Math.abs(step[1] - result.position[1]) < 1.5
      && Math.hypot(step[0] + 0.5 - result.position[0], step[2] + 0.5 - result.position[2]) <= 2) {
      const yaw = Math.atan2(-(x + 0.5 - result.position[0]), z + 0.5 - result.position[2]) * 180 / Math.PI;
      const jumpStart = result.position;
      const jumped = await action('move', { forward: true, yaw, ticks: 8, jump: true });
      // ywN13T: a 1/16 sill under the door reported as a step; the jump never moved (z 212.3 four times) because
      // the open leaf caught the player a fraction off center. No progress means line up across the opening.
      const after = jumped?.player?.position;
      const progressed = !Array.isArray(after)
        || Math.hypot(x + 0.5 - after[0], z + 0.5 - after[2]) < Math.hypot(x + 0.5 - jumpStart[0], z + 0.5 - jumpStart[2]) - 0.3;
      if (progressed) continue;
      if (await walkCenteredDoorway(action, door, pos)) return true;
      continue;
    }
    const couldBeDoorway = frame || reason.includes('_door at') || reason.startsWith('timed out');
    if (couldBeDoorway && await walkCenteredDoorway(action, door, pos)) return true;
    if (attempt && !blockedByThisDoor) break;
  }
  return false;
}

async function walkCenteredDoorway(action, door, [targetX, , targetZ]) {
  const [doorX, height, doorZ] = door;
  const acrossX = targetX !== doorX;
  const nearFace = acrossX ? (targetX > doorX ? 'west' : 'east') : (targetZ > doorZ ? 'north' : 'south');
  for (let attempt = 0; attempt < 15; attempt++) {
    const player = await action('observe');
    if (!player?.position || player.inWater) return false;
    const { x, y, z } = player.position;
    const fromCenter = Math.hypot(x - doorX - 0.5, z - doorZ - 0.5);
    if (fromCenter > 2.8 || Math.abs(y - height) > 2) return false;
    if (!player.onGround) {
      await setTimeout(150);
      continue;
    }
    if (Math.abs(y - height) > 1.1) return false;
    if (Math.floor(x) === targetX && Math.floor(z) === targetZ) return true;
    // ZWOBCo, 6Na5Kn: line up across the opening. A closed door can stop us short of its block center.
    const lateralOffset = acrossX ? z - doorZ - 0.5 : x - doorX - 0.5;
    if (Math.abs(lateralOffset) < 0.1 && player.crosshair?.face === nearFace && hitDoor(player, door)) return false;
    // An open hinge can catch the player a fraction off center. Steer across
    // and forward in the same pulse, then try either side of the centerline.
    const offset = attempt < 5 ? 0 : attempt < 10 ? 0.1 : -0.1;
    const dx = acrossX ? Math.sign(targetX - doorX) * 0.42 : doorX + 0.5 + offset - x;
    const dz = acrossX ? doorZ + 0.5 + offset - z : Math.sign(targetZ - doorZ) * 0.42;
    const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
    // Backward pulses avoid auto-jumping under the header, including from a dirt path.
    if (height - y > 0.5) await action('move', { forward: true, yaw, ticks: 6, jump: true });
    else await action('move', { back: true, yaw: (yaw + 180) % 360, ticks: 4 });
  }
  return false;
}

import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { dogMealCount, eatExpeditionMeal, feedAdoptedDog, hold, breakVisible, PREPARED_PLAYER_FOOD, regroupExpeditionCompanion, settleOnDryStep, stepOut, visible } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport, hazardClearance } from './expedition-navigation.mjs';
import { dragonBreathThreat, endCampHazard, endermanThatHit, enterEndermanRefuge, moveAwayFromEndCamp, retreatFromDragonThreat, settleInEndWater, sidestepDragonSweep, withinDragonBreath } from './expedition-end-crystals.mjs';
import { catchEndFall } from './expedition-end-cage.mjs';
import { endWaterInReach, keepLandingBucketOnHotbar, refillEndBucket, swimOutOfEndRunoff, swimToEndBank } from './expedition-end-water.mjs';
import { releaseSeatedCompanion } from './expedition-gear.mjs';
import { dragonSweepDodge, partCenter } from './expedition-dragon-flight.mjs';
import { movingBowAim } from './expedition-ballistics.mjs';
import { fireAtTarget } from './expedition-target-reach.mjs';
import { approachEndTrail, climbEndTrailWithCompanion, walkBackToEndCamp } from './expedition-end-route.mjs';

export { dragonSweepDodge };
export { keepLandingBucketOnHotbar, refillEndBucket } from './expedition-end-water.mjs';

const END = 'minecraft:the_end';
const DRAGON = 'minecraft:ender_dragon';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const APPLE = 'minecraft:golden_apple';
const WATER_BUCKET = 'minecraft:water_bucket';
const BOW = 'minecraft:bow';
const ARROW = 'minecraft:arrow';
const ENDERMAN = 'minecraft:enderman';
const BUCKET = 'minecraft:bucket';
const SWORDS = ['netherite', 'diamond', 'iron', 'stone'].map(tier => `minecraft:${tier}_sword`);
const feet = ({ position }) => [position.x, position.y, position.z].map(Math.floor);
const arrowCount = ({ slots }) => slots.filter(stack => stack.id === ARROW).reduce((sum, stack) => sum + stack.count, 0);

export function leadDragonShot(player, previous, current, drawTicksLeft) {
  const head = partCenter(current.dragon, 'head');
  const body = partCenter(current.dragon, 'body');
  const { x, y, z } = player.position;
  const range = ([px, py, pz]) => Math.hypot(px - x, py - y - 1.62, pz - z);
  const exposedHead = head && body && range(head) <= 34 && range(body) - range(head) >= 3;
  for (const part of exposedHead || !body ? ['head', 'body'] : ['body']) {
    const from = partCenter(previous.dragon, part);
    const now = partCenter(current.dragon, part);
    if (!from || !now) continue;
    const shot = movingBowAim(player, { tick: previous.tick, pos: from }, { tick: current.tick, pos: now }, drawTicksLeft);
    if (shot) return { ...shot, part };
  }
  return null;
}

export function isDragonDescendingToPerch(previous, current, fountain) {
  if (!previous || !current || previous.dragon.uuid !== current.dragon.uuid
      || previous.dragon.perched || current.dragon.perched) return false;
  const elapsed = current.tick - previous.tick;
  if (elapsed < 2 || elapsed > 24) return false;
  const from = partCenter(previous.dragon, 'head') ?? partCenter(previous.dragon, 'body');
  const now = partCenter(current.dragon, 'head') ?? partCenter(current.dragon, 'body');
  if (!from || !now) return false;
  const [fx, fy, fz] = fountain;
  const prevDist = Math.hypot(from[0] - fx - 0.5, from[2] - fz - 0.5);
  const currDist = Math.hypot(now[0] - fx - 0.5, now[2] - fz - 0.5);
  const dy = (now[1] - from[1]) / elapsed;
  const dr = (currDist - prevDist) / elapsed;
  return currDist <= 24 && now[1] <= fy + 26 && dy < -0.1 && dr < -0.15;
}

export function dragonReadyFlanks(fountain, start, radius, campShelter) {
  const [fx, , fz] = fountain;
  const bearingX = start.position.x - fx - 0.5;
  const bearingZ = start.position.z - fz - 0.5;
  const bearingLength = Math.hypot(bearingX, bearingZ);
  const outwardX = bearingLength ? bearingX / bearingLength : 1;
  const outwardZ = bearingLength ? bearingZ / bearingLength : 0;
  const firingHeight = Math.floor(start.position.y);
  const at = (x, z) => [Math.floor(fx + 0.5 + radius * x), firingHeight, Math.floor(fz + 0.5 + radius * z)];
  // Check horizontal camp clearance unconditionally so slope height differences
  // never put a staging point inside moveAwayFromEndCamp's radius (#814).
  const clearOfCamp = ([x, , z]) => !campShelter
    || Math.hypot(x + 0.5 - (campShelter[0] + 0.5), z + 0.5 - (campShelter[2] + 0.5)) >= 14;
  const bearing = Math.atan2(outwardZ, outwardX);
  const candidates = [at(outwardX, outwardZ), ...[1, -1, 2, -2, 3, -3, 4].map(offset => {
    const angle = bearing + offset * Math.PI / 4;
    return at(Math.cos(angle), Math.sin(angle));
  })];
  return candidates.filter(clearOfCamp);
}

async function observeDragon(action) {
  const view = await action('get_entities', { type: DRAGON, radius: 128, max: 16 });
  return view?.entities.find(entity => entity.parts?.some(part => part.name === 'head'));
}

export async function shootFlyingDragon(action, player, dragon, previous) {
  const ticks = 32;
  const lead = previous && previous.dragon.uuid === dragon.uuid && !previous.dragon.perched
    ? leadDragonShot(player, previous, { tick: player.gameTime, dragon }, ticks) : null;
  const body = partCenter(dragon, 'body');
  const fallbackPoint = lead?.target ?? body ?? partCenter(dragon, 'head');
  const result = await fireAtTarget(action, { entityId: dragon.id }, BOW, { ticks, fallbackPoint });
  if (!result?.completed) return null;
  return { tick: result.reachability?.gameTime ?? player.gameTime, before: dragon.health,
    part: result.reachability ? 'head' : lead?.part ?? (body ? 'body' : 'head'),
    flightTicks: result.reachability?.flightTicks ?? lead?.flightTicks ?? 30 };
}

export function findEndFountain(positions) {
  const columns = new Map();
  for (const [x, y, z] of positions) {
    const key = String([x, z]);
    if (!columns.has(key)) columns.set(key, { x, z, heights: new Set() });
    columns.get(key).heights.add(y);
  }
  for (const { x, z, heights } of columns.values()) {
    const base = Math.min(...heights);
    if (!heights.has(base + 1) || !heights.has(base + 2)) continue;
    const rim = positions.filter(([rx, ry, rz]) =>
      ry <= base + 1 && Math.abs(rx - x) <= 4 && Math.abs(rz - z) <= 4 && (rx !== x || rz !== z));
    if (rim.length >= 8) return [x, base, z];
  }
  return null;
}

export async function strikePerchedDragon(action, player, dragon, weapon) {
  if (!dragon.perched || player.attackStrength < 0.95) return null;
  const targets = (dragon.parts ?? []).filter(part => part.inReach);
  if (!targets.length) return null;
  targets.sort((first, second) => Number(second.name === 'head') - Number(first.name === 'head'));
  if (player.mainHand?.id !== weapon) await hold(action, weapon);
  for (const target of targets) {
    const [x, y, z] = target.center;
    const dx = x - player.position.x;
    const dy = y - player.position.y - 1.62;
    const dz = z - player.position.z;
    const horizontal = Math.hypot(dx, dz) || 1;
    // The neck can occlude the center of the head while an edge still has a sightline.
    const offsets = target.name === 'head' ? [[0, 0], [0, 0.35], [0.38, 0], [-0.38, 0]] : [[0, 0]];
    for (const [side, rise] of offsets) {
      const offsetX = dx - side * dz / horizontal;
      const offsetZ = dz + side * dx / horizontal;
      await action('look', {
        yaw: Math.atan2(-offsetX, offsetZ) * 180 / Math.PI,
        pitch: -Math.atan2(dy + rise, Math.hypot(offsetX, offsetZ)) * 180 / Math.PI,
      });
      const aimed = await action('observe');
      if (!aimed?.onGround || aimed.attackStrength < 0.95) return null;
      if (aimed.crosshair?.id === target.id) return action('attack_entity', { entityId: target.id });
    }
  }
  return null;
}

export function breathBlocksWalk(player, target, clouds) {
  const from = [player.position.x, player.position.y, player.position.z];
  const to = [target[0] + 0.5, target[1], target[2] + 0.5];
  const direction = to.map((coordinate, index) => coordinate - from[index]);
  const lengthSquared = direction.reduce((sum, value) => sum + value ** 2, 0);
  return clouds.some(cloud => {
    if (Number.isFinite(cloud.radius)) {
      const steps = Math.max(1, Math.ceil(Math.sqrt(lengthSquared) * 2));
      for (let step = 0; step <= steps; step++) {
        const point = from.map((coordinate, index) => coordinate + direction[index] * step / steps);
        if (withinDragonBreath(cloud, point)) return true;
      }
      return false;
    }
    const relative = cloud.pos.map((coordinate, index) => coordinate - from[index]);
    const projection = relative.reduce((sum, value, index) => sum + value * direction[index], 0);
    const along = lengthSquared ? Math.max(0, Math.min(1, projection / lengthSquared)) : 0;
    const nearest = relative.map((coordinate, index) => coordinate - direction[index] * along);
    return Math.hypot(...nearest) < 8;
  });
}

export function perchApproach(player, head, fountain, clouds, campShelter) {
  const [hx, hy, hz] = head.center;
  const [fx, , fz] = fountain;
  const dx = hx - fx - 0.5;
  const dz = hz - fz - 0.5;
  const length = Math.hypot(dx, dz) || 1;
  const stance = [Math.floor(hx + 1.3 * dx / length), Math.floor(hy - 1.4), Math.floor(hz + 1.3 * dz / length)];
  if (!breathBlocksWalk(player, stance, clouds)) return { target: stance, waiting: false };

  // dgrMYJ: when the mouth is covered, walk around the cloud to the body.
  // Only detour through surveyed ground when the cloud boundaries are known.
  if (clouds.every(cloud => Number.isFinite(cloud.radius))) {
    const rim = dragonReadyFlanks(fountain, player, 3, campShelter).find(([x, y, z]) =>
      !clouds.some(cloud => withinDragonBreath(cloud, [x + 0.5, y, z + 0.5])));
    if (rim) return { target: rim, waiting: false };
  }

  // Move to a clear flank while the breath covers striking distance.
  const here = feet(player);
  const ring = Array.from({ length: 16 }, (_, index) => {
    const angle = index * Math.PI / 8;
    return [Math.floor(fx + Math.cos(angle) * 11), here[1], Math.floor(fz + Math.sin(angle) * 11)];
  });
  const distance = ([x, , z]) => Math.hypot(x - stance[0], z - stance[2]);
  const [best] = [here, ...ring.filter(target => !breathBlocksWalk(player, target, clouds))]
    .sort((a, b) => distance(a) - distance(b));
  return { target: best === here ? null : best, waiting: true };
}

export function planEndWaterWell(area, start, fountain) {
  if (!area?.cells || area.stats?.unloadedChunks) return null;
  const blocks = new Map(area.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const air = pos => {
    const b = blocks.get(String(pos));
    return !b || /^minecraft:(?:air|cave_air|void_air)$/.test(b);
  };
  const endStone = pos => blocks.get(String(pos)) === 'minecraft:end_stone';
  const y = start[1] - 1;
  const candidates = [];
  for (let bx = start[0] - 3; bx <= start[0] + 2; bx++) {
    for (let bz = start[2] - 3; bz <= start[2] + 2; bz++) {
      const basin = [[bx, y, bz], [bx + 1, y, bz], [bx, y, bz + 1], [bx + 1, y, bz + 1]];
      if (basin.some(([x, , z]) => Math.hypot(x - fountain[0], z - fountain[2]) < 20)) continue;
      if (!basin.every(pos => endStone(pos) && endStone([pos[0], y - 1, pos[2]])
          && air([pos[0], y + 1, pos[2]]) && air([pos[0], y + 2, pos[2]]))) continue;
      let walled = true;
      for (let rx = bx - 1; rx <= bx + 2 && walled; rx++) {
        for (let rz = bz - 1; rz <= bz + 2 && walled; rz++) {
          if (rx >= bx && rx <= bx + 1 && rz >= bz && rz <= bz + 1) continue;
          if (!hasDrySupport(blocks.get(String([rx, y, rz])))) walled = false;
        }
      }
      if (!walled) continue;
      const stances = [
        [bx - 1, y + 1, bz], [bx - 1, y + 1, bz + 1],
        [bx + 2, y + 1, bz], [bx + 2, y + 1, bz + 1],
        [bx, y + 1, bz - 1], [bx + 1, y + 1, bz - 1],
        [bx, y + 1, bz + 2], [bx + 1, y + 1, bz + 2],
      ].filter(pos => air(pos) && air([pos[0], pos[1] + 1, pos[2]]) && hasDrySupport(blocks.get(String([pos[0], y, pos[2]]))));
      if (!stances.length) continue;
      stances.sort((a, b) => Math.hypot(a[0] - start[0], a[2] - start[2]) - Math.hypot(b[0] - start[0], b[2] - start[2]));
      candidates.push({ stance: stances[0], basin, diagonals: [basin[0], basin[3]] });
    }
  }
  candidates.sort((a, b) => Math.hypot(a.stance[0] - start[0], a.stance[2] - start[2])
    - Math.hypot(b.stance[0] - start[0], b.stance[2] - start[2]));
  return candidates[0] ?? null;
}

export async function prepareEndWaterWell(action, player, fountain, stock, report) {
  const fullCount = stock.slots.filter(stack => stack.id === WATER_BUCKET).length;
  const pickaxe = stock.slots.find(stack => stack.id.endsWith('_pickaxe'));
  if (fullCount < 2 || !pickaxe) return [];
  const here = feet(player);
  if (Math.hypot(here[0] - fountain[0], here[2] - fountain[2]) < 20) return [];
  const area = await action('get_blocks', { center: here, size: [11, 6, 11], format: 'json' });
  const plan = planEndWaterWell(area, here, fountain);
  if (!plan) return [];
  if (String(here) !== String(plan.stance)) {
    const moved = await action('go_to', { pos: plan.stance, stopDistance: 0.3, maxTicks: 35 });
    if (!moved?.arrived || !await settleOnDryStep(action, plan.stance)) return [];
  }
  await hold(action, pickaxe.id);
  for (const cell of plan.basin) {
    const broken = await breakVisible(action, cell);
    if (!broken?.broken) return [];
  }
  for (const [cx, cy, cz] of plan.diagonals) {
    await hold(action, WATER_BUCKET);
    await action('look', { at: [cx + 0.5, cy - 0.45, cz + 0.5] });
    await action('use_item');
  }
  const sourcesInBasin = async () => {
    const scan = await action('scan_blocks', { blocks: ['water'], center: plan.basin[0], radius: 3,
      max: 64, waterSourcesOnly: true });
    if (!scan?.waterSourcesOnly) return [];
    const positions = new Set(scan.matches.find(group => group.name === 'minecraft:water')?.positions.map(String));
    return plan.basin.filter(pos => positions.has(String(pos)));
  };
  // The diagonal sources create the other two cells on a scheduled fluid tick.
  let sources = await sourcesInBasin();
  for (let retry = 0; retry < 4 && sources.length < 4; retry++) {
    await setTimeout(150);
    sources = await sourcesInBasin();
  }
  for (const pos of sources.slice(0, 2)) {
    const current = await action('get_inventory');
    if (!current.slots.some(stack => stack.id === BUCKET)) break;
    await refillEndBucket(action, current, pos, { fillAdditional: true });
    await setTimeout(300);
  }
  const after = await action('get_inventory');
  await keepLandingBucketOnHotbar(action, after);
  if (after.slots.filter(stack => stack.id === WATER_BUCKET).length < fullCount
      || (await sourcesInBasin()).length !== 4) return [];
  await report('water_well_prepared', { basin: plan.basin });
  return plan.basin;
}

export function chooseEndWater(scan, player, fountain, triedWater,
  { allowReachableInner = false, allowClearInnerApproach = false, clouds = [] } = {}) {
  const positions = scan?.matches?.find(group => group.name === 'minecraft:water')?.positions ?? [];
  const { x, y, z } = player.position;
  const reachable = ([wx, wy, wz]) => Math.hypot(wx + 0.5 - x, wz + 0.5 - z) + 3 * Math.abs(wy - y);
  // Older clients report every flowing block. Prefer the high point of each nearby pool.
  const sources = scan?.waterSourcesOnly ? positions : positions.filter(([wx, wy, wz]) => !positions.some(([px, py, pz]) =>
    py > wy && Math.hypot(px - wx, pz - wz) <= 8));
  const candidates = sources.filter(pos => !triedWater.has(String(pos)))
    .sort((a, b) => reachable(a) - reachable(b));
  const outside = candidates.find(([wx, , wz]) => Math.hypot(wx - fountain[0], wz - fountain[2]) >= 10);
  if (allowReachableInner && (!outside || !endWaterInReach(outside, player))) {
    const nearby = candidates.find(pos => endWaterInReach(pos, player) && !breathBlocksWalk(player, pos, clouds));
    if (nearby) return nearby;
  }
  if (outside || !allowClearInnerApproach) return outside;
  return candidates.find(pos => Math.hypot(pos[0] - fountain[0], pos[2] - fountain[2]) >= 8
    && !breathBlocksWalk(player, pos, clouds));
}

// A low wall can separate an apparently nearby dog from the player. Ask for
// a clear place to stand beside the dog, never its occupied block. The actual
// crosshair still has to confirm the dog before the player can feed it.
function feedingPositions(cells, [x, y, z]) {
  const ground = Math.floor(y);
  const solid = new Set(cells.filter(cell => cell.y === ground || cell.y === ground + 1)
    .map(cell => [cell.x, cell.y, cell.z].join()));
  const positions = [];
  for (let i = Math.floor(x) - 2; i <= Math.floor(x) + 2; i++) {
    for (let k = Math.floor(z) - 2; k <= Math.floor(z) + 2; k++) {
      const dx = i + 0.5 - x;
      const dz = k + 0.5 - z;
      if (Math.hypot(dx, dz) > 2.35) continue;
      const clear = [0.25, 0.5, 0.75].every(fraction => !solid.has([
        Math.floor(x + dx * fraction), Math.floor(y + 0.25 + 1.37 * fraction), Math.floor(z + dz * fraction),
      ].join()));
      if (clear) positions.push([i, ground, k]);
    }
  }
  return positions;
}

// rJWdwl: even a seated Mushroom can take a dragon hit through the roof.
// Cross only one surveyed stretch at a time so each step rechecks the fight.
export function createEndCampCare(action, uuid, shelter, report) {
  let nextCheck = 0;
  let steps = 0;
  return async (player, dragon, clouds) => {
    if (!uuid || !shelter || !dragon || dragon.perched || !dragon.pos || !(dragon.distance >= 24)
        || !player.onGround || player.inWater || player.onFire || player.health < 14 || player.screen
        || player.gameTime < nextCheck || player.threats?.some(threat => threat.distance < 7)) return false;
    const { x, y, z } = player.position;
    const base = shelter.map(value => value + 0.5);
    if (Math.hypot(x - base[0], y - base[1], z - base[2]) > 22
        || Math.hypot(...dragon.pos.map((value, i) => value - base[i])) < 25
        || clouds.some(cloud => withinDragonBreath(cloud, base))) return false;
    nextCheck = player.gameTime + 60;
    const findDog = async () => (await action('get_entities', { type: DOG, radius: 24 }))?.entities
      ?.find(entity => entity.uuid === uuid && entity.health > 0);
    const dog = await findDog();
    if (!dog?.pos || dog.health > 4 || !Number.isFinite(dog.distance)
        || Math.hypot(...dog.pos.map((value, i) => value - base[i])) > 4
        || clouds.some(cloud => withinDragonBreath(cloud, dog.pos))) return false;
    const stock = await action('get_inventory');
    if (!stock?.slots || dogMealCount(stock) < 2) return false;
    // DfpJqy reached the dog at 3.18 blocks and aimed just beyond interaction range.
    // Cross short turns as long as each new survey gives us a closer approach.
    if (dog.distance > 2.55) {
      if (steps === 10) {
        steps = 0;
        nextCheck = player.gameTime + 200;
        return false;
      }
      steps++;
      const obstacles = [...clouds, { pos: dog.pos, radius: 0.5 }];
      const center = [x, y, z].map(Math.floor);
      const view = await action('get_blocks', { center, size: [23, 15, 23], format: 'json' });
      if (!view?.cells || view.stats?.unloadedChunks) return false;
      const toward = targets => dryWaypoint(view.cells, center, [], dog.pos.map(Math.floor), 'surface', new Set(), obstacles,
        targets, { hazardsUseBlockCenters: true, stayOutsideHazards: true, searchSteps: 8 });
      // A short detour is safe only when the survey shows the whole path to feeding range.
      const route = dog.distance <= 8 && toward(feedingPositions(view.cells, dog.pos));
      const pos = route || toward();
      if (!pos || (!route && Math.hypot(pos[0] + 0.5 - dog.pos[0], pos[1] - dog.pos[1], pos[2] + 0.5 - dog.pos[2])
          >= Math.hypot(x - dog.pos[0], y - dog.pos[1], z - dog.pos[2]) - 0.2)) return false;
      const walk = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 35 });
      if (walk?.arrived || (walk?.position && Math.hypot(...walk.position.map((value, i) => value - dog.pos[i]))
          < dog.distance - 0.5)) nextCheck = player.gameTime;
      return true;
    }
    steps = 0;
    nextCheck = player.gameTime + 200;
    const fed = await feedAdoptedDog(action, uuid, shelter, 1, { inPlace: true });
    const after = fed && await findDog();
    if (after?.health > dog.health) await report('companion_meal', { before: dog.health, after: after.health });
    // Refresh pose and inventory after taking control, including a missed interaction.
    return true;
  };
}

export async function fightEndDragon(action, report, progress = {},
    { useCarriedPickaxe = false, nativeWaterLanding = false, shootWhileFlying = false, stopAfterRefuge = false,
      campShelter } = {}) {
  const start = await action('observe');
  assert.equal(start?.dimension, END);
  const stock = await action('get_inventory');
  const options = useCarriedPickaxe ? [...SWORDS, 'minecraft:diamond_pickaxe'] : SWORDS;
  const weapon = options.find(id => stock.slots.some(stack => stack.id === id));
  assert.ok(weapon, 'The dragon fight requires a carried weapon');
  if (nativeWaterLanding) await keepLandingBucketOnHotbar(action, stock);
  const view = await action('scan_blocks', { blocks: ['bedrock'], center: progress.fountain, radius: 32, max: 128 });
  const fountain = findEndFountain(view?.matches?.find(group => group.name === 'minecraft:bedrock')?.positions ?? []);
  assert.ok(fountain, 'The native exit fountain was not found');
  await report('fountain', { position: fountain });

  const [fx, , fz] = fountain;
  const bearingX = start.position.x - fx - 0.5;
  const bearingZ = start.position.z - fz - 0.5;
  const bearingLength = Math.hypot(bearingX, bearingZ);
  const outwardX = bearingLength ? bearingX / bearingLength : 1;
  const outwardZ = bearingLength ? bearingZ / bearingLength : 0;
  const archerRadius = shootWhileFlying ? 13 : 8;
  const fountainApproach = { pos: [fx + 0.5, fountain[1], fz + 0.5], radius: archerRadius, halfHeight: Infinity };
  const readyFlanks = dragonReadyFlanks(fountain, start, archerRadius, campShelter);
  let flankIndex = 0;
  let ready = readyFlanks[0];
  let readyStalls = 0;
  let idleLoops = 0;
  const recentTiles = [];
  const footing = { hazardsUseBlockCenters: true, stayOutsideHazards: true };
  const fallbackFlanks = dragonReadyFlanks(fountain, start, 24, campShelter);
  const startClearOfCamp = !campShelter
    || Math.hypot(start.position.x - (campShelter[0] + 0.5), start.position.z - (campShelter[2] + 0.5)) >= 14;
  const fallback = bearingLength >= 20 && startClearOfCamp ? feet(start) : (fallbackFlanks[0] ?? [
    Math.floor(fx + 0.5 + 24 * outwardX), Math.floor(start.position.y), Math.floor(fz + 0.5 + 24 * outwardZ),
  ]);
  const needsLandingBucket = nativeWaterLanding && stock.slots.some(stack => [BUCKET, WATER_BUCKET].includes(stack.id));
  const visited = [];
  const rejected = new Set();
  let lastPerch;
  let seenDragon = progress.dragon;
  let hits = progress.hits ?? 0;
  let nextMeal = 0;
  let groundY = start.onGround ? start.position.y : fountain[1] + 1;
  let launchY;
  let shots = shootWhileFlying && stock.slots.some(stack => stack.id === BOW) ? arrowCount(stock) : 0;
  let nextShot = 0;
  let pendingShot;
  let lastDragonFrame;
  let lastHealth = start.health;
  let endermanAttacker;
  let refugeUntil = 0;
  let usedRefuge = false;
  let nextWaterSearch = 0;
  let waterTarget;
  let waterSteps = 0;
  const triedWater = new Set();
  const knownWater = new Map();
  for (const pos of await prepareEndWaterWell(action, start, fountain, stock, report)) {
    knownWater.set(String(pos), pos);
  }
  const careForCompanion = createEndCampCare(action, action.idleCompanion?.(), campShelter, report);
  const recentBreath = new Map();
  const retreatTrail = [];
  let rearming = false;
  let rearmPauseUntil = 0;
  let waterSearchMisses = 0;
  let recovering = false;
  for (let attempt = 0; attempt < 1_200; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && player.dimension === END && !player.dead && player.health > 0,
      'The player died during the native dragon fight');
    const attacker = endermanThatHit(player, lastHealth);
    lastHealth = player.health;
    if (attacker !== undefined) {
      endermanAttacker = attacker;
      refugeUntil = player.gameTime + 180;
    }
    if (!player.onGround && !player.inWater) {
      if (Math.abs(player.position.y - groundY) >= 4) {
        if (nativeWaterLanding) {
          launchY = Math.max(launchY ?? player.position.y, player.position.y);
        } else {
          const landed = await catchEndFall(action, player);
          await report('fall_recovery', { launchY: player.position.y, groundY, landed });
          if (landed) continue;
        }
      }
      await setTimeout(200);
      continue;
    }
    if (launchY !== undefined) {
      if (!player.inWater) {
        await setTimeout(100);
        const confirmed = await action('observe');
        assert.ok(confirmed?.inWorld && !confirmed.dead && confirmed.health > 0,
          'The player died on landing');
      }
      await report('fall_recovery', { launchY, groundY, landed: true, inWater: player.inWater });
      launchY = undefined;
      if (player.inWater) {
        const landingStock = await action('get_inventory');
        if (landingStock.slots.some(stack => stack.id === BUCKET)) {
          await refillEndBucket(action, landingStock, undefined, { fillAdditional: true });
        } else {
          await keepLandingBucketOnHotbar(action, landingStock);
        }
      }
    }
    groundY = player.position.y;
    // Vanilla's nearby scan can return the head, wings and tails under the
    // same type as their parent. Include all eight parts plus the dragon.
    const dragon = await observeDragon(action);
    const dragonFrame = dragon && { tick: player.gameTime, dragon };
    const previousDragonFrame = lastDragonFrame;
    const dodge = shootWhileFlying ? dragonSweepDodge(player, previousDragonFrame, dragonFrame, fountain) : null;
    lastDragonFrame = dragonFrame;
    if (!dragon && seenDragon) {
      const exit = await action('scan_blocks', { blocks: ['end_portal'], center: fountain, radius: 5, max: 20 });
      const portals = exit?.matches?.find(group => group.name === 'minecraft:end_portal')?.positions ?? [];
      if (portals.length && hits) {
        if (usedRefuge && player.inWater) {
          usedRefuge = false;
          await refillEndBucket(action, await action('get_inventory'), undefined, { fillAdditional: true });
        }
        const victory = { dragon: seenDragon, fountain, portals, hits };
        await report('victory', victory);
        return victory;
      }
    }
    if (dragon) {
      seenDragon = dragon.uuid;
      if (pendingShot && player.gameTime > pendingShot.tick + pendingShot.flightTicks + 30) pendingShot = null;
      if (pendingShot && dragon.health < pendingShot.before) {
        hits++;
        await report('strike', { dragon: dragon.uuid, before: pendingShot.before, after: dragon.health,
          hits, method: 'bow', aimedPart: pendingShot.part });
        pendingShot = null;
      }
      if (lastPerch !== dragon.perched) {
        lastPerch = dragon.perched;
        await report('phase', { dragon: dragon.uuid, perched: dragon.perched, health: dragon.health });
      }
    }

    const clouds = (await action('get_entities', { type: 'minecraft:area_effect_cloud', radius: 24, max: 12 }))?.entities ?? [];
    // A perched dragon can breathe again into the same spot just after its
    // last cloud disappears. Give that route five seconds to clear.
    for (const cloud of clouds) recentBreath.set(cloud.id ?? String(cloud.pos), { ...cloud, lastSeen: player.gameTime });
    for (const [id, cloud] of recentBreath) {
      if (player.gameTime - cloud.lastSeen >= 100) recentBreath.delete(id);
    }
    const approachClouds = [...recentBreath.values()];
    const camp = campShelter ? [endCampHazard(campShelter, player.position.y)] : undefined;
    const routeHazards = camp ? [...approachClouds, ...camp] : approachClouds;
    if (player.inWater && await swimOutOfEndRunoff(action, player, routeHazards)) continue;
    const danger = await dragonBreathThreat(action, clouds, player.position);
    if (danger) {
      await retreatFromDragonThreat(action, player, danger, {
        camp: camp?.[0], attacker: player.gameTime < refugeUntil ? endermanAttacker : undefined,
      });
      continue;
    }
    // 7Upjpx: a current can carry a waiting player back into the last breath before the next one.
    const { x, y, z } = player.position;
    if (player.inWater && approachClouds.some(cloud => withinDragonBreath(cloud, [x, y, z]))
        && await retreatFromDragonThreat(action, player, approachClouds)) continue;
    // Step clear before committing to a meal or waiting in the water.
    if (dodge) {
      const moved = await sidestepDragonSweep(action, player, routeHazards, dodge.target);
      if (moved) {
        await report('sweep_dodge', dodge);
      } else {
        await setTimeout(200);
      }
      continue;
    }
    const sheltered = player.gameTime < refugeUntil && await enterEndermanRefuge(action, player,
      { camp: camp?.[0], clouds: approachClouds, returning: usedRefuge });
    if (sheltered) {
      if (!player.inWater || !usedRefuge) {
        await report('enderman_refuge', { attacker: endermanAttacker, health: player.health });
        if (stopAfterRefuge) return null;
      }
      usedRefuge = true;
    }
    if ((player.health < 16 || player.food < 18) && player.gameTime >= nextMeal) {
      const inventory = await action('get_inventory');
      const choices = player.health < 14 ? [APPLE, ...PREPARED_PLAYER_FOOD] : PREPARED_PLAYER_FOOD;
      const meal = choices.find(id => (id === APPLE || player.food < 20) && inventory.slots.some(stack => stack.id === id));
      if (meal) {
        if (meal === APPLE) {
          await action('look', { pitch: 65 });
          await hold(action, meal);
          await action('use_item', { ticks: 36 });
        } else {
          await eatExpeditionMeal(action, player, meal, 65);
        }
        nextMeal = player.gameTime + 60;
        continue;
      }
    }
    if (player.gameTime < refugeUntil) {
      const pursuer = player.threats?.find(threat => threat.id === endermanAttacker);
      if (pursuer?.distance < 3 && player.attackStrength >= 0.95) {
        if (player.mainHand?.id !== weapon) await hold(action, weapon);
        if (await visible(action, pursuer.id)) await action('attack_entity', { entityId: pursuer.id });
        await setTimeout(250);
        continue;
      }
      if (sheltered) {
        if (!await settleInEndWater(action, player, routeHazards)) await setTimeout(300);
        continue;
      }
    }
    if (!sheltered && player.gameTime >= refugeUntil && await careForCompanion(player, dragon, approachClouds)) continue;
    // Walk around the fountain on the way out of camp when we can fight from range.
    // Active breath and water refuge recoveries keep their usual exits.
    const campExitHazards = shots > 0 && !player.inWater ? [...approachClouds, fountainApproach] : approachClouds;
    if (!sheltered && await moveAwayFromEndCamp(action, player, campShelter, campExitHazards)) continue;
    if (usedRefuge && player.gameTime >= refugeUntil) {
      usedRefuge = false;
      const activeThreat = player.threats?.some(threat => threat.distance < 6 && threat.type !== ENDERMAN);
      if (player.inWater && !activeThreat
          && await refillEndBucket(action, await action('get_inventory'), undefined, { fillAdditional: true })) continue;
    }
    if (player.health < 8) recovering = true;
    if (recovering && player.health >= 14) {
      recovering = false;
      await report('health_recovered', { health: player.health });
    }
    // taizQ9: if the refuge fails, leave exposed footing while an Enderman closes during recovery.
    const closing = recovering && !stopAfterRefuge && !sheltered && !player.inWater
      && player.threats?.filter(threat => threat.type === ENDERMAN && threat.id != null
        && threat.distance <= 8 && threat.lineOfSight === true);
    if (closing?.length) {
      const nearby = await action('get_entities', { type: ENDERMAN, radius: 12, max: 16 });
      const hostiles = nearby?.entities?.filter(entity => entity.type === ENDERMAN && entity.hostile && entity.pos) ?? [];
      if (hostiles.some(entity => entity.distance <= 8 && closing.some(threat => threat.id === entity.id))) {
        const endermen = hostiles.map(entity => entity.pos);
        retreatTrail.push(feet(player));
        if (await stepOut(action, player, retreatTrail.slice(-24), undefined, 'surface', rejected, undefined,
          [...routeHazards, ...endermen], 18, { ...footing, escapeHazards: true })) continue;
      }
    }
    if (stopAfterRefuge || recovering) {
      await setTimeout(200);
      continue;
    }
    if (player.inWater && player.gameTime >= refugeUntil && await swimToEndBank(action, player, {
      allows: target => !breathBlocksWalk(player, target, routeHazards),
    })) continue;
    // The bridge lists neutral Endermen alongside active threats. The water
    // route looks down, so only an Enderman that attacked interrupts it.
    if (needsLandingBucket && player.gameTime >= rearmPauseUntil) {
      const inventory = await action('get_inventory');
      if (inventory.slots.some(stack => stack.id === WATER_BUCKET)) {
        if (rearming || player.gameTime >= nextWaterSearch) {
          await keepLandingBucketOnHotbar(action, inventory);
          nextWaterSearch = player.gameTime + 180;
        }
        rearming = false;
        waterSearchMisses = 0;
        waterTarget = undefined;
      } else {
        if (!rearming) {
          rearming = true;
          nextWaterSearch = 0;
          waterSearchMisses = 0;
          triedWater.clear();
          retreatTrail.length = 0;
          await report('rearming', { position: feet(player) });
        }
        const waterThreat = player.threats?.some(threat => threat.distance < 6
          && (threat.type !== ENDERMAN || threat.id === endermanAttacker && player.gameTime < refugeUntil));
        const clearInnerApproach = dragon && !dragon.perched && dragon.distance >= 18 && player.health >= 16;
        if (!waterThreat && !waterTarget && player.gameTime >= nextWaterSearch && player.health >= 8) {
          const water = await action('scan_blocks', { blocks: ['water'], radius: 28, max: 256, waterSourcesOnly: true });
          const visible = water?.matches?.find(group => group.name === 'minecraft:water')?.positions ?? [];
          if (water?.waterSourcesOnly) for (const pos of visible) knownWater.set(String(pos), pos);
          const options = { allowReachableInner: !dragon?.perched, allowClearInnerApproach: clearInnerApproach,
            clouds: approachClouds };
          waterTarget = chooseEndWater(water, player, fountain, triedWater, options);
          waterTarget ??= chooseEndWater({ waterSourcesOnly: true, matches: [
            { name: 'minecraft:water', positions: [...knownWater.values()] },
          ] }, player, fountain, triedWater, options);
          waterSteps = 0;
          nextWaterSearch = player.gameTime + 80;
          if (!waterTarget) waterSearchMisses++;
        }
        if (!waterThreat && waterTarget && !breathBlocksWalk(player, waterTarget, approachClouds)
            && (clearInnerApproach || endWaterInReach(waterTarget, player)
              || Math.hypot(waterTarget[0] - fx, waterTarget[2] - fz) >= 10)) {
          const water = waterTarget;
          if (endWaterInReach(water, player)) {
            if (await refillEndBucket(action, inventory, water)) {
              await report('bucket_refilled', { position: water });
            }
            knownWater.delete(String(water));
            triedWater.add(String(water));
            waterTarget = undefined;
            continue;
          }
          if (waterSteps++ < 8 && await stepOut(action, player, [], water, 'surface', rejected, undefined, camp, 36, footing)) continue;
          triedWater.add(String(water));
        }
        waterTarget = undefined;
        // If no reachable water remains, resume fighting instead of idling at fallback (#823).
        if (waterSearchMisses >= 2) {
          rearming = false;
          rearmPauseUntil = player.gameTime + 300;
        } else {
          if (player.onGround && Math.hypot(player.position.x - fallback[0] - 0.5, player.position.z - fallback[2] - 0.5) > 2
              && !breathBlocksWalk(player, fallback, clouds)) {
            retreatTrail.push(feet(player));
            if (await stepOut(action, player, retreatTrail.slice(-24), fallback, 'surface', rejected, undefined, camp, 32, footing)) continue;
          }
          await setTimeout(300);
          continue;
        }
      }
    }
    const endermanNearby = player.threats?.some(threat => threat.type === ENDERMAN && threat.distance < 4);
    const head = dragon?.perched && dragon.parts.find(part => part.name === 'head');
    // Match the 16 HP meal threshold so 16-18 HP never stalls outside melee (#454).
    const minimum = 16;
    // dgsx39: while refill attempts are paused, stay at bow range if we still have shots.
    const canClose = !shots || player.gameTime >= rearmPauseUntil;
    const readyForPerch = player.onGround && !player.inWater && player.health >= minimum
      && player.food >= minimum && !endermanNearby;
    if (dragon?.perched && canClose && (!shootWhileFlying || !shots || dragon.health <= 65 || readyForPerch)) {
      idleLoops = 0;
      const hit = await strikePerchedDragon(action, player, dragon, weapon);
      if (hit) {
        pendingShot = null;
        await setTimeout(350);
        const after = await observeDragon(action);
        if (after?.uuid === dragon.uuid && after.health < dragon.health) {
          hits++;
          await report('strike', { dragon: dragon.uuid, before: dragon.health, after: after.health,
            attackStrength: hit.attackStrength, hits });
        }
        continue;
      }
      if (head.inReach) {
        await setTimeout(130);
        continue;
      }
      const approach = perchApproach(player, head, fountain, approachClouds, campShelter);
      if (!approach.target) {
        if (player.pitch < 30) await action('look', { pitch: 50 });
        await setTimeout(350);
        continue;
      }
      if (!approach.waiting && player.mainHand?.id !== weapon) await hold(action, weapon);
      visited.push(feet(player));
      const moved = await stepOut(action, player, visited.slice(-24), approach.target,
        approach.waiting ? 'surface' : 'elevation', rejected, undefined,
        routeHazards.length ? routeHazards : undefined, 26, footing);
      if (moved && approach.waiting) await report('perch_flank', { target: approach.target });
      continue;
    }
    // Stage toward a camp-clear inner flank with sword ready when the dragon descends to perch (#454).
    if (dragon && !dragon.perched && canClose && readyForPerch
        && isDragonDescendingToPerch(previousDragonFrame, dragonFrame, fountain)) {
      const innerFlanks = dragonReadyFlanks(fountain, player, 8, campShelter)
        .filter(spot => !breathBlocksWalk(player, spot, approachClouds));
      const stageTarget = innerFlanks[0];
      if (stageTarget && Math.hypot(player.position.x - stageTarget[0] - 0.5, player.position.z - stageTarget[2] - 0.5) > 2) {
        if (player.mainHand?.id !== weapon) await hold(action, weapon);
        visited.push(feet(player));
        const moved = await stepOut(action, player, visited.slice(-24), stageTarget, 'surface', rejected, undefined, camp, 28, footing);
        if (moved) {
          idleLoops = 0;
          await report('perch_stage', { target: stageTarget });
          continue;
        }
      }
    }
    // After a melee opening, get clear of the fountain before committing to a full bow draw.
    const fountainRange = Math.hypot(player.position.x - fx - 0.5, player.position.z - fz - 0.5);
    if (dragon && !dragon.perched && shots && fountainRange >= Math.min(archerRadius - 3, 7)
        && player.health >= 14 && player.gameTime >= nextShot
        && dragon.distance >= 12 && dragon.distance <= 68
        && !endermanNearby) {
      const shot = await shootFlyingDragon(action, player, dragon, previousDragonFrame);
      const ammunition = await action('get_inventory');
      if (ammunition?.slots) shots = arrowCount(ammunition);
      nextShot = player.gameTime + 55;
      if (shot) {
        idleLoops = 0;
        readyStalls = 0;
        pendingShot = shot;
        await report('bow_release', { ...shot, dragon: dragon.uuid, shotsRemaining: shots });
      }
      continue;
    }
    if (ready && Math.hypot(player.position.x - ready[0] - 0.5, player.position.z - ready[2] - 0.5) > 2
        && !breathBlocksWalk(player, ready, approachClouds)) {
      const tile = feet(player);
      const tileKey = tile.join(',');
      const oscillating = recentTiles.slice(-3).includes(tileKey);
      recentTiles.push(tileKey);
      if (recentTiles.length > 6) recentTiles.shift();
      visited.push(tile);
      const moved = await stepOut(action, player, visited.slice(-24), ready, 'surface', rejected, undefined, camp, 44, footing);
      if (!moved || oscillating) {
        readyStalls++;
        if (readyStalls >= 2 && readyFlanks.length > 1) {
          flankIndex = (flankIndex + 1) % readyFlanks.length;
          ready = readyFlanks[flankIndex];
          readyStalls = 0;
          rejected.clear();
          await report('flank_rotated', { target: ready, reason: oscillating ? 'cycle' : 'blocked' });
        }
      } else {
        readyStalls = 0;
        idleLoops = 0;
      }
      continue;
    }
    idleLoops++;
    if (idleLoops >= 3 && readyFlanks.length > 1 && dragon && !dragon.perched) {
      flankIndex = (flankIndex + 1) % readyFlanks.length;
      ready = readyFlanks[flankIndex];
      idleLoops = 0;
      rejected.clear();
      await report('flank_rotated', { target: ready, reason: 'idle' });
      continue;
    }
    if (player.pitch < 30) await action('look', { pitch: 50 });
    await setTimeout(450);
  }
  throw new Error('The dragon fight did not reach a native open exit');
}

export async function recallEndCompanion(action, uuid, shelter, report, trail) {
  if (trail) {
    await approachEndTrail(action, trail.at(-1));
    await walkBackToEndCamp(action, trail);
  }
  const dog = await regroupExpeditionCompanion(action, uuid, shelter);
  await report('camp_returned', { position: dog.pos, health: dog.health });
  const findOriginal = async () => (await action('get_entities', { type: DOG, radius: 24 }))?.entities
    .find(entity => entity.uuid === uuid && entity.health > 0);
  const current = await findOriginal();
  assert.ok(current, 'Mushroom must be present before leaving End camp');
  if (current.sitting !== false) {
    assert.ok(await releaseSeatedCompanion(action, uuid, findOriginal), 'Mushroom did not leave his stay order');
  }
  await report('recalled', { previousPosition: dog.pos });
  if (trail) {
    await climbEndTrailWithCompanion(action, trail, async tile => {
      for (let check = 0; check < 20; check++) {
        const dogs = await action('get_entities', { type: DOG, radius: 12 });
        if (dogs?.entities.some(entity => entity.uuid === uuid && entity.health > 0
            && entity.distance <= 5 && entity.pos[1] >= tile[1] - 1.2)) return;
        await setTimeout(250);
      }
      throw await companionPrerequisiteError(uuid, `The original Mushroom has not followed up the End staircase near ${tile}`,
        ['M1-exists', 'M3-follow', 'M5-stuck']);
    });
  }
}

export async function recallAndExitEnd(action, uuid, shelter, portals, report, trail) {
  await recallEndCompanion(action, uuid, shelter, report, trail);
  const visited = [];
  const rejected = new Set();
  let lastJump;
  for (let attempt = 0; attempt < 100; attempt++) {
    const player = await action('observe');
    if (player?.dimension === 'minecraft:overworld') {
      const companion = (await action('get_entities', { type: DOG, radius: 32 }))?.entities
        .find(entity => entity.uuid === uuid && entity.health > 0);
      if (companion) return;
    }
    if (!player?.inWorld || player.dimension !== END || player.screen || !player.onGround) {
      await setTimeout(180);
      continue;
    }
    const follower = (await action('get_entities', { type: DOG, radius: 32 }))?.entities
      .find(entity => entity.uuid === uuid && entity.health > 0);
    if (!follower || follower.distance > 8) {
      await setTimeout(350);
      continue;
    }
    const ordered = portals.map(pos => ({ pos, dx: pos[0] + 0.5 - player.position.x,
      dz: pos[2] + 0.5 - player.position.z }))
      .sort((first, second) => Math.hypot(first.dx, first.dz) - Math.hypot(second.dx, second.dz));
    const { pos, dx, dz } = ordered.find(({ pos }) => pos !== lastJump) ?? ordered[0];
    const distance = Math.hypot(dx, dz);
    // The lip stands one block above the portal. Walk up the bank before trying to clear it.
    const abovePortal = player.position.y - pos[1];
    if (distance <= 3.2 && abovePortal >= 0 && abovePortal <= 2) {
      lastJump = pos;
      const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
      await action('move', { yaw, forward: true, jump: true, ticks: 12 });
      await setTimeout(350);
      continue;
    }
    visited.push(feet(player));
    await stepOut(action, player, visited.slice(-24), pos, distance < 8 ? 'elevation' : 'surface',
      rejected, undefined, undefined, 36);
  }
  throw await companionPrerequisiteError(uuid, 'Could not reach the Overworld with the original Mushroom through the End exit',
    ['M1-exists', 'M2-identity', 'M4-dimension']);
}

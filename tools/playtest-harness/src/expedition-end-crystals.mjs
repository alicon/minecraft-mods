import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { eatExpeditionMeal, hold, PREPARED_PLAYER_FOOD, stepOut, visible } from './expedition-home.mjs';
import { dragonSweepDodge } from './expedition-dragon-flight.mjs';
import { bowAim } from './expedition-ballistics.mjs';
import { askReach, fireAtTarget, targetPoint } from './expedition-target-reach.mjs';
import { catchEndFall, openCrystalCage } from './expedition-end-cage.mjs';
import { keepLandingBucketOnHotbar, refillEndBucket, swimOutOfEndRunoff } from './expedition-end-water.mjs';
import { hasDrySupport, hazardClearance, isWaterColumnBlock, saferHazardStep } from './expedition-navigation.mjs';

const CRYSTAL = 'minecraft:end_crystal';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const BOW = 'minecraft:bow';
const END = 'minecraft:the_end';
const DRAGON = 'minecraft:ender_dragon';
const ENDERMAN = 'minecraft:enderman';
const WATER_BUCKET = 'minecraft:water_bucket';
const END_MELEE_TOOLS = ['sword', 'axe', 'pickaxe'].flatMap(tool =>
  ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'].map(tier => `minecraft:${tier}_${tool}`));
const SPIKE_COUNT = 10;
const CRYSTAL_WINDOW_TICKS = 11_400;
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const distance = (first, second) => Math.hypot(...first.map((coordinate, axis) => coordinate - second[axis]));

export function withinDragonBreath(cloud, [x, y, z]) {
  // Leave space for the cloud to grow and for the next movement segment.
  return hazardClearance(cloud, [x, y, z]) < (Number.isFinite(cloud.radius) ? 0 : 8);
}

export async function dragonBreathThreat(action, clouds, position) {
  const observed = clouds ?? (await action('get_entities', { type: 'minecraft:area_effect_cloud', radius: 14, max: 8 }))?.entities;
  const breath = observed?.filter(entity => entity.distance < 13) ?? [];
  // Shot and climb rechecks also need the measured damage margin, even when
  // their caller has no current pose. Keep the distance fallback for older observations.
  const location = position ?? (breath.some(entity => Number.isFinite(entity.radius))
    ? (await action('observe'))?.position : undefined);
  const threatened = breath.some(entity => location && Number.isFinite(entity.radius)
    ? withinDragonBreath(entity, [location.x, location.y, location.z]) : entity.distance < 8);
  // The escape from one cloud must stay clear of the others nearby.
  if (threatened) return breath;
  // The fireball can reach the player while a full bow draw is in progress.
  const shots = await action('get_entities', { type: 'minecraft:dragon_fireball', radius: 42, max: 8 });
  const fireballs = shots?.entities ?? [];
  return fireballs.length ? [...fireballs, ...breath] : null;
}

// 7huNN7: a routine observation must not start a 36-tick meal in the middle of a retreat.
// The crystal and dragon controllers check for danger before choosing their own food.
export async function dragonBlocksRoutineMeal(action, player) {
  if (player.dimension !== END) return false;
  if (player.threats?.some(threat => threat.type === DRAGON)) return true;
  return Boolean(await dragonBreathThreat(action, undefined, player.position));
}

export async function sidestepDragonSweep(action, player, hazards, target) {
  return player.inWater
    ? swimAwayFromHazards(action, player, hazards, target)
    : stepOut(action, player, [], target, 'surface', new Set(), undefined,
      hazards.length ? hazards : undefined, 18, { hazardsUseBlockCenters: true, stayOutsideHazards: true });
}

export async function retreatFromDragonThreat(action, player, danger, { attacker, camp } = {}) {
  // Clear the immediate threat before a companion regroup can stop movement.
  const evade = action.evade ?? action;
  // nIt7id: break contact with the Enderman while escaping breath. Never detour for water.
  if (!player.inWater && player.onGround && attacker !== undefined && player.threats?.some(threat =>
    threat.id === attacker && threat.type === ENDERMAN && threat.distance < 3 && threat.lineOfSight !== false)
      && await enterEndermanRefuge(evade, player, { camp, pourOnly: true })) {
    player = await evade('observe');
    if (!player?.inWorld || player.dead) return false;
  }
  const here = feet(player);
  const position = [player.position.x, player.position.y, player.position.z];
  const escapeHazards = danger.some(hazard => Number.isFinite(hazard.radius) && withinDragonBreath(hazard, position));
  const [x, , z] = danger[0].pos;
  const away = [here[0] + 8 * Math.sign(player.position.x - x), here[1],
    here[2] + 8 * Math.sign(player.position.z - z)];
  // Breath damages the player repeatedly before the edge of the cloud.
  // Finish the escape segment even if one of those ticks lands.
  const restoreInterrupt = (await evade('set_reflexes'))?.interruptOnDamage;
  if (restoreInterrupt) await evade('set_reflexes', { interruptOnDamage: false });
  try {
    if (player.inWater) return await swimAwayFromHazards(evade, player, danger);
    if (await stepOut(evade, player, [], away, 'surface', new Set(), undefined,
      danger, 35, { allowTwoBlockDrop: true, hazardsUseBlockCenters: true, escapeHazards })) return true;
    // A dry retreat can stop on the edge of water even when stepping into it would escape.
    const current = await evade('observe');
    if (!current?.inWorld || current.dead) return false;
    return await swimAwayFromHazards(evade, current, danger);
  } finally {
    if (restoreInterrupt) await evade('set_reflexes', { interruptOnDamage: true });
  }
}

export function endCampHazard([x, , z], height) {
  return { pos: [x + 0.5, height, z + 0.5], radius: 12 };
}

export async function moveAwayFromEndCamp(action, player, shelter, routeHazards = []) {
  if (!shelter || (!player.onGround && !player.inWater)) return false;
  const { x: px, y: py, z: pz } = player.position;
  const camp = endCampHazard(shelter, py);
  if (hazardClearance(camp, [px, py, pz]) >= 0) return false;
  // Dragon fireballs follow the fighter and their clouds can reach Mushroom through the shelter.
  const hazards = [camp, ...routeHazards];
  if (player.inWater) return swimAwayFromHazards(action, player, hazards);
  const away = [Math.floor(px) + 8 * Math.sign(px - camp.pos[0]), Math.floor(py),
    Math.floor(pz) + 8 * Math.sign(pz - camp.pos[2])];
  if (await stepOut(action, player, [], away, 'surface', undefined, undefined, hazards, 35,
    { hazardsUseBlockCenters: true })) return true;
  // TmaeGS: when water cuts off the dry bank, take a checked stroke away from the shelter.
  const current = await action('observe');
  if (!current?.inWorld || current.dead || current.onFire || current.agent?.goTo
      || (!current.onGround && !current.inWater)) return false;
  const { x, y, z } = current.position;
  const currentCamp = endCampHazard(shelter, y);
  return hazardClearance(currentCamp, [x, y, z]) >= 0
    || await swimAwayFromHazards(action, current, [currentCamp, ...routeHazards], undefined,
      { shallowEntry: !current.inWater });
}

export async function swimAwayFromHazards(action, player, danger, toward, { shallowEntry = false } = {}) {
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [9, 7, 9], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  const passable = id => !id || /^minecraft:(?:air|cave_air|void_air)$/.test(id) || isWaterColumnBlock(id);
  const clearance = (x, z) => Math.min(...danger.map(hazard => hazardClearance(hazard, [x, player.position.y, z])));
  const [x, y, z] = here;
  const remaining = (x, z) => toward ? Math.hypot(toward[0] + 0.5 - x, toward[2] + 0.5 - z) : 0;
  const canWade = player.inWater && hasDrySupport(at(x, y - 1, z));
  const current = [player.position.x, player.position.y, player.position.z];
  // kuC1Ms: prefer a stroke away from every overlapping hazard, but keep a way out if boxed in.
  const overlapping = danger.filter(hazard => hazardClearance(hazard, current) < 0);
  const exits = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
    .filter(([tx, tz]) => [y, y + 1].some(height => {
      const footing = at(tx, height - 1, tz);
      const feetBlock = at(tx, height, tz);
      if (shallowEntry && (!isWaterColumnBlock(feetBlock) || !hasDrySupport(footing))) return false;
      const throughWater = isWaterColumnBlock(feetBlock) || isWaterColumnBlock(footing);
      return (player.inWater || throughWater) && passable(feetBlock)
        && passable(at(tx, height + 1, tz)) && passable(at(x, height + 1, z))
        && (hasDrySupport(footing) || isWaterColumnBlock(footing));
    }))
    .map(([tx, tz]) => ({
      x: tx + 0.5, z: tz + 0.5, clearance: clearance(tx + 0.5, tz + 0.5),
      remaining: remaining(tx + 0.5, tz + 0.5),
      gainsOnAll: overlapping.every(hazard =>
        hazardClearance(hazard, [tx + 0.5, player.position.y, tz + 0.5]) > hazardClearance(hazard, current)),
      jump: !canWade || !isWaterColumnBlock(at(tx, y, tz)) || !hasDrySupport(at(tx, y - 1, tz)),
    }))
    .filter(exit => toward
      ? exit.clearance >= 0 && exit.remaining < remaining(current[0], current[2])
      : saferHazardStep(danger, current, [exit.x, player.position.y, exit.z]))
    .sort((a, b) => a.remaining - b.remaining || b.gainsOnAll - a.gainsOnAll || b.clearance - a.clearance);
  const exit = exits[0];
  if (!exit) return false;
  const yaw = Math.atan2(player.position.x - exit.x, exit.z - player.position.z) * 180 / Math.PI;
  const stride = { yaw, forward: true, jump: exit.jump, ticks: 10 };
  const moved = await action('move', stride);
  const landing = moved?.player?.position;
  // Yw5BXb: the current can undo a wade that never leaves the starting block.
  if (moved?.completed && landing && Math.floor(landing[0]) === x && Math.floor(landing[2]) === z
      && player.onGround && !exit.jump && passable(at(x, y + 2, z))
      && passable(at(Math.floor(exit.x), y + 2, Math.floor(exit.z)))) {
    return Boolean((await action('move', { ...stride, jump: true }))?.completed);
  }
  return Boolean(moved?.completed);
}

// 4uSMzs: the current can push a sheltered player back within reach of the bank.
// Use one waiting beat to wade toward the interior of the same safe pool.
export async function settleInEndWater(action, player, hazards) {
  if (!player.inWater || !player.onGround) return false;
  const [x, y, z] = feet(player);
  const volume = await action('get_blocks', { center: [x, y, z], size: [9, 5, 9], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const edge = [];
  for (let i = x - 4; i <= x + 4; i++) {
    for (let j = z - 4; j <= z + 4; j++) {
      if (!isWaterColumnBlock(blocks.get(String([i, y, j])))
          || !hasDrySupport(blocks.get(String([i, y - 1, j])))
          || blocks.has(String([i, y + 1, j]))
          || hazards.some(hazard => withinDragonBreath(hazard, [i + 0.5, y, j + 0.5]))) edge.push([i, j]);
    }
  }
  const clearance = (i, j) => Math.min(3, ...edge.map(([bx, bz]) => Math.hypot(i - bx, j - bz)));
  const here = clearance(x, z);
  if (!here || here >= 3) return false;
  const target = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
    .filter(([i, j]) => clearance(i, j) > here)
    .sort((a, b) => clearance(...b) - clearance(...a))[0];
  if (!target) return false;
  const yaw = Math.atan2(player.position.x - target[0] - 0.5, target[1] + 0.5 - player.position.z) * 180 / Math.PI;
  await action('look', { yaw, pitch: 60, fastAim: true });
  return Boolean((await action('move', { yaw, forward: true, ticks: 8 }))?.completed);
}

async function moveIntoExistingWater(action, player, camp, clouds) {
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [13, 5, 13], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  const open = id => id === undefined || /^minecraft:(?:air|cave_air|void_air)$/.test(id);
  const { x: px, y: py, z: pz } = player.position;
  const [, floor] = here;
  const shallow = (x, y, z) => isWaterColumnBlock(at(x, y, z)) && hasDrySupport(at(x, y - 1, z));
  const water = volume.cells
    .filter(({ x, y, z }) => (y === floor || y === floor - 1) && shallow(x, y, z))
    .map(({ x, y, z }) => ({ x: x + 0.5, y, z: z + 0.5, range: Math.hypot(x + 0.5 - px, z + 0.5 - pz) }))
    .filter(target => target.range <= 6)
    .sort((a, b) => a.range - b.range)
    .find(target => {
      if (camp && hazardClearance(camp, [target.x, target.y, target.z]) < 0) return false;
      const samples = Math.max(1, Math.ceil(target.range * 4));
      let campClearance = camp ? hazardClearance(camp, [px, py, pz]) : Infinity;
      for (let index = 1; index <= samples; index++) {
        const x = px + (target.x - px) * index / samples;
        const z = pz + (target.z - pz) * index / samples;
        const bx = Math.floor(x);
        const bz = Math.floor(z);
        const body = at(bx, floor, bz);
        if (!open(at(bx, floor + 1, bz)) || (!open(body) && !shallow(bx, floor, bz))) return false;
        if (!hasDrySupport(at(bx, floor - 1, bz)) && !shallow(bx, floor - 1, bz)) return false;
        if (clouds.some(cloud => withinDragonBreath(cloud, [x, floor, z]))) return false;
        if (camp) {
          const clearance = hazardClearance(camp, [x, floor, z]);
          if (clearance < Math.min(0, campClearance)) return false;
          campClearance = clearance;
        }
      }
      return true;
    });
  if (!water) return false;
  const yaw = Math.atan2(px - water.x, water.z - pz) * 180 / Math.PI;
  await action('look', { yaw, pitch: 60, fastAim: true });
  await action('move', { yaw, forward: true, ticks: Math.ceil(water.range / 0.2) });
  return true;
}

export async function enterEndermanRefuge(action, player, { camp, clouds = [], pourOnly = false, returning = false } = {}) {
  const insideCamp = view => {
    if (!camp) return false;
    const { x, y, z } = view.position;
    return hazardClearance(camp, [x, y, z]) < 0;
  };
  if (player.inWater) return !insideCamp(player);
  const buckets = insideCamp(player) ? 0
    : (await action('get_inventory')).slots.filter(stack => stack.id === WATER_BUCKET).length;
  // lkcyfS: a hit can knock us just outside the pool. Step back before spending another landing bucket.
  const canReturn = returning && !player.threats?.some(threat => threat.distance < 3 && threat.lineOfSight !== false);
  const walked = !pourOnly && (!buckets || canReturn) && await moveIntoExistingWater(action, player, camp, clouds);
  if (!walked) {
    if (!buckets) return false;
    await hold(action, WATER_BUCKET);
    await action('look', { pitch: 90 });
    if (!(await action('use_item'))?.success) return false;
    if (buckets > 1 && !pourOnly) await keepLandingBucketOnHotbar(action, await action('get_inventory'));
  }
  for (let check = 0; check < 6; check++) {
    const inside = await action('observe');
    if (!inside?.inWorld || inside.dead) return false;
    if (inside.inWater) return !insideCamp(inside);
    await setTimeout(75);
  }
  return false;
}

export function endermanThatHit(player, previousHealth) {
  const reported = player.events?.map(event => /damage from minecraft:enderman #(\d+)/.exec(event)).find(Boolean);
  if (reported) return Number(reported[1]);
  if (!player.events?.length && player.health <= previousHealth - 1.5
      && !player.threats?.some(threat => threat.type === DRAGON && threat.distance <= 10)) {
    return player.threats?.find(threat => threat.type === ENDERMAN && threat.distance <= 3)?.id;
  }
  return undefined;
}

async function fireAtCrystal(action, shot, radius, startingHealth) {
  if (Number.isFinite(startingHealth) && await dragonBreathThreat(action)) return undefined;
  const target = shot.target ? targetPoint(shot.target) : { entityId: shot.crystal.id };
  const [x, y, z] = shot.crystal.pos;
  const fired = await fireAtTarget(action, target, BOW, {
    allowStep: false,
    checkFallbackOcclusion: Boolean(shot.target),
    highArc: shot.allowHighArc ?? shot.highArc,
    fallbackPoint: [x, y + 1, z],
  });
  if (!fired?.completed) return null;
  const interrupted = Number.isFinite(startingHealth) && fired.health <= startingHealth - 3;
  for (let check = 0; check < (shot.highArc ? 34 : 16); check++) {
    const view = await action('get_entities', { type: CRYSTAL, radius });
    if (view && !view.entities.some(entity => entity.uuid === shot.crystal.uuid)) return shot.crystal.uuid;
    if (interrupted) return null;
    if (Number.isFinite(startingHealth) && check % 2 === 0 && await dragonBreathThreat(action)) return null;
    await setTimeout(150);
  }
  return null;
}

export async function shootEndCrystal(action, uuid) {
  const player = await action('observe');
  if (player?.dimension !== END || !player.onGround || player.health < 12) return null;
  const dogs = await action('get_entities', { type: DOG, radius: 48 });
  const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
  if (!dog) return null;
  const crystals = await action('get_entities', { type: CRYSTAL, radius: 80 });
  const shot = crystals?.entities
    // The caller shelters Mushroom before the fight. Leave a margin beyond
    // the crystal's blast reach for the player and the original dog.
    .filter(crystal => crystal.distance >= 14 && distance(crystal.pos, dog.pos) >= 14)
    .map(crystal => ({ crystal, aim: bowAim(player, [crystal.pos[0], crystal.pos[1] + 1, crystal.pos[2]]) }))
    .find(candidate => candidate.aim);
  return shot ? fireAtCrystal(action, shot, 80) : null;
}

export async function surveyedCrystalShot(action, player, crystal, heights, tried, allowHighArc = false) {
  const origin = [player.position.x, player.position.y, player.position.z];
  if (!player.onGround || player.inWater || distance(origin, crystal.pos) < 14) return null;
  const stance = origin.map(value => Math.floor(value * 2)).join(',');
  const options = [...new Set([...heights, 1, 1.5, 0.65, 1.75])];
  for (const height of options) {
    const key = `${crystal.uuid}:${stance}:${height}`;
    if (tried.has(key)) continue;
    const target = [crystal.pos[0], crystal.pos[1] + height, crystal.pos[2]];
    const reach = await askReach(action, { ...targetPoint(target), item: BOW, highArc: allowHighArc, suggest: false });
    if (reach?.status === 'unchecked') {
      // Older bridges rely on local ballistics and a crosshair check at release.
      if (!bowAim(player, target)) continue;
      return { crystal, target, key, highArc: false, allowHighArc: false };
    }
    if (reach?.ok) return { crystal, target, key, allowHighArc, highArc: reach.flightTicks > 36 };
  }
  return null;
}

export function readCrystalProgress(trace) {
  const seen = new Map();
  const broken = new Set();
  let started;
  for (const line of trace.split('\n')) {
    if (!line.startsWith('{')) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row.action === 'observe' && row.observation?.dimension === END) {
      started ??= row.observation.gameTime;
    }
    if (row.action === 'get_entities' && row.args?.type === CRYSTAL) {
      for (const entity of row.observation?.entities ?? []) seen.set(entity.uuid, entity);
    }
    if ((row.action === 'generated_crystal_shot' && row.destroyed) || row.action === 'generated_crystal_absence') {
      broken.add(row.crystal);
    }
  }
  return { seen: [...seen.values()], broken: [...broken], started };
}

function distanceToSpike(player, crystal) {
  return Math.hypot(player.position.x - crystal.pos[0], player.position.z - crystal.pos[2]);
}

export async function observeMissingCrystal(action, player, crystal, observations) {
  if (distanceToSpike(player, crystal) > 24) {
    observations.delete(crystal.uuid);
    return false;
  }
  const [x, y, z] = crystal.pos.map(Math.floor);
  const anchor = await action('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
  if (anchor?.stats?.unloadedChunks !== 0 || !anchor.cells.some(cell => cell.b === 'minecraft:bedrock')) {
    observations.delete(crystal.uuid);
    return false;
  }
  if (observations.has(crystal.uuid)) return player.gameTime - observations.get(crystal.uuid) >= 20;
  observations.set(crystal.uuid, player.gameTime);
  return false;
}

export async function clearGeneratedCrystals(action, uuid, report, { cageOnly = false, tallestOnly = false, progress, campShelter,
  targetCount = cageOnly || tallestOnly ? 1 : SPIKE_COUNT } = {}) {
  // The bridge classifies neutral Endermen as enemies even before they attack.
  await action('set_reflexes', { autoDefend: false });
  const dogs = await action('get_entities', { type: DOG, radius: progress ? 128 : 32 });
  const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
  if (!dog) {
    throw await companionPrerequisiteError(uuid, 'The original companion must be at the marked camp before attacking the crystals',
      ['M1-exists', 'M2-identity', 'M7-stay']);
  }
  const { entities } = await action('get_entities', { type: CRYSTAL, radius: 128 });
  const seen = new Map([...(progress?.seen ?? []), ...entities].map(crystal => [crystal.uuid, crystal]));
  assert.ok(seen.size > 0, 'No generated crystals have been observed in this End');
  const broken = new Set(progress?.broken ?? []);
  const absenceObservations = new Map();
  const positionsTried = new Set();
  const misses = new Map();
  const cageStatus = new Map();
  const openedCages = new Map();
  const visited = [];
  const rejected = new Set();
  const islandCenter = y => {
    const spikes = [...seen.values()];
    const center = axis => Math.floor(spikes.reduce((sum, crystal) => sum + crystal.pos[axis], 0) / spikes.length);
    return [center(0), y, center(2)];
  };
  let lastDragonFrame;
  let destination;
  let detourSteps = 0;
  let nextRecovery = 0;
  let restingSince;
  let nextCageAttempt = 0;
  let lastFailedCage;
  let lastHealth;
  let groundY;
  let endermanAttacker;
  let refugeUntil = 0;
  let usedRefuge = false;
  let started = progress?.started;
  const goal = targetCount;

  // A recovery observation is much cheaper than a shot or a cage climb.
  // Keep the native time limit independent of the number of brief waits.
  for (let attempt = 0; attempt < 850 && broken.size < goal; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.dimension === END && player.health >= 4,
      'The player became unsafe while clearing the End crystals');
    started ??= player.gameTime;
    if (player.gameTime - started >= CRYSTAL_WINDOW_TICKS) break;
    const attacker = endermanThatHit(player, lastHealth);
    if (attacker !== undefined) endermanAttacker = attacker;
    // 0ckNal: water interrupts hits, but a pursuer behind solid cover shouldn't prolong the wait.
    if (attacker !== undefined || endermanAttacker !== undefined && player.threats?.some(threat =>
      threat.id === endermanAttacker && threat.type === ENDERMAN && threat.distance < 8 && threat.lineOfSight !== false)) {
      refugeUntil = player.gameTime + 180;
    }
    if (lastHealth !== player.health) restingSince = undefined;
    lastHealth = player.health;
    if (!player.onGround && !player.inWater) {
      if (groundY !== undefined && Math.abs(player.position.y - groundY) >= 4) {
        if (await catchEndFall(action, player)) continue;
      }
      await setTimeout(200);
      continue;
    }
    if (player.onGround) groundY = player.position.y;
    const here = feet(player);
    const clouds = (await action('get_entities', { type: 'minecraft:area_effect_cloud', radius: 24, max: 12 }))?.entities ?? [];
    const camp = campShelter && endCampHazard(campShelter, player.position.y);
    if (player.inWater && await swimOutOfEndRunoff(action, player, camp ? [...clouds, camp] : clouds)) continue;
    let danger = await dragonBreathThreat(action, clouds, player.position);
    if (!danger) {
      // sbx504: a low charge can start beyond the threat list. Dodge it before committing to a walk or shot.
      const dragons = await action('get_entities', { type: DRAGON, radius: 42, max: 16 });
      const dragon = dragons?.entities.find(entity => entity.parts?.some(part => part.name === 'head'));
      const frame = dragon && { tick: player.gameTime, dragon };
      const dodge = dragonSweepDodge(player, lastDragonFrame, frame, islandCenter(here[1]));
      lastDragonFrame = frame;
      if (dodge) {
        const hazards = camp ? [...clouds, camp] : clouds;
        if (await sidestepDragonSweep(action, player, hazards, dodge.target)) continue;
      }
      const approaching = dragons?.entities.find(dragon => dragon.distance < 15);
      // 1h3Ary: keep existing breath clouds in the route when dodging a swoop.
      if (approaching) danger = [approaching, ...clouds];
    }
    if (danger) {
      await retreatFromDragonThreat(action, player, danger, {
        camp, attacker: player.gameTime < refugeUntil ? endermanAttacker : undefined,
      });
      continue;
    }
    const sheltered = player.gameTime < refugeUntil && await enterEndermanRefuge(action, player, { camp, clouds, returning: usedRefuge });
    if (!sheltered && await moveAwayFromEndCamp(action, player, campShelter, clouds)) continue;
    if (sheltered) usedRefuge = true;
    if (usedRefuge && player.gameTime >= refugeUntil) {
      usedRefuge = false;
      endermanAttacker = undefined;
      const activeThreat = player.threats?.some(threat => threat.distance < 5 && threat.type !== ENDERMAN);
      if (player.inWater && !activeThreat) {
        // 11wo6s: the current can carry us downstream while waiting out the Enderman.
        await refillEndBucket(action, await action('get_inventory'), undefined, { fillAdditional: true });
      }
    }
    if (player.health < 16 && player.gameTime >= nextRecovery) {
      const inventory = await action('get_inventory');
      if (inventory.slots.some(stack => stack.id === 'minecraft:golden_apple')) {
        await action('look', { pitch: 50 });
        await hold(action, 'minecraft:golden_apple');
        await action('use_item', { ticks: 36 });
        nextRecovery = player.gameTime + 160;
        continue;
      }
    }
    if (player.food < 18 || (player.health < 16 && player.food < 20)) {
      const inventory = await action('get_inventory');
      const meal = PREPARED_PLAYER_FOOD.find(item => inventory.slots.some(stack => stack.id === item));
      if (meal && await eatExpeditionMeal(action, player, meal, 60)) continue;
    }
    if (player.gameTime < refugeUntil) {
      // lpQ1S1: water is no refuge from a visible attacker still in melee range.
      const pursuer = player.threats?.find(threat => threat.id === endermanAttacker
        && (sheltered ? player.inWater && threat.distance < 3 && threat.lineOfSight === true : threat.distance < 3.5));
      if (pursuer) {
        const stock = await action('get_inventory');
        const weapon = END_MELEE_TOOLS.find(id => stock?.slots?.some(stack => stack.id === id));
        if (weapon && player.mainHand?.id !== weapon) {
          await hold(action, weapon);
        } else if ((player.attackStrength ?? 1) >= 0.95 && await visible(action, pursuer.id)) {
          await action('attack_entity', { entityId: pursuer.id });
        }
        await setTimeout(250);
        continue;
      }
    }
    if (sheltered) {
      if (!await settleInEndWater(action, player, camp ? [...clouds, camp] : clouds)) await setTimeout(350);
      continue;
    }
    // 4izIGO: a full food bar can outlast regeneration. If health stops rising for
    // five seconds, walk the next safe route while recovering, keeping the bow down.
    const recovering = player.health < 16 && player.food >= 18
      && !player.threats?.some(threat => threat.distance <= 5);
    if (!recovering) restingSince = undefined;
    else {
      restingSince ??= player.gameTime;
      if (player.gameTime - restingSince < 100) {
        await setTimeout(600);
        continue;
      }
    }

    const view = await action('get_entities', { type: CRYSTAL, radius: 128 });
    for (const crystal of view?.entities ?? []) {
      if (absenceObservations.delete(crystal.uuid)) broken.delete(crystal.uuid);
      seen.set(crystal.uuid, crystal);
      if (cageStatus.has(crystal.uuid)) continue;
      const terrain = await action('get_blocks', { center: crystal.pos.map(Math.floor), size: [5, 5, 5], format: 'json' });
      if (terrain && !terrain.stats?.unloadedChunks) {
        cageStatus.set(crystal.uuid, terrain.cells.some(cell => cell.b === 'minecraft:iron_bars'));
      }
    }
    let missing = [];
    if (!cageOnly && !tallestOnly && Array.isArray(view?.entities)) {
      const visible = new Set(view.entities.map(crystal => crystal.uuid));
      for (const crystal of seen.values()) {
        if (visible.has(crystal.uuid) || broken.has(crystal.uuid)) continue;
        if (await observeMissingCrystal(action, player, crystal, absenceObservations)) {
          broken.add(crystal.uuid);
          await report({ crystal, position: here, confirmedMissing: true });
        } else {
          missing.push(crystal);
        }
      }
      if (broken.size >= goal) break;
    }
    const tallest = tallestOnly && [...seen.values()].filter(crystal => cageStatus.get(crystal.uuid) === false)
      .sort((first, second) => second.pos[1] - first.pos[1])[0];
    const candidates = (view?.entities ?? []).filter(crystal => !broken.has(crystal.uuid)
        && (!cageOnly || cageStatus.get(crystal.uuid)) && (!tallestOnly || tallest?.uuid === crystal.uuid))
      .map(crystal => ({ crystal, range: distance(crystal.pos, here) }))
      .filter(shot => distance(shot.crystal.pos, dog.pos) >= 14)
      .sort((a, b) => (misses.get(a.crystal.uuid) ?? 0) - (misses.get(b.crystal.uuid) ?? 0) || a.range - b.range);
    const guarded = candidates.filter(({ crystal }) => cageStatus.get(crystal.uuid) && !openedCages.has(crystal.uuid));
    const activeWindow = candidates.find(({ crystal }) => openedCages.has(crystal.uuid));
    const firing = activeWindow && openedCages.get(activeWindow.crystal.uuid);
    const vantage = firing?.line;
    const xzToLine = vantage ? Math.hypot(vantage[0] + 0.5 - player.position.x,
      vantage[2] + 0.5 - player.position.z) : Infinity;
    // A single step can reveal several trajectories. Recheck hazards between arrows
    // and only resume the route once this stance has no clear shot left.
    let shot;
    if (!recovering) {
      if (firing && xzToLine <= 12) {
        shot = await surveyedCrystalShot(action, player, activeWindow.crystal, firing.heights, positionsTried);
      }
      for (const { crystal } of candidates) {
        if (shot) break;
        if (cageStatus.get(crystal.uuid)) continue;
        shot = await surveyedCrystalShot(action, player, crystal, [], positionsTried, true);
      }
    }
    if (shot) {
      const destroyed = await fireAtCrystal(action, shot, 128, player.health);
      if (destroyed === undefined) continue;
      positionsTried.add(shot.key);
      await report({ crystal: shot.crystal, position: here, destroyed: Boolean(destroyed), highArc: Boolean(shot.highArc) });
      if (destroyed) {
        broken.add(destroyed);
        detourSteps = 0;
      } else {
        misses.set(shot.crystal.uuid, (misses.get(shot.crystal.uuid) ?? 0) + 1);
        if (shot.crystal === activeWindow?.crystal) await action('get_entities', { type: 'minecraft:arrow', radius: 64, max: 16 });
      }
      continue;
    }

    if (!vantage && guarded.length && (cageOnly || broken.size >= 5) && player.health >= 16
        && player.gameTime >= nextCageAttempt) {
      guarded.sort((a, b) => a.range - b.range);
      // Give the other tracked cage a turn after an approach yields no progress.
      const { crystal } = guarded.find(candidate => candidate.crystal.uuid !== lastFailedCage) ?? guarded[0];
      nextCageAttempt = player.gameTime + 400;
      const window = await openCrystalCage(action, player, crystal, () => dragonBreathThreat(action));
      if (window?.line) {
        openedCages.set(crystal.uuid, window);
        await report({ crystal, position: window.line, openedCage: true });
        detourSteps = 0;
        continue;
      }
      lastFailedCage = window?.cutBars ? undefined : crystal.uuid;
      continue;
    }

    const next = candidates[0]?.crystal;
    if (!next && missing.some(crystal => absenceObservations.has(crystal.uuid))) {
      await setTimeout(300);
      continue;
    }
    if (vantage && (misses.get(activeWindow.crystal.uuid) ?? 0) >= 10) {
      throw new Error('The prepared firing line did not reach the opened crystal');
    }
    if (detourSteps === 0 || !destination) {
      if (vantage) {
        destination = vantage;
      } else if (next) {
        // Move around the spike to get a different sightline, then measure again.
        const angle = Math.atan2(here[2] - next.pos[2], here[0] - next.pos[0]) + Math.PI / 3;
        destination = [Math.floor(next.pos[0] + 24 * Math.cos(angle)), here[1],
          Math.floor(next.pos[2] + 24 * Math.sin(angle))];
      } else if (missing.length) {
        const closest = missing.sort((first, second) => distanceToSpike(player, first) - distanceToSpike(player, second))[0];
        destination = [Math.floor(closest.pos[0]), here[1], Math.floor(closest.pos[2])];
      } else {
        // Client tracking can hide the opposite side of the island from camp.
        destination = islandCenter(here[1]);
      }
      detourSteps = 5;
    }
    visited.push(here);
    // A new firing route has to keep the separation the fighter just made from camp.
    const hazards = campShelter ? [...clouds, endCampHazard(campShelter, here[1])] : clouds;
    await stepOut(action, player, visited, destination, vantage ? 'elevation' : 'surface', rejected,
      undefined, hazards.length ? hazards : undefined, 90, { hazardsUseBlockCenters: true, stayOutsideHazards: true });
    detourSteps--;
  }
  assert.equal(broken.size, goal, cageOnly || tallestOnly
    ? 'The selected generated crystal is still intact' : 'Some generated End crystals are still intact');
  return [...seen.values()];
}

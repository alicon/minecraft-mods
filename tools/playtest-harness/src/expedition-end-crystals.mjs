import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { eatExpeditionMeal, hold, stepOut } from './expedition-home.mjs';
import { bowAim, clearBowArc } from './expedition-ballistics.mjs';
import { openCrystalCage } from './expedition-end-cage.mjs';
import { hasDrySupport, isWaterColumnBlock } from './expedition-navigation.mjs';

const CRYSTAL = 'minecraft:end_crystal';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const BOW = 'minecraft:bow';
const END = 'minecraft:the_end';
const ENDERMAN = 'minecraft:enderman';
const WATER_BUCKET = 'minecraft:water_bucket';
const END_RATIONS = ['cooked_beef', 'cooked_porkchop', 'cooked_mutton', 'cooked_chicken', 'bread']
  .map(item => `minecraft:${item}`);
const SPIKE_COUNT = 10;
const CRYSTAL_WINDOW_TICKS = 11_400;
const CRYSTAL_INPUTS = new Set(['go_to', 'move', 'look', 'use_item', 'break_block', 'place_block']);
const CRYSTAL_PAUSED = Symbol('crystal work interrupted');
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const distance = (first, second) => Math.hypot(...first.map((coordinate, axis) => coordinate - second[axis]));

export function withinDragonBreath(cloud, [x, y, z]) {
  const [cx, cy, cz] = cloud.pos;
  if (!Number.isFinite(cloud.radius)) return Math.hypot(x - cx, y - cy, z - cz) < 8;
  // Leave space for the cloud to grow and for the next movement segment.
  return Math.abs(y - cy) < 2.25 && Math.hypot(x - cx, z - cz) < cloud.radius + 1.25;
}

export async function dragonBreathThreat(action, clouds, position) {
  const observed = clouds ?? (await action('get_entities', { type: 'minecraft:area_effect_cloud', radius: 14, max: 8 }))?.entities;
  const breath = observed?.filter(entity => entity.distance < 13) ?? [];
  const close = breath.filter(entity => position && Number.isFinite(entity.radius)
    ? withinDragonBreath(entity, [position.x, position.y, position.z]) : entity.distance < 8);
  if (close.length) return close;
  // The fireball can reach the player while a full bow draw is in progress.
  const shots = await action('get_entities', { type: 'minecraft:dragon_fireball', radius: 42, max: 8 });
  const fireballs = shots?.entities ?? [];
  return fireballs.length ? [...fireballs, ...breath] : null;
}

export async function retreatFromDragonThreat(action, player, danger) {
  const here = feet(player);
  const [x, , z] = danger[0].pos;
  const away = [here[0] + 8 * Math.sign(player.position.x - x), here[1],
    here[2] + 8 * Math.sign(player.position.z - z)];
  // Breath damages the player repeatedly before the edge of the cloud.
  // Finish the escape segment even if one of those ticks lands.
  const restoreInterrupt = (await action('set_reflexes'))?.interruptOnDamage;
  if (restoreInterrupt) await action('set_reflexes', { interruptOnDamage: false });
  try {
    if (player.inWater) return await swimAwayFromDragonBreath(action, player, danger);
    return await stepOut(action, player, [], away, 'surface', new Set(), undefined,
      danger.map(threat => threat.pos), 35, { allowTwoBlockDrop: true, hazardsUseBlockCenters: true });
  } finally {
    if (restoreInterrupt) await action('set_reflexes', { interruptOnDamage: true });
  }
}

async function swimAwayFromDragonBreath(action, player, danger) {
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [9, 7, 9], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  const passable = id => !id || /^minecraft:(?:air|cave_air|void_air)$/.test(id) || isWaterColumnBlock(id);
  const clearance = (x, z) => Math.min(...danger.map(({ pos }) => Math.hypot(x - pos[0], z - pos[2])));
  const [x, y, z] = here;
  const current = clearance(player.position.x, player.position.z);
  const exits = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
    .filter(([tx, tz]) => [y, y + 1].some(height => passable(at(tx, height, tz))
      && passable(at(tx, height + 1, tz)) && passable(at(x, height + 1, z))
      && (hasDrySupport(at(tx, height - 1, tz)) || isWaterColumnBlock(at(tx, height - 1, tz)))))
    .map(([x, z]) => ({ x: x + 0.5, z: z + 0.5, clearance: clearance(x + 0.5, z + 0.5) }))
    .filter(exit => exit.clearance > current)
    .sort((a, b) => b.clearance - a.clearance);
  const exit = exits[0];
  if (!exit) return false;
  const yaw = Math.atan2(player.position.x - exit.x, exit.z - player.position.z) * 180 / Math.PI;
  return Boolean((await action('move', { yaw, forward: true, jump: true, ticks: 10 }))?.completed);
}

export async function enterEndermanRefuge(action, player) {
  if (player.inWater) return true;
  if (!(await action('get_inventory')).slots.some(stack => stack.id === WATER_BUCKET)) return false;
  await hold(action, WATER_BUCKET);
  await action('look', { pitch: 90 });
  if (!(await action('use_item'))?.success) return false;
  for (let check = 0; check < 6; check++) {
    const inside = await action('observe');
    if (!inside?.inWorld || inside.dead) return false;
    if (inside.inWater) return true;
    await setTimeout(75);
  }
  return false;
}

async function fireAtCrystal(action, shot, radius, startingHealth, pause) {
  await hold(action, BOW);
  if (!await action('look', shot.aim)) return null;
  if (Number.isFinite(startingHealth)
      && (pause ? await pause('bow-draw') : await dragonBreathThreat(action))) return undefined;
  const fired = await action('use_item', { ticks: 24 });
  if (!fired?.completed) return null;
  const interrupted = Number.isFinite(startingHealth) && fired.health <= startingHealth - 3;
  for (let check = 0; check < (shot.highArc ? 34 : 16); check++) {
    const view = await action('get_entities', { type: CRYSTAL, radius });
    if (view && !view.entities.some(entity => entity.uuid === shot.crystal.uuid)) return shot.crystal.uuid;
    if (interrupted) return null;
    if (Number.isFinite(startingHealth) && check % 2 === 0) {
      if (pause && await pause('shot-flight')) return undefined;
      if (!pause && await dragonBreathThreat(action)) return null;
    }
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
  const shots = (allowHighArc ? ['low', 'high'] : ['low']).flatMap(arc => options.flatMap(height => {
    const key = `${crystal.uuid}:${stance}:${height}:${arc}`;
    const target = [crystal.pos[0], crystal.pos[1] + height, crystal.pos[2]];
    const aim = bowAim(player, target, arc);
    return !tried.has(key) && aim ? [{ crystal, target, aim, key, highArc: arc === 'high' }] : [];
  }));
  if (!shots.length) return null;
  const low = origin.map((value, axis) => Math.floor(Math.min(value, crystal.pos[axis])) - 1);
  // At a forty-five tick flight the lower arc can rise above both endpoints.
  const high = origin.map((value, axis) => Math.ceil(Math.max(value, crystal.pos[axis])) + (axis === 1 ? 16 : 1));
  // A full-draw arrow can rise about 67 blocks above a level shooter.
  if (allowHighArc) high[1] = Math.max(high[1], Math.ceil(origin[1]) + 70);
  const size = high.map((value, axis) => value - low[axis] + 1);
  if (size.some(length => length > 96)) return null;
  const center = low.map((value, axis) => value + Math.floor(size[axis] / 2));
  const view = await action('get_blocks', { center, size, format: 'json' });
  if (!view || view.stats?.unloadedChunks) return null;
  const solid = new Set(view.cells.filter(cell => !/:(?:air|cave_air|void_air|fire|soul_fire)$/.test(cell.b))
    .map(cell => String([cell.x, cell.y, cell.z])));
  return shots.find(shot => clearBowArc(player, shot.target, pos => solid.has(String(pos)), shot.aim)) ?? null;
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

export async function clearGeneratedCrystals(action, uuid, report, {
  cageOnly = false, tallestOnly = false, progress, survivalInterrupt = false, reportSurvival,
} = {}) {
  // The bridge classifies neutral Endermen as enemies even before they attack.
  await action('set_reflexes', { autoDefend: false });
  const dogs = await action('get_entities', { type: DOG, radius: progress ? 128 : 32 });
  const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
  assert.ok(dog, 'The original companion must be at the marked camp before attacking the crystals');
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
  let destination;
  let detourSteps = 0;
  let nextRecovery = 0;
  let nextCageAttempt = 0;
  let lastHealth;
  let refugeUntil = 0;
  let usedRefuge = false;
  let started = progress?.started;
  let interruption;
  let nextThreatSample = -Infinity;
  let reconsiderHealthAt = -Infinity;
  const goal = cageOnly || tallestOnly ? 1 : SPIKE_COUNT;

  function noteHealth(player) {
    if (lastHealth - player.health >= 0.5
        && player.threats?.some(threat => threat.type === ENDERMAN && threat.distance <= 5)) {
      refugeUntil = player.gameTime + 180;
    }
    lastHealth = player.health;
  }

  async function pause(phase, observation) {
    const player = observation ?? await action('observe');
    if (interruption) return true;
    if (!player?.inWorld || player.dead || player.dimension !== END) return true;
    noteHealth(player);
    let reason;
    if (player.health < 4 || (!player.onGround && !player.inWater)) reason = 'unsafe-stance';
    else if (player.gameTime < refugeUntil) reason = 'enderman-damage';
    else if (player.health < 16 && player.gameTime >= reconsiderHealthAt) reason = 'low-health';
    else if (player.gameTime >= nextThreatSample) {
      nextThreatSample = player.gameTime + 5;
      if (await dragonBreathThreat(action)) reason = 'dragon-threat';
    }
    if (!reason) return false;
    interruption = { phase, reason, cueTick: player.gameTime, cueHealth: player.health };
    reportSurvival?.('cue', interruption);
    return true;
  }

  function interruptible(phase) {
    if (!survivalInterrupt) return action;
    return Object.assign(async (name, args) => {
      if (CRYSTAL_INPUTS.has(name) && await pause(phase)) throw CRYSTAL_PAUSED;
      return action(name, args);
    }, action);
  }

  const aim = interruptible('aim');
  const navigate = interruptible('navigate');
  const cagePause = survivalInterrupt ? pause : undefined;

  function beginRecovery(player, response) {
    if (!interruption || interruption.recoveryTick !== undefined) return;
    interruption.recoveryTick = player.gameTime;
    reportSurvival?.('recovery', { ...interruption, response, health: player.health });
  }

  // A recovery observation is much cheaper than a shot or a cage climb.
  // Keep the native time limit independent of the number of brief waits.
  for (let attempt = 0; attempt < 850 && broken.size < goal; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.dimension === END && player.health >= 4,
      'The player became unsafe while clearing the End crystals');
    started ??= player.gameTime;
    if (player.gameTime - started >= CRYSTAL_WINDOW_TICKS) break;
    noteHealth(player);
    if (interruption) {
      interruption.healthNadir = Math.min(interruption.healthNadir ?? interruption.cueHealth, player.health);
    }
    if (!player.onGround && !player.inWater) {
      await setTimeout(200);
      continue;
    }
    const here = feet(player);
    let danger = await dragonBreathThreat(action);
    if (!danger && player.health < 16) {
      const dragons = await action('get_entities', { type: 'minecraft:ender_dragon', radius: 24, max: 4 });
      const approaching = dragons?.entities.find(dragon => dragon.distance < 15);
      if (approaching) danger = [approaching];
    }
    if (danger) {
      beginRecovery(player, 'retreat');
      await retreatFromDragonThreat(action, player, danger);
      continue;
    }
    let sheltered = false;
    if (player.gameTime < refugeUntil) {
      beginRecovery(player, 'refuge');
      sheltered = await enterEndermanRefuge(action, player);
    }
    if (sheltered) usedRefuge = true;
    if (usedRefuge && player.gameTime >= refugeUntil) {
      usedRefuge = false;
      const activeThreat = player.threats?.some(threat => threat.distance < 5 && threat.type !== ENDERMAN);
      if (player.inWater && !activeThreat) {
        const stock = await action('get_inventory');
        if (stock.slots.some(stack => stack.id === 'minecraft:bucket')) {
          await hold(action, 'minecraft:bucket');
          await action('look', { pitch: 90 });
          await action('use_item');
        }
      }
    }
    if (player.health < 16 && player.gameTime >= nextRecovery) {
      const inventory = await action('get_inventory');
      if (inventory.slots.some(stack => stack.id === 'minecraft:golden_apple')) {
        beginRecovery(player, 'golden-apple');
        await action('look', { pitch: 50 });
        await hold(action, 'minecraft:golden_apple');
        await action('use_item', { ticks: 36 });
        nextRecovery = player.gameTime + 160;
        continue;
      }
    }
    if (player.food < 18 || (player.health < 16 && player.food < 20)) {
      const inventory = await action('get_inventory');
      const meal = END_RATIONS.find(item => inventory.slots.some(stack => stack.id === item));
      if (meal) {
        beginRecovery(player, 'meal');
        if (await eatExpeditionMeal(action, player, meal, 60)) continue;
      }
    }
    if (sheltered) {
      await setTimeout(350);
      continue;
    }
    if (player.health < 16 && player.food >= 18 && !player.threats?.some(threat => threat.distance <= 5)) {
      await setTimeout(600);
      continue;
    }

    if (interruption) {
      reportSurvival?.('resume', { ...interruption, resumeTick: player.gameTime, remaining: goal - broken.size });
      interruption = undefined;
      // With no applicable recovery action, give progress a chance before
      // reevaluating the same health level. New damage and threats still interrupt.
      reconsiderHealthAt = player.gameTime + 40;
    }

    try {
      await advanceCrystals(player, here);
    } catch (error) {
      if (error !== CRYSTAL_PAUSED) throw error;
    }
  }
  assert.equal(broken.size, goal, cageOnly || tallestOnly
    ? 'The selected generated crystal is still intact' : 'Some generated End crystals are still intact');
  return [...seen.values()];

  async function advanceCrystals(player, here) {
    const group = [Math.floor(here[0] / 6), Math.floor(here[2] / 6)].join(',');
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
      if (broken.size >= goal) return;
    }
    const tallest = tallestOnly && [...seen.values()].filter(crystal => cageStatus.get(crystal.uuid) === false)
      .sort((first, second) => second.pos[1] - first.pos[1])[0];
    const candidates = (view?.entities ?? []).filter(crystal => !broken.has(crystal.uuid)
        && (!cageOnly || cageStatus.get(crystal.uuid)) && (!tallestOnly || tallest?.uuid === crystal.uuid))
      .map(crystal => ({ crystal, range: distance(crystal.pos, here),
      key: `${crystal.uuid}:${group}`, aim: bowAim(player, [crystal.pos[0], crystal.pos[1] + 1, crystal.pos[2]]) }))
      .filter(shot => distance(shot.crystal.pos, dog.pos) >= 14)
      .sort((a, b) => (misses.get(a.crystal.uuid) ?? 0) - (misses.get(b.crystal.uuid) ?? 0) || a.range - b.range);
    const guarded = candidates.filter(({ crystal }) => cageStatus.get(crystal.uuid) && !openedCages.has(crystal.uuid));
    const activeWindow = candidates.find(({ crystal }) => openedCages.has(crystal.uuid));
    const firing = activeWindow && openedCages.get(activeWindow.crystal.uuid);
    const vantage = firing?.line;
    const xzToLine = vantage ? Math.hypot(vantage[0] + 0.5 - player.position.x,
      vantage[2] + 0.5 - player.position.z) : Infinity;
    const exposed = !firing && candidates.find(candidate => !cageStatus.get(candidate.crystal.uuid) && candidate.aim
      && candidate.range >= 14 && !positionsTried.has(candidate.key));
    let shot = firing
      ? xzToLine <= 12 && await surveyedCrystalShot(action, player, activeWindow.crystal, firing.heights, positionsTried)
      : exposed;
    if (exposed && (tallestOnly || (misses.get(exposed.crystal.uuid) ?? 0) >= 2)) {
      shot = await surveyedCrystalShot(action, player, exposed.crystal, [], positionsTried, true);
      if (!shot) positionsTried.add(exposed.key);
    }
    if (shot && (firing || detourSteps === 0)) {
      const destroyed = await fireAtCrystal(aim, shot, 128, player.health, cagePause);
      if (destroyed === undefined) return;
      positionsTried.add(shot.key);
      if (exposed) positionsTried.add(exposed.key);
      await report({ crystal: shot.crystal, position: here, destroyed: Boolean(destroyed), highArc: Boolean(shot.highArc) });
      if (destroyed) broken.add(destroyed);
      else {
        misses.set(shot.crystal.uuid, (misses.get(shot.crystal.uuid) ?? 0) + 1);
        if (firing) await action('get_entities', { type: 'minecraft:arrow', radius: 64, max: 16 });
      }
      return;
    }

    if (!vantage && guarded.length && (cageOnly || broken.size >= 5) && player.health >= 16
        && player.gameTime >= nextCageAttempt) {
      const { crystal } = guarded.sort((a, b) => a.range - b.range)[0];
      nextCageAttempt = player.gameTime + 400;
      const window = await openCrystalCage(action, player, crystal, () => dragonBreathThreat(action), cagePause);
      if (window) {
        openedCages.set(crystal.uuid, window);
        await report({ crystal, position: window.line, openedCage: true });
        detourSteps = 0;
      }
      return;
    }

    const next = candidates[0]?.crystal;
    if (!next && missing.some(crystal => absenceObservations.has(crystal.uuid))) {
      await setTimeout(300);
      return;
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
        const surveyed = [...seen.values()];
        destination = [Math.floor(surveyed.reduce((sum, crystal) => sum + crystal.pos[0], 0) / surveyed.length),
          here[1], Math.floor(surveyed.reduce((sum, crystal) => sum + crystal.pos[2], 0) / surveyed.length)];
      }
      detourSteps = 5;
    }
    visited.push(here);
    await stepOut(navigate, player, visited, destination, vantage ? 'elevation' : 'surface', rejected);
    detourSteps--;
  }
}

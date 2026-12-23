import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { fireAtTarget } from './expedition-target-reach.mjs';
import { ARCHER, ARCHER_WARNING_DISTANCE, breakVisible, dogMealCount, eatExpeditionMeal, feedAdoptedDog, hasHealingCover, hold, hunt, readySword,
  overlapsFootprint, routeFeet, scoutingDetour, selectShieldUseSlot, settleOnDryStep, stepOut } from './expedition-home.mjs';
import { askCompanionToStay, COMPANION_USE_RANGE, markExpeditionCamp, recallNearbySeatedCompanion, safeInteractionFooting,
  showCompanionRecallFood, useEmptyHandOnCompanion } from './expedition-gear.mjs';
import { createScoutingBearing, dryStepKey, dryWaypoint, gap, hasDrySupport, MAX_WALK_SEGMENT, nearestCover } from './expedition-navigation.mjs';
import { withScentTargets } from './expedition-scent-follow.mjs';

const ROD = 'minecraft:blaze_rod';
const POWDER = 'minecraft:blaze_powder';
const BLAZE = 'minecraft:blaze';
const BOW = 'minecraft:bow';
const ARROW = 'minecraft:arrow';
const ESCORT_TICKS = 18;
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const COBBLESTONE = 'minecraft:cobblestone';
const NETHER = 'minecraft:the_nether';
const GHAST = 'minecraft:ghast';
const FIREBALL = 'minecraft:fireball';
const GHAST_RANGE = 64;
const ZOMBIFIED_PIGLIN = 'minecraft:zombified_piglin';
const FORTRESS = ['minecraft:nether_bricks', 'minecraft:nether_brick_fence'];
const FOOD = ['minecraft:cooked_beef', 'minecraft:cooked_mutton', 'minecraft:cooked_porkchop', 'minecraft:bread'];
const FIREBALL_COVER = /^minecraft:(?:netherrack|nether_(?:bricks|quartz_ore|gold_ore)|red_nether_bricks|cobblestone|obsidian|bedrock|blackstone|basalt|smooth_basalt|(?:polished_|gilded_)blackstone|(?:cracked_)?polished_blackstone_bricks)$/;
const SIDES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const CARE_HEALTH = 11.5;
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const distance = (a, b) => Math.hypot(...a.map((axis, index) => axis - b[index]));
const rods = stock => stock.slots.reduce((sum, item) => sum + (item.id === ROD ? item.count : 0), 0);
const hasItem = (stock, id) => stock.slots.some(stack => stack.id === id);

export function blazePowderCount(stock) {
  return stock.slots.reduce((sum, item) => sum + (item.id === POWDER ? item.count : 0), 0);
}

export async function craftBlazePowder(action, craft, wanted) {
  const stock = await action('get_inventory');
  const powder = blazePowderCount(stock);
  const requiredRods = Math.max(0, Math.ceil((wanted - powder) / 2));
  assert.ok(rods(stock) >= requiredRods, 'The Nether trip did not yield enough blaze rods');
  if (requiredRods) await craft(POWDER, requiredRods * 2);
  assert.ok(blazePowderCount(await action('get_inventory')) >= wanted, 'Native crafting did not yield the expected blaze powder');
}

export async function shootBlaze(action, blaze) {
  const fallbackPoint = blaze.pos && [blaze.pos[0], blaze.pos[1] + 0.9, blaze.pos[2]];
  const release = await fireAtTarget(action, { entityId: blaze.id }, BOW, {
    ticks: 24, fallbackPoint, checkFallbackOcclusion: true,
  });
  if (!release?.completed) return false;
  await setTimeout(450);
  const view = await action('get_entities', { type: BLAZE, radius: 28 });
  if (!view) return false;
  const observedBlaze = view.entities.find(entity => entity.uuid === blaze.uuid);
  return !observedBlaze || observedBlaze.health < blaze.health;
}

async function returnToShelter(action, landing, tolerance = 1, escortUuid) {
  const visited = [];
  const rejected = new Set();
  for (let attempt = 0; attempt < 36; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead, 'The player is no longer in the Nether shelter route');
    assert.equal(player.dimension, NETHER, 'Returning to Mushroom at the shelter requires the Nether');
    const here = feet(player);
    // 2KRofA: a new fireball can arrive between steps back to shelter.
    if (player.onGround && await guardFireball(action, player)) continue;
    if (escortUuid) {
      const view = await action('get_entities', { type: DOG, radius: 24 });
      const dog = view?.entities.find(entity => entity.uuid === escortUuid && entity.health > 0);
      if (!dog || dog.distance > 4) {
        await setTimeout(300);
        continue;
      }
    }
    if (player.onGround && distance(here, landing) <= tolerance) return;
    visited.push(here);
    await stepOut(action, player, visited, landing, undefined, rejected, undefined, undefined, escortUuid ? ESCORT_TICKS : 90);
  }
  throw new Error('Could not return to Mushroom at the Nether shelter');
}

export function blocksFireball(cover, [sx, sy, sz], [px, py, pz]) {
  const from = [sx, sy + 0.9, sz];
  const width = 0.25 / (Math.hypot(px - sx, pz - sz) || 1);
  // Check both sides of the body so a shot past the edge of a corner
  // still counts as exposed.
  return [0.55, 1.55].every(height => [-1, 0, 1].every(side => {
    const to = [px + (sz - pz) * width * side, py + height, pz + (px - sx) * width * side];
    const samples = Math.ceil(distance(from, to) * 8);
    for (let index = 1; index < samples; index++) {
      const tile = from.map((value, axis) => Math.floor(value + (to[axis] - value) * index / samples));
      if (cover.has(String(tile))) return true;
    }
    return false;
  }));
}

function coverColumn(cells, shooters, player, cover, blocked) {
  const [, y] = routeFeet(player, { cells });
  const blocks = new Set(cells.map(({ x, y, z }) => String([x, y, z])));
  const pose = [player.position.x, player.position.y, player.position.z];
  // mVUCUE: the nearest column can leave a flank exposed. Check every reachable floor face, closest first.
  const faces = cells.filter(c => (c.y === y - 1 || c.y === y) && hasDrySupport(c.b))
    .map(({ x, y: floor, z }) => ({ x, floor, z,
      reach: Math.hypot(x + 0.5 - pose[0], floor + 1 - pose[1] - 1.62, z + 0.5 - pose[2]) }))
    .filter(c => c.reach <= 4.5 && !overlapsFootprint(player.position, c.x, c.z))
    .sort((a, b) => a.reach - b.reach);
  for (const { x, floor, z } of faces) {
    const base = [x, y, z];
    const top = [x, y + 1, z];
    if (blocked.has(String(base)) || blocked.has(String(top)) || blocks.has(String(top))
        || (floor < y && blocks.has(String(base)))) continue;
    const projectedCover = new Set([...cover, String(base), String(top)]);
    if (!shooters.every(shooter => blocksFireball(projectedCover, shooter, pose))) continue;
    // LbR5ei: an existing step can form the bottom half of the wall.
    return floor === y ? [top] : [base, top];
  }
}

async function buildFireballCover(action, cells, shooters, player,
  cover = new Set(), blocked = new Set(), placed = new Set()) {
  const column = coverColumn(cells, shooters, player, cover, blocked);
  if (!column) return false;
  const stock = await action('get_inventory');
  if (!stock?.slots.some(stack => stack.id === COBBLESTONE && stack.count >= column.length)) return false;
  await hold(action, COBBLESTONE);
  for (const pos of column) {
    if ((await action('place_block', { pos }))?.blockAtPos !== COBBLESTONE) {
      blocked.add(String(column[0]));
      return false;
    }
    placed.add(String(pos));
  }
  return true;
}

// pEmM2X: cross the line of fire on level ground. Leave one extra block to stop before a drop.
function firingSidestep(player, cells, [sx, , sz], avoidDrop = false) {
  const [x, y, z] = routeFeet(player, { cells });
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const alongX = Math.abs(sx - player.position.x) < Math.abs(sz - player.position.z);
  // kiBv8C: at the rim, draw from a tile with room for one more hit behind us.
  const dx = alongX ? 0 : Math.sign(player.position.x - sx);
  const dz = alongX ? Math.sign(player.position.z - sz) : 0;
  const backed = ([tx, ty, tz]) => hasDrySupport([ty + 1, ty, ty - 1, ty - 2]
    .map(h => blocks.get(String([tx + dx, h, tz + dz]))).find(id => !gap(id)));
  if (avoidDrop && backed([x, y, z])) return;
  for (const side of [-1, 1]) {
    const step = n => [x + (alongX ? n * side : 0), y, z + (alongX ? 0 : n * side)];
    const landing = step(avoidDrop ? 1 : 2);
    if (avoidDrop && !backed(landing)) continue;
    if ((avoidDrop ? [1, 2] : [1, 2, 3]).map(step).every(([tx, ty, tz]) => hasDrySupport(blocks.get(String([tx, ty - 1, tz])))
        && gap(blocks.get(String([tx, ty, tz]))) && gap(blocks.get(String([tx, ty + 1, tz]))))) return landing;
  }
}

async function openTemporaryCoverExit(action, player, landing, placed) {
  const here = feet(player);
  const [x, y, z] = here;
  const volume = await action('get_blocks', { center: here, size: [17, 9, 17], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  if (dryWaypoint(volume.cells, here, [], landing)) return true;
  const own = new Set(volume.cells.filter(cell => cell.b === COBBLESTONE)
    .map(cell => String([cell.x, cell.y, cell.z])).filter(key => placed.has(key)));
  const exits = SIDES.map(([dx, dz]) => [x + dx, y, z + dz]).sort((a, b) => distance(a, landing) - distance(b, landing));
  for (const exit of exits) {
    const [tx, ty, tz] = exit;
    const blocks = [[tx, ty + 1, tz], exit].filter(pos => own.has(String(pos)));
    if (!blocks.length) continue;
    const opening = new Set(blocks.map(String));
    const cleared = volume.cells.filter(cell => !opening.has(String([cell.x, cell.y, cell.z])));
    if (!dryWaypoint(cleared, here, [], landing, undefined, new Set(), undefined, [exit])) continue;
    for (const pos of blocks) {
      const current = await action('observe');
      if (!current?.inWorld || current.dead || current.dimension !== NETHER || !current.onGround
          || current.health < 17 || current.onFire || current.threats?.some(threat => threat.distance <= 8)
          || String(feet(current)) !== String(here)) return false;
      if (!(await breakVisible(action, pos, undefined, { expectedBlock: COBBLESTONE }))?.broken) return false;
      placed.delete(String(pos));
    }
    return true;
  }
  return true;
}

// ddtsGb, 26z5Qm, M65Bvy: a fireball can arrive during a draw or while recovering from the last hit.
async function guardFireball(action, player) {
  const shots = await action('get_entities', { type: FIREBALL, radius: GHAST_RANGE });
  const fireball = shots?.entities.find(e => e.type === FIREBALL && Number.isInteger(e.id));
  if (!fireball || !await selectShieldUseSlot(action)) return false;
  // TgM5ZA: hold through impact. At roughly 1.5 blocks per tick a long shot can outlast a fixed guard.
  let ticks = Math.max(20, Math.ceil((fireball.distance ?? GHAST_RANGE) / 1.5) + 4);
  // hvCQra: a nearby arrow can land first. Reserve the final second for the fireball.
  const archer = player.threats?.find(t => t.lineOfSight && ARCHER.test(t.type)
    && t.distance <= ARCHER_WARNING_DISTANCE && Number.isInteger(t.id));
  if (archer && Number.isFinite(fireball.distance) && ticks >= 30
      && await action('look', { entityId: archer.id, fastAim: true })) {
    await action('use_item', { ticks: ticks - 20 });
    ticks = 20;
  }
  if (!await action('look', { entityId: fireball.id, fastAim: true })) return false;
  await action('use_item', { ticks });
  return true;
}

export async function restAtShelter(action, landing) {
  const visited = [];
  const rejected = new Set();
  const rejectedCover = new Set();
  const temporaryCover = new Set();
  const reflexes = await action('set_reflexes');
  const restoreInterrupt = reflexes?.interruptOnDamage;
  const restoreCharge = reflexes?.chargeRanged;
  const disable = {};
  if (restoreInterrupt) disable.interruptOnDamage = false;
  if (restoreCharge) disable.chargeRanged = false;
  if (Object.keys(disable).length) await action('set_reflexes', disable);
  try {
    for (let watch = 0; watch < 90; watch++) {
      const player = await action('observe');
      assert.ok(player?.inWorld && !player.dead && player.dimension === NETHER, 'The player did not survive the Nether retreat');
      if (player.health >= 17 && !player.onFire) {
        if (!temporaryCover.size || await openTemporaryCoverExit(action, player, landing, temporaryCover)) return;
        await setTimeout(500);
        continue;
      }
      if (player.onGround && await guardFireball(action, player)) continue;
      const here = feet(player);
      const view = await action('get_entities', { type: BLAZE, radius: 28, max: 24 });
      if (!view?.entities || !player.onGround) {
        await setTimeout(125);
        continue;
      }
      const shooters = view.entities.filter(entity => entity.health > 0).map(entity => entity.pos);
      if (shooters.length) {
        const area = await action('get_blocks', { center: here, size: [19, 9, 19], format: 'json' });
        if (!area?.cells || area.stats?.unloadedChunks) {
          await setTimeout(125);
          continue;
        }
        const cover = new Set(area.cells.filter(cell => FIREBALL_COVER.test(cell.b))
          .map(({ x, y, z }) => String([x, y, z])));
        const protectedFromBlazes = position => shooters.every(shooter => blocksFireball(cover, shooter, position));
        const { x, y, z } = player.position;
        if (!protectedFromBlazes([x, y, z])) {
          const step = dryWaypoint(area.cells, here, visited, here, undefined, rejected, undefined, undefined,
            { acceptEndpoint: ([x, y, z]) => protectedFromBlazes([x + 0.5, y, z + 0.5]) });
          visited.push(here);
          if (step) {
            const moved = await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 40 });
            if (!moved?.arrived && !moved?.reason?.startsWith('interrupted:')) rejected.add(dryStepKey(here, step));
          } else if (!await stepOut(action, player, visited, landing, undefined, rejected, undefined, shooters,
            40, { volume: area })
              && !await buildFireballCover(action, area.cells, shooters, player, cover, rejectedCover, temporaryCover)) {
            await setTimeout(125);
          }
          continue;
        }
      } else {
        // L2a1vv: even one block short of the safe landing, our feet can still be in the fire.
        const tolerance = player.onFire ? 0 : 1;
        if (distance(here, landing) > tolerance) {
          await returnToShelter(action, landing, tolerance);
          continue;
        }
      }
      if (player.food < 20) {
        const stock = await action('get_inventory');
        const meal = FOOD.find(item => hasItem(stock, item));
        if (meal) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'blaze_recovery_meal',
            tile: here, coveredShooters: shooters.length }));
          await eatExpeditionMeal(action, player, meal);
        }
      }
      await setTimeout(500);
    }
  } finally {
    const restore = {};
    if (restoreInterrupt) restore.interruptOnDamage = true;
    if (restoreCharge) restore.chargeRanged = true;
    if (Object.keys(restore).length) await action('set_reflexes', restore);
  }
  throw new Error('The player could not recover at the Nether shelter');
}

async function findNetherShelter(action, { opening, axis, landing }) {
  const view = await action('get_blocks', { center: landing, size: [15, 5, 15], format: 'json' });
  const blocks = new Map(view.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const lateral = axis === 'x' ? 0 : 2;
  const sites = view.cells.flatMap(({ x, y, z, b }) => {
    const spot = [x, y + 1, z];
    if (spot[1] !== landing[1] || distance(spot, opening) < 6 || distance(spot, landing) > 6
        || Math.abs(spot[lateral] - landing[lateral]) < 3 || !hasDrySupport(b)
        || blocks.has(String(spot)) || blocks.has(String([x, y + 2, z]))) return [];
    return [spot];
  }).sort((a, b) => distance(a, landing) - distance(b, landing));
  assert.ok(sites.length, 'Could not find dry shelter outside the Nether portal approach');
  return sites[0];
}

export async function observedFortress(action, here) {
  const scan = await action('scan_blocks', { blocks: FORTRESS, radius: 32, max: 36 });
  return scan?.matches.flatMap(match => match.positions)
    .sort((a, b) => distance(a, here) - distance(b, here))[0];
}

function rangedThreat(threat) {
  return ARCHER.test(threat.type) || threat.type === BLAZE || threat.type === GHAST;
}

// Build where we already stand. Face the fortress and leave a dry opening for Mushroom and the return walk.
function refugePlan(cells, player, dog, fortress) {
  const here = feet(player);
  const [x, y, z] = here;
  const blocks = new Map(cells.map(c => [String([c.x, c.y, c.z]), c.b]));
  const at = pos => blocks.get(String(pos));
  const empty = pos => !at(pos) || /^minecraft:(?:cave_|void_)?air$/.test(at(pos));
  const supported = ([bx, by, bz]) => hasDrySupport(at([bx, by - 1, bz]));
  if (!supported(here) || !empty(here) || !empty([x, y + 1, z])) return;
  const sides = SIDES.map(([dx, dz]) => [x + dx, y, z + dz]).filter(supported)
    .sort((a, b) => distance(a, fortress) - distance(b, fortress));
  const above = ([bx, , bz], height) => [bx, y + height, bz];
  const dogPose = { x: dog.pos[0], z: dog.pos[2] };
  for (const front of sides) {
    for (const flank of sides) {
      if (front === flank || !sides.some(side => side !== front && side !== flank
          && empty(side) && empty(above(side, 1)))) continue;
      // Extend the taller column sideways to support the ceiling over the player.
      const roof = [x, y + 2, z];
      // Leave the flank one block high so the bridge can step up to see the top face.
      const shell = [front, flank, above(front, 1)];
      if (empty(roof)) shell.push(above(front, 2));
      shell.push(above(flank, 1), roof);
      const placements = shell.filter(empty);
      if (!placements.length || placements.some(([bx, by, bz]) => by < y + 2
          && (overlapsFootprint(player.position, bx, bz) || overlapsFootprint(dogPose, bx, bz, 0.8)))) continue;
      const projected = cells.concat(placements.map(([x, y, z]) => ({ x, y, z, b: COBBLESTONE })));
      if (String(nearestCover(projected, here)) === String(here)) return placements;
    }
  }
}

async function buildFortressRefuge(action, cells, player, dog, fortress, stock) {
  const plan = refugePlan(cells, player, dog, fortress);
  if (!plan || !stock.slots.some(stack => stack.id === COBBLESTONE && stack.count >= plan.length)) return false;
  await hold(action, COBBLESTONE);
  const here = feet(player);
  try {
    for (const pos of plan) {
      if ((await action('place_block', { pos }))?.blockAtPos !== COBBLESTONE) return false;
      if (pos[1] === here[1] + 2 && (pos[0] !== here[0] || pos[2] !== here[2])) {
        const view = await action('observe');
        if (!view?.onGround || view.onFire || view.health < 10) return false;
        if (String(feet(view)) !== String(here)) {
          const back = await action('go_to', { pos: here, stopDistance: 0.3, maxTicks: 28 });
          if (!back?.arrived || !await settleOnDryStep(action, here, setTimeout, false, 10)) return false;
        }
      }
    }
    const proof = await action('get_blocks', { center: here, size: [3, 7, 3], format: 'json' });
    return proof?.cells && !proof.stats?.unloadedChunks && String(nearestCover(proof.cells, here)) === String(here);
  } finally {
    await readySword(action, await action('get_inventory'));
  }
}

export async function scoutNetherFortress(action, uuid, exit, readFortressScent = async () => false) {
  const first = await observedFortress(action, exit.landing);
  if (first && distance(first, exit.landing) < 21) {
    return { shelter: await findNetherShelter(action, exit), trail: [], fortress: first };
  }

  const visited = [];
  const rejected = new Set();
  const trail = [exit.landing];
  const bearing = createScoutingBearing();
  let backtrack;
  let nextMeal = 0;
  let blocked = 0;
  let regroupChecks = 0;
  let escortNextWalk = false;
  let lastDogPosition;
  const guarded = new Set();
  const shotAt = new Map();
  for (let attempt = 0; attempt < 120; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.health >= 10, 'Fortress scouting became unsafe');
    if (!player.onGround) {
      await setTimeout(125);
      continue;
    }
    if (await guardFireball(action, player)) continue;
    const here = feet(player);
    // f6EL1D: a blocked blast can still set the ground on fire. Recover on the approach trail.
    if (player.onFire) {
      const back = trail.findLast(tile => distance(tile, here) > 1);
      const area = await action('get_blocks', { center: here, size: [17, 9, 17], format: 'json' });
      const step = area?.cells && !area.stats?.unloadedChunks && dryWaypoint(area.cells, here, [], back);
      await restAtShelter(action, step || back || exit.landing);
      continue;
    }
    const dogs = await action('get_entities', { type: DOG, radius: 48 });
    const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (dog) lastDogPosition = dog.pos.map(Math.floor);
    // A recent action bar gives us permission to watch his lead, never a hidden destination.
    const scentLead = dog?.distance >= 3 && dog.distance <= 14
      && Math.abs(dog.pos[1] - here[1]) <= 3 && dog.health > 9 && !dog.sitting && await readFortressScent();
    const threats = player.threats ?? [];
    const visible = threats.filter(t => t.lineOfSight && Number.isInteger(t.id));
    if (!dog || dog.distance > 6 && !scentLead) {
      // 0ryKum: after waiting or walking back for Mushroom, don't leave him behind on the first stride.
      escortNextWalk = true;
      if (++regroupChecks >= 18) {
        throw await companionPrerequisiteError(uuid, 'The original Mushroom could not regroup on the fortress approach',
          ['M1-exists', 'M3-follow', 'M5-stuck']);
      }
      // tOYABM: Mushroom can catch up mid-walk. Check his position after every short step back.
      if (lastDogPosition && regroupChecks >= 6 && distance(here, lastDogPosition) > 3) {
        visited.push(here);
        await stepOut(action, player, visited, lastDogPosition, undefined, rejected, undefined, undefined, ESCORT_TICKS);
        continue;
      }
      action.reportStationary?.('companion', player.gameTime);
      // fc9c3X: face the nearest incoming hit while waiting for Mushroom to catch up.
      const [danger] = visible.filter(t => t.distance <= 5 || rangedThreat(t)).sort((a, b) => a.distance - b.distance);
      if (danger && await selectShieldUseSlot(action)
          && await action('look', { entityId: danger.id, fastAim: true })) {
        await action('use_item', { ticks: 12 });
      } else await setTimeout(300);
      continue;
    }
    regroupChecks = 0;
    let stock = await action('get_inventory');
    if (dog.health <= 9 && player.gameTime >= nextMeal && dogMealCount(stock)) {
      // WryeRo: give the dog beside us one quick meal before a retreat separates us.
      const inPlace = dog.distance <= COMPANION_USE_RANGE && player.threats?.some(t => t.lineOfSight)
        && player.threats.every(t => t.distance >= 7);
      const fed = await feedAdoptedDog(action, uuid, here, inPlace ? 1 : 10, { inPlace });
      if (fed || !inPlace) {
        nextMeal = player.gameTime + 180;
        continue;
      }
      stock = await action('get_inventory');
    }
    const meal = FOOD.find(item => hasItem(stock, item));
    // Hqz7OZ: keep defending until it is safe to put the shield away for a meal.
    const regenerating = player.food >= 18;
    const needHealing = player.health < 16 && (meal || regenerating);
    if (needHealing && hasHealingCover(player)) {
      // YGukOG, ccj8Dw: let the last shot clear and health recover before stepping back out.
      if (regenerating || player.lastRangedFire !== undefined) {
        action.reportStationary?.('healing', player.gameTime);
        await setTimeout(regenerating ? 500 : 250);
        continue;
      }
      if (await eatExpeditionMeal(action, player, meal)) continue;
    }
    // VQ94dt: return fire from this footing. Keep shooting only while the target takes damage.
    // qa9luZ: a melee threat nine blocks away reached us during one 24-tick draw.
    const closing = threats.find(t => t.lineOfSight && !rangedThreat(t) && t.distance <= 9);
    const canShoot = !closing && threats.every(t => t.distance > 3)
      && hasItem(stock, BOW) && hasItem(stock, ARROW);
    const shooters = visible.filter(rangedThreat);
    if (canShoot && !shooters.length) {
      // 7BPtry: ghasts fire from beyond the nearby threat list. Check the arrow path from here.
      const sky = await action('get_entities', { type: GHAST, radius: GHAST_RANGE });
      const ghast = sky?.entities.find(t => t.type === GHAST && Number.isInteger(t.id)
        && !threats.some(near => near.id === t.id));
      if (ghast) shooters.push(ghast);
    }
    // HYmEDA, erk4Pu: after a miss or obstruction, try the next shooter from this ledge.
    const line = target => String([target.id, ...here]);
    const [shooter, backup] = shooters.filter(t => !shotAt.has(line(t)) || t.health < shotAt.get(line(t)));
    // 4yHA6o, cKWacY: block the opening arrow before committing to a bow draw.
    if (canShoot && shooter && ARCHER.test(shooter.type) && !guarded.has(shooter.id)
        && hasItem(stock, 'minecraft:shield') && await selectShieldUseSlot(action)
        && await action('look', { entityId: shooter.id, fastAim: true })) {
      guarded.add(shooter.id);
      await action('use_item', { ticks: 30 });
      continue;
    }
    const canScreen = stock.slots.some(stack => stack.id === COBBLESTONE && stack.slot < 9 && stack.count >= 2);
    // aEi3Zt: shield one direction, put solid cover between us and the other shooter.
    const other = shooter && shooters.find(t => t.id !== shooter.id);
    // CDEkGJ, ccj8Dw: get behind cover to heal even when we have enough food to regenerate.
    // 8eXQ6T: if a closer threat prevents the draw, put the wall on that side first.
    // No clear shot back from this ledge. Block the incoming one before moving.
    const noShot = canShoot && !shooter;
    const screen = (canShoot && other) || (shooters.length && threats.every(t => t.distance > 6)
      && (closing || ((needHealing || noShot) && shooters.find(t => ARCHER.test(t.type)))));
    if (canScreen && screen) {
      const nearby = await action('get_entities', { type: screen.type, radius: 24 });
      const flank = nearby?.entities.find(entity => entity.id === screen.id);
      if (flank?.pos) {
        const area = await action('get_blocks', { center: here, size: [7, 5, 7], format: 'json' });
        const occupied = new Set([String(dog.pos.map(Math.floor))]);
        if (area?.cells && !area.stats?.unloadedChunks) {
          if (await buildFireballCover(action, area.cells, [flank.pos], player, new Set(), occupied)) continue;
          // Xm0qCt: pull back onto the middle of this block if that frees a spot for cover.
          const [x, y, z] = here;
          const center = { x: x + 0.5, y, z: z + 0.5 };
          if (Math.hypot(center.x - player.position.x, center.z - player.position.z) > 0.3
              && area.cells.some(c => c.x === x && c.y === y - 1 && c.z === z && hasDrySupport(c.b))
              && !area.cells.some(c => c.x === x && c.z === z && (c.y === y || c.y === y + 1) && !gap(c.b))
              && coverColumn(area.cells, [flank.pos], { ...player, position: center }, new Set(), occupied)
              && (await action('go_to', { pos: here, stopDistance: 0.15, maxTicks: 6 }))?.arrived) continue;
        }
      }
    }
    if (canShoot && shooter) {
      if (!other && ARCHER.test(shooter.type)) {
        const nearby = await action('get_entities', { type: shooter.type, radius: 24 });
        const archer = nearby?.entities.find(entity => entity.id === shooter.id);
        if (archer?.pos) {
          const area = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
          const pos = area?.cells && !area.stats?.unloadedChunks && firingSidestep(player, area.cells, archer.pos, true);
          if (pos && (await action('go_to', { pos, stopDistance: 0.3, maxTicks: 10 }))?.arrived) continue;
        }
      }
      const shot = await fireAtTarget(action, { entityId: shooter.id }, BOW, { allowStep: false });
      if (shot?.completed || shot?.status === 'blocked') shotAt.set(line(shooter), shooter.health);
      if (shot?.status === 'blocked' && (backup || (canScreen && ARCHER.test(shooter.type)))) continue;
      if (shot?.completed) {
        // fVl8ho: an archer can close or back away during the draw. Check the gap at release.
        const afterDraw = await action('observe');
        if ((afterDraw?.threats ?? threats).every(t => t.distance > 6)) {
          // LlKZU3: even a shielded blast can light the landing. Build while a long shot is in flight.
          if (shooter.type === GHAST && shooter.pos && shot.health >= player.health
              && shot.reachability?.flightTicks >= 20) {
            const area = await action('get_blocks', { center: here, size: [7, 5, 7], format: 'json' });
            if (area?.cells && !area.stats?.unloadedChunks) {
              const blocked = new Set();
              const screened = canScreen
                && await buildFireballCover(action, area.cells, [shooter.pos], player, new Set(), blocked);
              if (!screened && !blocked.size) {
                const pos = firingSidestep(player, area.cells, shooter.pos);
                if (pos) await action('go_to', { pos, stopDistance: 0.3, maxTicks: 12 });
              }
              await action('look', { entityId: shooter.id, fastAim: true });
            }
          }
          // vbcdyL, C8zwQW: face the shooter and block the reply while our arrow is in flight.
          if (hasItem(stock, 'minecraft:shield') && await selectShieldUseSlot(action)) {
            // TYrlMl: hit during the draw? Keep the shield up through the next volley.
            await action('use_item', { ticks: shot.health < player.health ? 40 : 20 });
          }
        }
        continue;
      }
      stock = await action('get_inventory');
    }
    // JUibPu: after feeding Mushroom, put the sword back in hand before scouting onward.
    await readySword(action, stock);
    const fortress = await observedFortress(action, here);
    if (fortress && distance(fortress, here) <= 17) {
      const ground = await action('get_blocks', { center: here, size: [19, 9, 19], format: 'json' });
      const surveyed = ground?.cells && !ground.stats?.unloadedChunks;
      const shelter = surveyed && nearestCover(ground.cells, here);
      if (shelter && distance(shelter, fortress) >= 7 && distance(shelter, exit.opening) >= 6) {
        return { shelter, trail: trail.reverse(), fortress };
      }
      if (surveyed && distance(here, fortress) >= 7 && distance(here, exit.opening) >= 6
          && !threats.some(t => t.lineOfSight && (t.distance <= 9 || rangedThreat(t)))
          && await buildFortressRefuge(action, ground.cells, player, dog, fortress, stock)) {
        return { shelter: here, trail: trail.reverse(), fortress };
      }
    }
    if (distance(trail.at(-1), here) >= 5) trail.push(here);
    visited.push(here);
    // Dni1cK: when scouting stops gaining ground, change direction like a surface search.
    if (!fortress && !scentLead) bearing.observe(here);
    // c7gDPx, euMmJh, RCFJ0M: move at escort pace while a mob can hit us, even from across a ledge.
    // rbgRQN: a full stride can put us within melee reach before we look again.
    const underThreat = threats.some(t => t.lineOfSight && (t.distance <= MAX_WALK_SEGMENT + 3 || rangedThreat(t)));
    // h8ix71: when circling a lower shelf, retrace the dry slope before exploring again.
    if (fortress || scentLead || underThreat) backtrack = undefined;
    else if (backtrack) {
      if (distance(here, backtrack.anchor) <= 2 || scoutingDetour(backtrack.walked)) backtrack = undefined;
    } else {
      const detour = scoutingDetour(visited, { minRise: 2 });
      if (detour?.anchor) backtrack = detour;
    }
    backtrack?.walked.push(here);
    if (await stepOut(action, player, backtrack?.walked ?? visited, fortress ?? (scentLead ? lastDogPosition : backtrack?.anchor),
      backtrack ? 'uphill' : undefined, rejected, undefined, undefined, underThreat || escortNextWalk ? ESCORT_TICKS : 90,
      { avoidNearbyMobs: underThreat, explorationSector: bearing.sector || undefined })) {
      blocked = 0;
      escortNextWalk = false;
    } else if (++blocked >= 4) break;
  }
  throw new Error('No dry route reached a covered camp near observed fortress blocks');
}

export function parkCompanion(action, uuid, opening, shelter) {
  return withScentTargets([], () => parkAtShelter(action, uuid, opening, shelter));
}

async function parkAtShelter(action, uuid, opening, shelter) {
  await showCompanionRecallFood(action);
  await returnToShelter(action, shelter, 0, uuid);
  const mat = await markExpeditionCamp(action);
  await showCompanionRecallFood(action);
  const triedSteps = new Set();
  let previousSeat;
  let stillSamples = 0;
  let sendToMat = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const nearby = await action('get_entities', { type: DOG, radius: 12 });
    const dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    stillSamples = dog?.sitting && previousSeat && distance(previousSeat, dog.pos) <= 0.06 ? stillSamples + 1 : 0;
    previousSeat = dog?.sitting ? dog.pos : undefined;
    if (!dog || dog.sleeping || dog.sitting && stillSamples < 2) {
      await setTimeout(100);
      continue;
    }
    const clear = distance(dog.pos, opening) >= 4;
    const inReach = dog.distance <= COMPANION_USE_RANGE;
    if (dog.sitting && inReach && clear) return { mat, dog };
    if (inReach && (dog.sitting || clear || sendToMat)) {
      if (sendToMat && !dog.sitting) {
        sendToMat = false;
        if (await askCompanionToStay(action, uuid, { mat })) continue;
      } else if ((!dog.sitting || !clear) && await useEmptyHandOnCompanion(action, uuid, { inPlace: true })) {
        // A moving dog can accept Stay and still slide toward the portal.
        // Release an unsafe stay before asking him to use the marked mat.
        sendToMat = dog.sitting;
        await setTimeout(100);
        continue;
      }
    }
    if (triedSteps.size < 2 && (dog.sitting || clear) && dog.distance <= COMPANION_USE_RANGE + 2) {
      const owner = await action('observe');
      if (owner?.dimension === NETHER && !owner.onFire && safeInteractionFooting({ ...owner, threats: [] })) {
        const here = feet(owner);
        const threats = owner.threats ?? [];
        const entities = threats.length ? await action('get_entities', { radius: 12, max: 32 }) : undefined;
        const threatPositions = new Map((entities?.entities ?? []).map(entity => [entity.id, entity.pos]));
        const ground = await action('get_blocks', { center: here, size: [5, 5, 5], format: 'json' });
        const step = ground && !ground.stats?.unloadedChunks && dryWaypoint(ground.cells, here, [], dog.pos,
          undefined, triedSteps, undefined, undefined, { searchSteps: 1, acceptEndpoint: ([x, y, z]) => {
            const center = [x + 0.5, y, z + 0.5];
            if (y !== here[1] || distance(center, opening) < 4 || distance(center, dog.pos) > dog.distance - 0.5) {
              return false;
            }
            // The step can get us out of a hostile's reach before we stop to click.
            const atEndpoint = threats.map(threat => {
              const position = threatPositions.get(threat.id);
              return position ? { ...threat, distance: distance(center, position) } : threat;
            });
            return safeInteractionFooting({ ...owner, threats: atEndpoint });
          } });
        if (step) {
          triedSteps.add(dryStepKey(here, step));
          await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 18 });
        }
      }
    }
    await setTimeout(100);
  }
  throw await companionPrerequisiteError(uuid, 'Mushroom did not reach dry ground away from the Nether portal',
    ['M1-exists', 'M4-dimension', 'M5-stuck']);
}

async function clearOfPiglins(action, target) {
  const nearby = await action('get_entities', { type: ZOMBIFIED_PIGLIN, radius: 20, max: 32 });
  return nearby && nearby.entities.every(piglin => distance(piglin.pos, target) >= 3);
}

export async function careForFortressCompanion(action, uuid, shelter) {
  const findCompanion = async radius => (await action('get_entities', { type: DOG, radius }))
    ?.entities?.find(entity => entity.uuid === uuid && entity.health > 0);
  const observed = await findCompanion(48);
  if (observed?.health >= CARE_HEALTH) return false;

  await returnToShelter(action, shelter);
  const dog = await findCompanion(12);
  if (!dog) {
    throw await companionPrerequisiteError(uuid, 'Could not confirm the original living Mushroom at the fortress shelter',
      ['M1-exists', 'M2-identity', 'M3-follow', 'M7-stay']);
  }
  if (dog.health < CARE_HEALTH) {
    assert.ok(dogMealCount(await action('get_inventory')), 'Returned to the fortress shelter with no meal to feed Mushroom');
    assert.ok(await feedAdoptedDog(action, uuid, shelter, 12, { inPlace: true }),
      'Could not feed Mushroom safely at the fortress shelter');
  }
  return true;
}

export async function earnBlazeRods(action, uuid, exit, wanted, readFortressScent = async () => false) {
  if (rods(await action('get_inventory')) >= wanted) return;
  const initialReflexes = await action('set_reflexes').catch(() => null);
  const disable = {};
  if (initialReflexes?.autoDefend) disable.autoDefend = false;
  if (initialReflexes?.chargeRanged) disable.chargeRanged = false;
  if (Object.keys(disable).length) await action('set_reflexes', disable);
  try {
    // 1MSjww: following a bastion lead left us standing under fire on the portal platform.
    const { shelter, trail } = await withScentTargets(['structure.mushroom_yorkie.fortress'], () =>
      scoutNetherFortress(action, uuid, exit, readFortressScent));
    const { mat, dog: shelteredDog } = await parkCompanion(action, uuid, exit.opening, shelter);
    const visited = [];
    const rejected = new Set();
    let fortress;
    let nextSurvey = 0;
    for (let attempt = 0; attempt < 55 + wanted * 10; attempt++) {
      const stock = await action('get_inventory');
      if (rods(stock) >= wanted) break;
      const player = await action('observe');
      assert.ok(player?.inWorld && !player.dead, 'The player did not survive the blaze hunt');
      const hungryAndWounded = player.health < 16 && player.food <= 16 && FOOD.some(item => hasItem(stock, item));
      if (player.onFire || player.health < 14 || hungryAndWounded) {
        await restAtShelter(action, shelter);
        continue;
      }
      if (await careForFortressCompanion(action, uuid, shelter)) continue;
      const here = feet(player);
      const enemies = await action('get_entities', { type: BLAZE, radius: 28, max: 12 });
      const blaze = enemies?.entities.find(entity => distance(entity.pos, shelteredDog.pos) >= 7);
      const drops = await action('get_entities', { type: 'item', radius: 24 });
      const drop = drops?.entities.find(entity => entity.item?.id === ROD && Math.abs(entity.pos[1] - here[1]) <= 2);
      if (drop?.distance <= 6) {
        if (await clearOfPiglins(action, drop.pos)) {
          await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: 50 });
          if (rods(await action('get_inventory')) > rods(stock)) continue;
        }
      }
      const ranged = hasItem(stock, BOW) && hasItem(stock, ARROW);
      if (!drop && ranged && blaze?.distance >= 6 && blaze.distance <= 16
          && await shootBlaze(action, blaze)) continue;
      if (!drop && blaze?.distance <= (ranged ? 4 : 7) && Math.abs(blaze.pos[1] - here[1]) <= 2.5) {
        const safeToSwing = async () => {
          const current = await action('observe');
          if (!current?.inWorld || current.dead || current.health < 14 || current.onFire) return false;
          // A sweep can hit a neutral mob near the sword's intended target.
          const view = await action('get_entities', { radius: 16, max: 64 });
          const currentBlaze = view?.entities.find(entity => entity.uuid === blaze.uuid);
          return view && view.entities.every(entity => entity.type !== ZOMBIFIED_PIGLIN
            || distance(entity.pos, currentBlaze?.pos ?? feet(current)) >= 3 && entity.distance >= 3);
        };
        if (await hunt(action, blaze, item => item === ROD, safeToSwing)) continue;
      }
      if (!blaze && attempt >= nextSurvey) {
        nextSurvey = attempt + 5;
        fortress = await observedFortress(action, here);
      }
      visited.push(here);
      const awayFromCamp = distance(here, shelter);
      if (awayFromCamp > 36 && !blaze) break;
      const scout = await action('observe');
      const target = drop?.pos ?? blaze?.pos ?? fortress;
      const onward = target && !await clearOfPiglins(action, target) ? shelter : target;
      await stepOut(action, scout, visited, onward, undefined, rejected);
    }
    await returnToShelter(action, shelter);
    await careForFortressCompanion(action, uuid, shelter);
    // The final retreat walk can still drift after reporting arrival. Let it
    // settle before aiming at a dog directly beside the player.
    const owner = await action('observe');
    await settleOnDryStep(action, feet(owner), setTimeout, true);
    if (!await recallNearbySeatedCompanion(action, uuid, { coveredStep: true })) {
      throw await companionPrerequisiteError(uuid, 'Could not recall Mushroom without leaving the Nether shelter',
        ['M1-exists', 'M2-identity', 'M7-stay']);
    }
    assert.ok(rods(await action('get_inventory')) >= wanted, 'Could not earn the required blaze rods');
    for (const waypoint of trail) await returnToShelter(action, waypoint, 1, uuid);
    return mat;
  } finally {
    const restore = {};
    if (initialReflexes?.autoDefend) restore.autoDefend = true;
    if (initialReflexes?.chargeRanged) restore.chargeRanged = true;
    if (Object.keys(restore).length) await action('set_reflexes', restore).catch(() => null);
  }
}

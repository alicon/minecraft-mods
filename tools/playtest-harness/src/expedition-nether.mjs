import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { dryStepKey, hasDrySupport, scoutingStairExit, SHORE_DEPTH } from './expedition-navigation.mjs';
import { companionWaterAtFeet, cutScoutingFoothold, dogMealCount, feedAdoptedDog, forageExpeditionMeal,
  joinCompanionOnForagingFooting, mineVisible, regroupExpeditionCompanion, retreatFromNearbyMob,
  settleOnDryStep, sleepOnOverworldRoute, stepOut, waitForForagingCompanion } from './expedition-home.mjs';
import { MAT, askCompanionToStay, recallNearbySeatedCompanion, wakeQuarryCompanion } from './expedition-gear.mjs';
import { castPortalOnDryBank, hasPortalCastingSupplies } from './expedition-portal-cast.mjs';
import { findPortalCastingSite } from './expedition-portal-site.mjs';
import { enterShelter, leaveShelter, shelterExitBeside } from './expedition-shelter.mjs';

const OBSIDIAN = 'minecraft:obsidian';
const PORTAL = 'minecraft:nether_portal';
const FLINT = 'minecraft:flint';
const STEEL = 'minecraft:flint_and_steel';
const FIRE_CHARGE = 'minecraft:fire_charge';
const INGOT = 'minecraft:iron_ingot';
const GRAVEL = 'minecraft:gravel';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const AIR = /^(?:minecraft:)?(?:air|cave_air|void_air)$/;
export const OVERWORLD = 'minecraft:overworld';
export const NETHER = 'minecraft:the_nether';
const FRAME_HEIGHT = 3;
const MAX_FRAME_WIDTH = 21;
const FRAME_SHAPES = Array.from({ length: MAX_FRAME_WIDTH - 1 }, (_, index) => {
  const width = index + 2;
  const columns = Array.from({ length: width }, (_, column) => column);
  const rows = Array.from({ length: FRAME_HEIGHT }, (_, row) => row);
  return {
    columns,
    ring: [...columns.map(column => [column, -1]), ...rows.flatMap(row => [[-1, row], [width, row]]),
      ...columns.map(column => [column, FRAME_HEIGHT])],
    interior: columns.flatMap(column => rows.map(row => [column, row])),
  };
});
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const count = (stock, item) => stock.slots.filter(stack => stack.id === item).reduce((total, stack) => total + stack.count, 0);
const ignition = stock => [STEEL, FIRE_CHARGE].find(item => count(stock, item));

function atOffset([x, y, z], axis, along, up, normal = 0) {
  return axis === 'x' ? [x + along, y + up, z + normal] : [x + normal, y + up, z + along];
}

function distance(pos, player) {
  return Math.hypot(pos[0] + 0.5 - player.x, pos[1] - player.y, pos[2] + 0.5 - player.z);
}

export function findPortalFrame(cells, player, spareObsidian = 0) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = pos => blocks.get(pos.join(','));
  const air = pos => at(pos) === undefined || AIR.test(at(pos));
  const dry = pos => hasDrySupport(at(pos));
  const examined = new Set();
  const found = [];
  const obsidian = cells.filter(cell => cell.b === OBSIDIAN);
  const spans = { x: new Map(), z: new Map() };
  for (const { x, z } of obsidian) {
    for (const [axis, along, normal] of [['x', x, z], ['z', z, x]]) {
      const [min, max] = spans[axis].get(normal) ?? [along, along];
      spans[axis].set(normal, [Math.min(min, along), Math.max(max, along)]);
    }
  }
  for (const { x, y, z } of obsidian) {
    const block = [x, y, z];
    for (const axis of ['x', 'z']) {
      const [min, max] = spans[axis].get(axis === 'x' ? z : x);
      const maxWidth = Math.max(2, Math.min(MAX_FRAME_WIDTH, max - min - 1));
      for (let width = 2; width <= maxWidth; width++) {
        const { columns, ring, interior } = FRAME_SHAPES[width - 2];
        for (const [along, up] of ring) {
          const origin = atOffset(block, axis, -along, -up);
          const key = `${axis}:${width}:${origin}`;
          if (examined.has(key)) continue;
          examined.add(key);
          const missing = ring.map(([u, v]) => atOffset(origin, axis, u, v)).filter(pos => at(pos) !== OBSIDIAN);
          if (missing.length > spareObsidian || missing.some(pos => !air(pos))) continue;
          const room = interior.map(([u, v]) => atOffset(origin, axis, u, v));
          const lit = room.every(pos => at(pos) === PORTAL);
          if (!lit && !room.every(air)) continue;
          for (const column of columns) {
            const opening = atOffset(origin, axis, column, 0);
            for (const side of [-1, 1]) {
              for (const rise of [0, 1]) {
                const approach = [1, 2, 3].map(n => atOffset(opening, axis, 0, -rise, n * side));
                if (!approach.every(pos => air(pos) && air(atOffset(pos, axis, 0, 1))
                    && dry(atOffset(pos, axis, 0, -1)))) continue;
                if (rise && !air(atOffset(approach[0], axis, 0, 2))) continue;
                const landing = approach[2];
                const repairEye = { x: landing[0] + 0.5, y: landing[1] + 1.12, z: landing[2] + 0.5 };
                if (missing.some(pos => distance(pos, repairEye) > 4.5)) continue;
                found.push({ opening, axis, missing, lit, landing });
                break;
              }
            }
          }
        }
      }
    }
  }
  return found.sort((a, b) => Number(b.lit) - Number(a.lit) || a.missing.length - b.missing.length
    || distance(a.landing, player) - distance(b.landing, player))[0];
}

async function nearbyFrame(action, player, spareObsidian = 0) {
  const area = await action('get_blocks', { center: feet(player), size: [19, 13, 19], format: 'json' });
  return area && findPortalFrame(area.cells, player.position, spareObsidian);
}

export async function collectPortalLoot(action, pos) {
  if (!await action('look', { at: pos })) return false;
  const player = await action('observe');
  if (String(player?.crosshair?.pos) !== String(pos) || player.crosshair.block !== 'minecraft:chest') return false;
  const opened = await action('interact_block', { pos });
  if (opened?.screenOpened !== 'ContainerScreen') return false;
  try {
    for (const item of [OBSIDIAN, STEEL, FIRE_CHARGE, FLINT, INGOT]) {
      const view = await action('get_container');
      if (view?.slots.some(slot => slot.section === 'container' && slot.id === item)) {
        await action('transfer_items', { to: 'player', item });
      }
    }
  } finally {
    await action('stop', { closeScreen: true });
  }
  return true;
}

async function feedPortalCompanion(action, { uuid, pos }) {
  const restoreAutoEat = (await action('set_reflexes'))?.autoEat;
  try {
    if (restoreAutoEat) await action('set_reflexes', { autoEat: false });
    if (!dogMealCount(await action('get_inventory'))) {
      const regroup = async player => {
        const nearby = await action('get_entities', { type: DOG, radius: 24 });
        const dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
        if (dog) pos = dog.pos;
        if (dog?.distance <= 8 && Math.abs(pos[1] - player.position.y) <= 3) return false;
        await regroupExpeditionCompanion(action, uuid, pos);
        return true;
      };
      assert.ok(await forageExpeditionMeal(action, { companionUuid: uuid, regroup }),
        'Could not forage a meal for Mushroom on the portal route');
    }
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && await feedAdoptedDog(action, uuid, feet(player), 24),
      'Mushroom needs a meal before continuing to the Nether portal');
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_fed_companion',
      dog: uuid, from: feet(player) }));
  } finally {
    if (restoreAutoEat) await action('set_reflexes', { autoEat: true });
  }
}

export function detectCompanionScentLead(player, dog, visited = []) {
  if (!dog || dog.sitting !== false || dog.sleeping !== false || dog.recentlyHurt || !(dog.health > 8)) return undefined;
  if (!player?.position || !Array.isArray(dog.pos) || Math.abs(dog.pos[1] - player.position.y) > 3) return undefined;
  if (player.threats?.some(threat => threat.distance <= 14)) return undefined;
  const dx = dog.pos[0] - player.position.x;
  const dz = dog.pos[2] - player.position.z;
  const horiz = Math.hypot(dx, dz);
  if (horiz < 5.5 || horiz > 15.5) return undefined;
  const recentTrail = visited.slice(-6);
  if (recentTrail.some(([vx, , vz]) => Math.hypot(vx + 0.5 - dog.pos[0], vz + 0.5 - dog.pos[2]) <= 2.8)) {
    return undefined;
  }
  const reach = Math.min(14, horiz + 4);
  return [
    Math.floor(player.position.x + (dx / horiz) * reach),
    Math.floor(dog.pos[1]),
    Math.floor(player.position.z + (dz / horiz) * reach),
  ];
}

export async function prepareNetherPortal(action, craft, camp, {
  companionUuid, chooseRoute, parkCompanion, recallCompanion,
} = {}) {
  const visited = [];
  const rejectedSteps = new Set();
  const retreatSteps = new Set();
  const looted = new Set();
  const mined = new Set();
  const triedShelterDoors = new Set();
  const triedCompanionLedges = new Set();
  const rejectedClimbs = new Set();
  const surveyedLedges = new Set();
  const skippedRuins = [];
  let nextSleepCheck = 0;
  let nextProvisionsCheck = 0;
  let nextCastingSurvey = 0;
  let nextLavaScout = 0;
  let lastCompanion;
  let scoutStart;
  let explorationSector = 0;
  let sectorStart;
  let mostDistant = 0;
  let stagnant = 0;
  let terrainRegroups = 0;
  let parkedScout = null;
  let escortedPortalTarget;
  const doPark = parkCompanion ?? (mat => askCompanionToStay(action, companionUuid, { mat }));
  const doRecall = recallCompanion ?? (() => recallNearbySeatedCompanion(action, companionUuid));

  const walkBreadcrumb = async step => {
    const now = await action('observe');
    assert.ok(now?.inWorld && !now.dead && !now.inWater && now.health >= 8,
      'Portal scout lost safe footing on the camp trail');
    if (String(feet(now)) === String(step) && now.onGround) return;
    const move = await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 55 });
    assert.ok(move?.arrived && await settleOnDryStep(action, step), 'Portal scout could not verify the camp trail');
  };
  const retraceToParkedCompanion = async foundTarget => {
    const { breadcrumbs, shelter } = parkedScout;
    for (const step of [...breadcrumbs].reverse()) await walkBreadcrumb(step);
    if (shelter) {
      assert.ok(await enterShelter(action, shelter), 'Portal scout could not reopen Mushroom’s shelter');
    }
    assert.ok(await doRecall(), 'Portal scout could not verify that the original Mushroom left his stay');
    parkedScout = null;
    terrainRegroups = 0;
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_returned',
      dog: companionUuid, trail: breadcrumbs, site: foundTarget }));
    if (!foundTarget) return;
    if (shelter) {
      assert.ok(await leaveShelter(action, shelter), 'Portal scout could not walk out of Mushroom’s shelter');
    }
    for (const step of breadcrumbs) {
      await walkBreadcrumb(step);
      const owner = await action('observe');
      const nearby = await action('get_entities', { type: DOG, radius: 24 });
      const dog = nearby?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0);
      if (!dog || dog.distance > 8 || Math.abs(dog.pos[1] - owner.position.y) > 3) {
        assert.ok(await waitForForagingCompanion(action, owner, dog, 8, { arrivalHeight: 3 }),
          'The original Mushroom could not follow the verified camp trail');
      }
    }
    escortedPortalTarget = foundTarget;
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_escort',
      dog: companionUuid, trail: breadcrumbs, site: foundTarget }));
  };

  for (let attempt = 0; attempt < 240; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.health >= 8, 'Ruined portal scouting became unsafe');
    const here = feet(player);
    const lastScoutStart = scoutStart;
    scoutStart = undefined;
    if (await retreatFromNearbyMob(action, player, visited, retreatSteps)) continue;
    if (player.gameTime >= nextSleepCheck) {
      nextSleepCheck = player.gameTime + 300;
      if (parkedScout && Number.isFinite(player.timeOfDay) && player.timeOfDay >= 10_500) {
        await retraceToParkedCompanion(undefined);
        continue;
      }
      if (!parkedScout && await sleepOnOverworldRoute(action, player)) continue;
    }
    let dog;
    let scentDestination;
    if (companionUuid && !parkedScout) {
      const nearby = await action('get_entities', { type: DOG, radius: 24 });
      dog = nearby?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0);
      if (dog) lastCompanion = dog.pos;
      if (!dog || dog.distance > 8 || Math.abs(dog.pos[1] - player.position.y) > 3) {
        if (await waitForForagingCompanion(action, player, dog, 8, { arrivalHeight: 3 })) continue;
        const refreshed = await action('get_entities', { type: DOG, radius: 24 });
        const latestDog = refreshed?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0) ?? dog;
        if (latestDog) {
          dog = latestDog;
          lastCompanion = latestDog.pos;
        }
        scentDestination = detectCompanionScentLead(player, dog, visited);
        if (!scentDestination) {
          const together = await regroupExpeditionCompanion(action, companionUuid, lastCompanion);
          lastCompanion = together.pos;
          terrainRegroups++;
          if (lastScoutStart && (lastScoutStart[0] === here[0]) !== (lastScoutStart[2] === here[2])) {
            // The dry segment worked for the player, but scouting it cost a regroup.
            rejectedSteps.add(dryStepKey(lastScoutStart, here));
            visited.push(here);
            console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_change_heading',
              dog: companionUuid, from: lastScoutStart, separatedAt: here }));
          }
          continue;
        }
      } else {
        scentDestination = detectCompanionScentLead(player, dog, visited);
      }
      if (dog.health <= 8) {
        await feedPortalCompanion(action, dog);
        continue;
      }
      if (terrainRegroups >= 2 && !escortedPortalTarget && !scentDestination && !dog.sitting && !dog.sleeping
          && dog.health >= 10 && dog.distance <= 3.6 && player.onGround && !player.inWater
          && (!Number.isFinite(player.timeOfDay) || player.timeOfDay < 9_500)
          && !player.threats?.some(threat => threat.distance <= 12)) {
        const cover = await action('get_blocks', { center: here, size: [9, 9, 9], format: 'json' });
        const shelter = cover && !cover.stats?.unloadedChunks && shelterExitBeside(cover.cells, here);
        const mat = shelter && cover.cells.filter(cell => cell.b === MAT)
          .map(({ x, y, z }) => [x, y, z]).find(pos => Math.abs(pos[1] - here[1]) <= 1
            && Math.hypot(pos[0] - here[0], pos[2] - here[2]) <= 3
            && shelterExitBeside(cover.cells, pos)?.door.join() === shelter.door.join());
        const stocked = dogMealCount(await action('get_inventory')) > 0;
        if (stocked && (shelter || parkCompanion) && (await doPark(mat || undefined) || (mat && await doPark()))) {
          parkedScout = { breadcrumbs: [shelter?.entrance ?? here], turnsLeft: 32,
            shelter: shelter && { ...shelter, inside: here } };
          if (shelter && !await leaveShelter(action, shelter)) {
            assert.ok(await doRecall(), 'Portal scout could neither leave camp nor recall Mushroom');
            parkedScout = null;
          }
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_park_companion',
            dog: companionUuid, anchor: here }));
          continue;
        }
      }
    } else if (parkedScout) {
      if (player.onGround && !player.inWater && String(parkedScout.breadcrumbs.at(-1)) !== String(here)) {
        parkedScout.breadcrumbs.push(here);
      }
      if (--parkedScout.turnsLeft <= 0) {
        await retraceToParkedCompanion(undefined);
        continue;
      }
    }
    const stock = await action('get_inventory');
    if (dog && !parkedScout && !dogMealCount(stock) && player.food <= 16 && player.gameTime >= nextProvisionsCheck
        && player.onGround && !player.inWater && player.timeOfDay < 10_500 && player.health >= 14
        && !player.threats?.some(threat => threat.distance <= 12)) {
      nextProvisionsCheck = player.gameTime + 600;
      if (await forageExpeditionMeal(action, { nearbyCompanion: companionUuid })) {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_packed_meal',
          dog: companionUuid, from: here }));
      }
      continue;
    }
    const budget = count(stock, OBSIDIAN);
    const area = await action('get_blocks', { center: here, size: [19, 13, 19], format: 'json' });
    const frame = findPortalFrame(area.cells, player.position, budget);
    let lighter = ignition(stock);
    if (frame && (frame.lit || lighter || (count(stock, FLINT) && count(stock, INGOT)))) {
      if (parkedScout) {
        await retraceToParkedCompanion(frame.landing);
        continue;
      }
      if (frame.lit || lighter) return { frame, lighter };
      await craft(STEEL, 1);
      assert.ok(count(await action('get_inventory'), STEEL), 'Flint and steel did not arrive in the inventory');
      return { frame, lighter: STEEL };
    }

    if (player.onGround && !player.inWater && player.health >= 14 && !area.stats?.unloadedChunks
        && !player.threats?.some(threat => threat.distance <= 12)) {
      const exit = shelterExitBeside(area.cells, here);
      if (exit && !triedShelterDoors.has(String(exit.door))) {
        triedShelterDoors.add(String(exit.door));
        if (dog?.sleeping) dog = await wakeQuarryCompanion(action, companionUuid, { stayOnLanding: true }) ?? dog;
        if (dog?.sitting && !dog.sleeping) await recallNearbySeatedCompanion(action, companionUuid);
        if (await leaveShelter(action, exit)) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_exit_shelter',
            door: exit.door, landing: exit.entrance }));
          continue;
        }
      }
    }

    const nearObsidian = area.cells.filter(cell => cell.b === OBSIDIAN).map(({ x, y, z }) => [x, y, z]);
    const chest = area.cells.filter(cell => cell.b === 'minecraft:chest')
      .map(({ x, y, z }) => [x, y, z]).filter(pos => !looted.has(String(pos))
        && nearObsidian.some(block => Math.hypot(...block.map((n, axis) => n - pos[axis])) <= 7))
      .sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
    if (chest && distance(chest, player.position) < 3.8) {
      if (await collectPortalLoot(action, chest)) {
        looted.add(String(chest));
        continue;
      }
    }
    const canCast = (lighter || count(stock, INGOT)) && hasPortalCastingSupplies(stock);
    let castingGravel;
    if (!chest && !frame && canCast && player.gameTime >= nextCastingSurvey && player.timeOfDay < 5500
        && player.onGround && !player.inWater && player.health >= 16 && player.food >= 14
        && !player.threats?.some(threat => threat.distance <= 12)
        && area.cells.filter(block => block.b === 'minecraft:lava' && block.y === here[1] - 1).length >= 10) {
      nextCastingSurvey = player.gameTime + 240;
      const survey = await action('get_blocks', { center: [here[0], here[1] + 3, here[2]], size: [29, 11, 29], format: 'json' });
      const site = findPortalCastingSite(survey, player);
      if (site) {
        if (parkedScout) {
          await retraceToParkedCompanion(site.path.at(-1));
          nextCastingSurvey = 0;
          continue;
        }
        const report = (actionName, evidence) => console.log(JSON.stringify({
          at: new Date().toISOString(), action: actionName, evidence,
        }));
        if (!lighter && count(stock, FLINT)) {
          await craft(STEEL, 1);
          lighter = ignition(await action('get_inventory'));
        }
        if (!lighter) {
          if (await mineVisible(action, camp?.bed ?? here, mined, new Set([GRAVEL]), new Set([FLINT]))) {
            nextCastingSurvey = 0;
            continue;
          }
          const gravel = await action('scan_blocks', { blocks: [GRAVEL], radius: 16, max: 24 });
          castingGravel = gravel?.matches.flatMap(match => match.positions)
            .filter(pos => !mined.has(String(pos)) && Math.abs(pos[1] - here[1]) <= 3)
            .sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
        } else {
          report('portal_pool_site', { origin: site.origin, sources: site.sources.length });
        }
        if (lighter && await castPortalOnDryBank(action, site, { companionUuid, report })) {
          const volume = await action('get_blocks', { center: site.origin, size: [19, 13, 19], format: 'json' });
          const cast = volume?.cells && findPortalFrame(volume.cells, (await action('observe')).position);
          assert.ok(cast, 'The cast obsidian does not have a usable dry approach');
          return { frame: cast, lighter };
        }
      }
    }
    if (escortedPortalTarget && distance(escortedPortalTarget, player.position) < 3) {
      escortedPortalTarget = undefined;
    }
    let destination = chest ?? castingGravel ?? escortedPortalTarget ?? scentDestination;
    if (!destination && frame && !lighter && count(stock, INGOT)) {
      if (await mineVisible(action, camp?.bed ?? here, mined, new Set([GRAVEL]), new Set([FLINT]))) continue;
      const gravel = await action('scan_blocks', { blocks: ['gravel'], radius: 16, max: 24 });
      destination = gravel?.matches.flatMap(match => match.positions)
        .filter(pos => !mined.has(String(pos)) && Math.abs(pos[1] - here[1]) <= 3)
        .sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
    }
    let waterHorizon;
    if (!destination) {
      const radius = 32;
      const scan = await action('scan_blocks', { blocks: [OBSIDIAN], center: here, radius, max: 64 });
      const obsidian = (scan?.matches ?? []).flatMap(match => match.positions);
      destination = obsidian.filter(pos => {
        const heightDifference = Math.abs(pos[1] - here[1]);
        // An upright frame on another terrace gives the scout a destination.
        const upright = heightDifference <= 24 && obsidian.some(([x, y, z]) =>
          x === pos[0] && z === pos[2] && y !== pos[1] && Math.abs(y - pos[1]) <= 4);
        return (heightDifference <= 5 || upright)
          && !skippedRuins.some(skip => Math.hypot(skip[0] - pos[0], skip[2] - pos[2]) < 8);
      }).sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
      if (destination && distance(destination, player.position) < 5) {
        skippedRuins.push(destination);
        destination = undefined;
      }
      if (!destination && dog && here[1] >= 63 && here[1] <= 84) {
        // Exclude deep aquifers from the capped water scan while looking inland.
        const center = [here[0], here[1] + radius - SHORE_DEPTH, here[2]];
        const water = await action('scan_blocks', { blocks: ['minecraft:water'], center, radius, max: 64 });
        waterHorizon = water?.matches?.flatMap(match => match.positions);
      }
    }
    if (!destination && canCast && player.gameTime >= nextLavaScout && player.onGround && !player.inWater) {
      nextLavaScout = player.gameTime + 240;
      const radius = 28;
      const center = [here[0], here[1] + radius - 4, here[2]];
      const scan = await action('scan_blocks', { blocks: ['minecraft:lava'], center, radius, max: 96 });
      const surface = scan?.matches.flatMap(match => match.positions)
        .filter(pos => Math.abs(pos[1] - here[1]) <= 3 && distance(pos, player.position) >= 10);
      if (surface?.length >= 10) {
        // The sighting is a bearing only. stepOut still chooses dry footing.
        destination = surface.sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_pool_scout',
          from: here, bearing: destination }));
      }
    }
    visited.push(here);
    if (!destination) {
      sectorStart ??= here;
      const distanceFromStart = Math.hypot(here[0] - sectorStart[0], here[2] - sectorStart[2]);
      if (distanceFromStart >= mostDistant + 4) {
        mostDistant = distanceFromStart;
        stagnant = 0;
      } else if (++stagnant >= 14) {
        explorationSector++;
        sectorStart = here;
        mostDistant = 0;
        stagnant = 0;
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_turn',
          from: here, explorationSector }));
      }
    }
    const options = dog && !parkedScout ? {
      volume: area,
      stayNear: { pos: dog.pos, distance: scentDestination ? 16 : 10, avoidWaterShortcut: true },
      // Keep room to follow on land until there is an observed ruin to approach.
      preferInland: !destination,
      waterHorizon,
      explorationSector,
    } : { volume: area, explorationSector };
    const ground = destination?.[1] > here[1] + 5 ? 'uphill'
      : destination?.[1] < here[1] - 5 ? 'elevation' : undefined;
    const moved = await stepOut(action, player, visited, destination, ground, rejectedSteps,
      !destination ? chooseRoute : undefined, undefined, dog && !parkedScout ? 24 : undefined, options);
    if (!moved && dog && !parkedScout && here[1] - Math.floor(dog.pos[1]) >= 2) {
      const bankKey = `${here}:${dog.pos.map(Math.floor)}`;
      if (!triedCompanionLedges.has(bankKey)) {
        triedCompanionLedges.add(bankKey);
        if (await joinCompanionOnForagingFooting(action, player, dog, { maxDrop: 3 })) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_join_lower_footing',
            from: here, dog: dog.uuid }));
          continue;
        }
      }
    }
    if (!moved && dog?.distance <= 4.5 && !parkedScout && Math.abs(dog.pos[1] - player.position.y) <= 1
        && player.health >= 14 && !area.stats?.unloadedChunks && !player.threats?.some(threat => threat.distance <= 12)) {
      const ledge = String(here);
      if (!surveyedLedges.has(ledge)) {
        surveyedLedges.add(ledge);
        const volume = await action('get_blocks', { center: here, size: [19, 19, 19], format: 'json' });
        const exit = volume?.cells && !volume.stats?.unloadedChunks
          && scoutingStairExit(volume.cells, here, rejectedClimbs, dog.pos);
        if (exit && await cutPortalScoutStairs(action, exit, here, dog.uuid, rejectedClimbs)) continue;
      }
    }
    if (!moved && destination) {
      if (destination === escortedPortalTarget) escortedPortalTarget = undefined;
      if (chest) looted.add(String(chest));
      else if (destination !== scentDestination) skippedRuins.push(destination);
    } else if (dog && !parkedScout && moved && !destination) {
      scoutStart = here;
    }
  }
  if (parkedScout) await retraceToParkedCompanion(undefined).catch(() => {});
  throw new Error('No repairable portal, reachable chest and ignition were earned during the Overworld search');
}

async function cutPortalScoutStairs(action, stairs, start, uuid, rejectedClimbs) {
  let expected = start;
  for (const { landing } of stairs) {
    const player = await action('observe');
    if (!player?.onGround || player.health < 14 || String(feet(player)) !== String(expected)
        || player.threats?.some(threat => threat.distance <= 12)) break;
    const nearby = await action('get_entities', { type: DOG, radius: 6 });
    let dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health >= 9);
    if (dog && (dog.distance > 4.5 || Math.abs(dog.pos[1] - player.position.y) > 2)
        && await waitForForagingCompanion(action, player, dog, 4.5, { arrivalHeight: 2 })) {
      const together = await action('get_entities', { type: DOG, radius: 6 });
      dog = together?.entities.find(entity => entity.uuid === uuid && entity.health >= 9);
    }
    if (!dog || dog.distance > 4.5 || Math.abs(dog.pos[1] - player.position.y) > 2) break;
    if (!await cutScoutingFoothold(action, player, { anchor: landing, landing,
      allowCeiling: true, rejectedClimbs, protectedDog: dog.pos })) break;
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_cut_stair',
      from: expected, landing, dog: uuid }));
    expected = landing;
  }
  return expected !== start;
}

async function waitFor(action, predicate, description) {
  for (let check = 0; check < 100; check++) {
    const player = await action('observe');
    if (player?.inWorld && await predicate(player)) return player;
    await setTimeout(250);
  }
  throw new Error(description);
}

export async function withCompanion(action, dimension, uuid) {
  return waitFor(action, async player => {
    if (player.dimension !== dimension) return false;
    const dogs = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 24 });
    return dogs?.entities.some(dog => dog.uuid === uuid && dog.health > 0);
  }, `The player and original living Mushroom did not arrive together in ${dimension}`);
}

async function walk(action, pos) {
  const walk = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 90 });
  assert.ok(walk?.arrived, `Could not safely walk to ${pos}: ${walk?.reason ?? 'interrupted'}`);
}

async function walkToPortalLanding(action, pos) {
  await walk(action, pos);
  if (await settleOnDryStep(action, pos, setTimeout, true)) return;

  // The walker can report horizontal arrival while the player still has momentum.
  const [x, y, z] = pos;
  const terrain = await action('get_blocks', { center: pos, size: [1, 3, 1], format: 'json' });
  const blockAt = height => terrain?.cells?.find(cell => cell.x === x && cell.y === height && cell.z === z)?.b;
  const gap = height => !blockAt(height) || AIR.test(blockAt(height));
  if (terrain?.cells && !terrain.stats?.unloadedChunks && hasDrySupport(blockAt(y - 1)) && gap(y) && gap(y + 1)) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const player = await action('observe');
      if (!player?.inWorld || !player.onGround || player.dead || player.inWater || player.onFire || player.health < 8) break;
      const dx = x + 0.5 - player.position.x;
      const dz = z + 0.5 - player.position.z;
      const [px, py, pz] = feet(player);
      if (py !== y || Math.abs(px - x) + Math.abs(pz - z) > 1 || Math.hypot(dx, dz) > 1.25) break;
      await action('move', { forward: true, sneak: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 7 });
      if (await settleOnDryStep(action, pos, setTimeout, true)) return;
    }
  }
  throw new Error(`Could not settle on the dry Nether portal landing at ${pos}`);
}

export async function stageNetherPortal(action, uuid, landing) {
  await walkToPortalLanding(action, landing);
  await waitFor(action, async player => {
    if (player.dimension !== OVERWORLD || !player.onGround || player.inWater || player.onFire
        || player.health < 14 || distance(landing, player.position) > 1.25
        || player.threats?.some(threat => threat.distance <= 12)) return false;
    const dogs = await action('get_entities', { type: DOG, radius: 6 });
    const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health >= 9 && entity.distance <= 6
      && entity.sitting === false && entity.sleeping === false);
    return dog && await companionWaterAtFeet(action, dog.pos) === false;
  }, 'The player and original Mushroom could not safely wait at the dry portal site');
}

export async function netherRoundTrip(action, uuid, hold, prepare, startDimension = OVERWORLD, workInNether) {
  let entrance;
  if (startDimension === OVERWORLD) {
    await withCompanion(action, OVERWORLD, uuid);
    const { frame, lighter } = await prepare();
    await walkToPortalLanding(action, frame.landing);
    if (frame.missing.length) {
      await hold(action, OBSIDIAN);
      for (const pos of frame.missing) {
        const result = await action('place_block', { pos });
        assert.equal(result?.blockAtPos, OBSIDIAN, `Could not repair the portal frame at ${pos}`);
      }
    }
    if (!frame.lit) {
      assert.ok(lighter, 'The expedition has no ignition for the repaired portal');
      await hold(action, lighter);
      await action('interact_block', { pos: atOffset(frame.opening, frame.axis, 0, -1), face: 'up' });
      await waitFor(action, async () => {
        const lit = await action('get_blocks', { center: frame.opening, size: [1, 1, 1], format: 'json' });
        return lit?.cells.some(cell => cell.b === PORTAL);
      }, 'The obsidian frame did not light as a native Nether portal');
    }
    entrance = frame.opening;
  }
  // The native bridge classifies even unprovoked zombified piglins as hostile.
  // Keep automatic attacks quiet until the original dog is home with the player.
  const { autoDefend, chargeRanged } = await action('set_reflexes');
  await action('set_reflexes', { autoDefend: false, chargeRanged: false });
  if (entrance) await walk(action, entrance);
  const arrived = await withCompanion(action, NETHER, uuid);
  const exit = await nearbyFrame(action, arrived);
  assert.ok(exit?.lit, 'Could not find the return portal with a dry landing');
  await walkToPortalLanding(action, exit.landing);
  const { gameTime } = await action('observe');
  await waitFor(action, player => player.dimension === NETHER && player.gameTime >= gameTime + 320,
    'The Nether portal cooldown did not clear on dry ground');
  if (workInNether) {
    await workInNether(exit);
    await walkToPortalLanding(action, exit.landing);
  }
  await walk(action, exit.opening);
  await withCompanion(action, OVERWORLD, uuid);
  await action('set_reflexes', { autoDefend, chargeRanged });
}

import { companionPrerequisiteError } from './expedition-invariants.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { blocksFireball } from './expedition-blaze-rods.mjs';
import { portalScoutGoals } from './expedition-coach.mjs';
import { createScoutingBearing, dryStepKey, dryWaypoint, hasDrySupport, scoutingStairExit, SHORE_DEPTH } from './expedition-navigation.mjs';
import { breakVisible, canRecoverDaylightFood, companionWaterAtFeet, cutScoutingFoothold, descendExpeditionCanopy, dogMealCount, eatExpeditionMeal, expeditionPlayerMeal,
  feedFieldCompanion, forageExpeditionMeal,
  isBedtime, joinCompanionOnForagingFooting, lightOverworldShelter, mineVisible, recoverUnderCover, recycleGravelForFlint, regroupExpeditionCompanion, retreatFromNearbyMob,
  settleOnDryStep, shelterUnderRangedFire, sleepOnOverworldRoute, stepOut, usablePortalPickaxe,
  waitForDaylightRecovery, waitForForagingCompanion } from './expedition-home.mjs';
import { askCompanionToStay, packFieldBed, prepareShelteredCampMat, recallNearbySeatedCompanion, wakeQuarryCompanion } from './expedition-gear.mjs';
import { enterShelter, findShelteredBed, leaveShelter, shelterExitBeside } from './expedition-shelter.mjs';
import { castPortalOnDryBank, hasPortalCastingSupplies } from './expedition-portal-cast.mjs';
import { findPortalCastingSite, refreshCastingIntakes } from './expedition-portal-site.mjs';
import { withScentTargets } from './expedition-scent-follow.mjs';

const OBSIDIAN = 'minecraft:obsidian';
const PORTAL = 'minecraft:nether_portal';
const FLINT = 'minecraft:flint';
const STEEL = 'minecraft:flint_and_steel';
const FIRE_CHARGE = 'minecraft:fire_charge';
const INGOT = 'minecraft:iron_ingot';
const NUGGET = 'minecraft:iron_nugget';
const GRAVEL = 'minecraft:gravel';
const GRAVEL_DROPS = new Set([FLINT, GRAVEL]);
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const LAVA_STANDOFF = 5;
const FIRE = /^minecraft:(soul_)?fire$/;
const AIR = /^(?:minecraft:)?(?:air|cave_air|void_air)$/;
const PORTAL_CLEARABLE = /^minecraft:(?:netherrack|magma_block|cobblestone|mossy_cobblestone|stone(?:_bricks|_brick_stairs|_brick_slab|_brick_wall)?|(?:cracked_|mossy_|chiseled_)?stone_bricks|blackstone|polished_blackstone(?:_bricks)?|gilded_blackstone|dirt|coarse_dirt|grass_block|podzol|mycelium|sand|red_sand|sandstone|gravel|tuff|andesite|diorite|granite|deepslate|cobbled_deepslate|iron_bars|gold_block|[a-z_]+_leaves|vine|glow_lichen|fire|snow|short_grass|tall_grass|fern|large_fern|dead_bush|short_dry_grass|tall_dry_grass|bush|wildflowers|leaf_litter)$/;
const CASTING_FILL_BLOCKS = new Set(['minecraft:dirt', 'minecraft:grass_block', 'minecraft:coarse_dirt', 'minecraft:stone', 'minecraft:cobblestone']);
const ARCHER = /^minecraft:(?:skeleton|stray|bogged|parched|pillager)$/;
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

export function findPortalFrame(cells, player, spareObsidian = 0, { allowClearable = false, ghasts = [], nether = false } = {}) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = pos => blocks.get(pos.join(','));
  const air = pos => at(pos) === undefined || AIR.test(at(pos));
  const clearable = pos => air(pos) || (allowClearable && PORTAL_CLEARABLE.test(at(pos)));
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
          if (missing.length > spareObsidian || missing.some(pos => !clearable(pos))) continue;
          const room = interior.map(([u, v]) => atOffset(origin, axis, u, v));
          const lit = room.every(pos => at(pos) === PORTAL);
          if (!lit && !room.every(clearable)) continue;
          const clear = lit ? [] : [...missing, ...room].filter(pos => !air(pos));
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
                if (clear.some(pos => distance(pos, repairEye) > 4.5)) continue;
                found.push({ opening, axis, missing, lit, landing, ...(clear.length ? { clear } : {}) });
                break;
              }
            }
          }
        }
      }
    }
  }
  // 2SSOV2: wait out the cooldown behind the frame when the nearest bank is in the open.
  const cover = new Set(obsidian.map(({ x, y, z }) => String([x, y, z])));
  // A Nether lava source above a flat bank can spread seven steps during the wait.
  const lava = nether ? cells.filter(c => c.b === 'minecraft:lava') : [];
  const inFlow = ([x, y, z]) => lava.some(c => c.y >= y && Math.abs(c.x - x) + Math.abs(c.z - z) <= 7);
  const exposed = ([x, y, z]) => ghasts.some(pos => !blocksFireball(cover, pos, [x + 0.5, y, z + 0.5]));
  return found.sort((a, b) => Number(b.lit) - Number(a.lit)
    || (a.clear?.length ?? 0) - (b.clear?.length ?? 0)
    || a.missing.length - b.missing.length
    || Number(inFlow(a.landing)) - Number(inFlow(b.landing))
    || Number(exposed(a.landing)) - Number(exposed(b.landing))
    || distance(a.landing, player) - distance(b.landing, player))[0];
}

async function waitForPortalLanding(action, dimension, failure) {
  let landing;
  let partialViews = 0;
  // The client can see the player and Mushroom in the new dimension before it receives the portal blocks.
  await waitFor(action, async player => {
    if (player.dimension !== dimension || player.dead) return false;
    const area = await action('get_blocks', { center: feet(player), size: [19, 13, 19], format: 'json' });
    if (!area?.cells?.some(cell => cell.b === PORTAL)) return false;
    // zmi6U0: the frame arrived before the opposite bank and its lavafall.
    const nether = dimension === NETHER;
    if (nether && area.stats?.emptySectionsSkipped && partialViews++ < 6) return false;
    const sky = nether && await action('get_entities', { type: 'minecraft:ghast', radius: 64 });
    const ghasts = sky?.entities?.filter(entity => entity.type === 'minecraft:ghast' && entity.pos).map(entity => entity.pos);
    landing = findPortalFrame(area.cells, player.position, 0, { ghasts, nether });
    return landing?.lit;
  }, failure);
  return landing;
}

export function collectPortalLoot(action, pos) {
  return withScentTargets([], async () => {
    if (!await action('look', { at: pos })) return false;
    const player = await action('observe');
    if (String(player?.crosshair?.pos) !== String(pos) || player.crosshair.block !== 'minecraft:chest') return false;
    const opened = await action('interact_block', { pos });
    if (opened?.screenOpened !== 'ContainerScreen') return false;
    try {
      for (const item of [OBSIDIAN, STEEL, FIRE_CHARGE, FLINT, INGOT, NUGGET]) {
        const view = await action('get_container');
        if (view?.slots.some(slot => slot.section === 'container' && slot.id === item)) {
          await action('transfer_items', { to: 'player', item });
        }
      }
    } finally {
      await action('stop', { closeScreen: true });
    }
    return true;
  });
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

async function completePortalCast(action, site, lighter, { companionUuid, onCastingPrepared, resume }) {
  const report = (name, evidence) => console.log(JSON.stringify({ at: new Date().toISOString(), action: name, evidence }));
  const onPrepared = onCastingPrepared && ((prepared, visitCamp) =>
    onCastingPrepared({ site: { origin: site.origin, front: site.front }, prepared }, visitCamp));
  if (!await castPortalOnDryBank(action, site, { companionUuid, report, resume, onPrepared })) return null;
  const terrain = await action('get_blocks', { center: site.origin, size: [19, 13, 19], format: 'json' });
  const frame = terrain?.cells && findPortalFrame(terrain.cells, (await action('observe')).position);
  assert.ok(frame, 'The cast obsidian does not have a usable dry approach');
  return { frame, lighter };
}

async function approachFieldSheep(action, here, companionUuid, visited, rejectedSteps) {
  const player = await action('observe');
  if (!player?.onGround || player.inWater || player.onFire || player.health < 16 || player.timeOfDay >= 9_800
      || player.threats?.some(threat => threat.distance <= 12)) return false;
  const nearby = await action('get_entities', { type: 'minecraft:sheep', radius: 16 });
  const sheep = nearby?.entities.find(animal => animal.distance > 5 && Math.abs(animal.pos[1] - player.position.y) <= 2);
  if (!sheep) return false;
  const companions = await action('get_entities', { type: DOG, radius: 8 });
  const dog = companions?.entities.find(entity => entity.uuid === companionUuid && entity.health >= 9
    && !entity.recentlyHurt && Math.abs(entity.pos[1] - player.position.y) <= 3);
  if (!dog) return false;
  visited.push(here);
  return stepOut(action, player, visited, sheep.pos, 'surface', rejectedSteps,
    undefined, undefined, 24, { stayNear: { pos: dog.pos, distance: 8, avoidWaterShortcut: true } });
}

function canDoPortalFieldTask(player) {
  return player?.inWorld && !player.dead && player.dimension === OVERWORLD && player.onGround
    && !player.inWater && !player.onFire && !player.screen && player.health >= 14 && player.timeOfDay < 9_800
    && !player.threats?.some(threat => threat.distance <= 12);
}

async function enterFieldBedShelter(action, site, companionUuid) {
  const inside = async () => {
    const [x, y, z] = site.door;
    const dx = site.inside[0] - x;
    const dz = site.inside[2] - z;
    for (let check = 0; check < 4; check++) {
      const pack = await action('get_entities', { type: DOG, radius: 6 });
      if (pack?.entities.some(dog => dog.uuid === companionUuid && dog.health > 0 && !dog.recentlyHurt
          && Math.abs(dog.pos[1] - y) <= 1.5
          && (dog.pos[0] - x - 0.5) * dx + (dog.pos[2] - z - 0.5) * dz >= 0.6)) return true;
      await setTimeout(250);
    }
    return false;
  };
  if (await enterShelter(action, site, { beforeClosing: inside })) return true;
  const owner = await action('observe');
  if (owner?.position && distance(site.inside, owner.position) <= 1.5) await leaveShelter(action, site);
  return false;
}

export function prepareNetherPortal(action, craft, camp, options) {
  return withScentTargets(['structure.mushroom_yorkie.ruined_portal'], () =>
    surveyAndPrepareNetherPortal(action, craft, camp, options));
}

async function surveyAndPrepareNetherPortal(action, craft, camp, {
  companionUuid, chooseRoute, parkCompanion, recallCompanion, readPortalScent, rememberedScent, ruinOnly = false,
  preferNaturalCasting = false, casting, onCastingPrepared, portalCoach, coachHandoff, onScoutReplan, fieldShelter = false,
} = {}) {
  if (casting) {
    const { site, prepared } = casting;
    assert.ok(!ruinOnly && Array.isArray(site?.origin) && site.origin.length === 3 && site.origin.every(Number.isInteger)
      && Array.isArray(site.front) && site.front.length === 2 && site.front.every(Number.isInteger)
      && Math.abs(site.front[0]) + Math.abs(site.front[1]) === 1, 'Invalid saved casting site');
    const lighter = ignition(await action('get_inventory'));
    assert.ok(lighter, 'Could not find the ignition tool for the saved portal mold');
    const [x, y, z] = site.origin;
    const terrain = await action('get_blocks', { center: [x, y + 2, z], size: [33, 13, 33], format: 'json' });
    const bank = refreshCastingIntakes(terrain, site, prepared?.remaining);
    assert.ok(bank, 'Could not verify enough lava routes for the saved portal mold');
    const result = await completePortalCast(action, bank, lighter, { companionUuid, onCastingPrepared, resume: prepared });
    assert.ok(result, 'The saved portal mold could not resume with Mushroom at the casting camp');
    return result;
  }
  let rulesPreferNaturalCasting = preferNaturalCasting;
  const visited = [];
  const rejectedSteps = new Set();
  const retreatSteps = new Set();
  const looted = new Set();
  const mined = new Set();
  let nextDaylightShelter = 0;
  const triedShelterDoors = new Set();
  const triedCompanionLedges = new Set();
  const rejectedClimbs = new Set();
  const surveyedLedges = new Set();
  const skippedRuins = [];
  let nextSleepCheck = 0;
  let nextBedCheck = 0;
  let bedDetourSteps = 0;
  let nextBedShelterCheck = 0;
  let fieldBedApproach;
  let occupiedFieldShelter;
  const skippedFieldBeds = new Set();
  let activeAdvice;
  let routeAdvice;
  let missedBedPlans = 0;
  let daylightWaits = 0;
  let currentNightEnds = 0;
  let reviewDeparture = true;
  let nextProvisionsCheck = 0;
  let nextCareDawn = 0;
  const careSteps = new Set();
  let nextCastingSurvey = 0;
  let nextLavaScout = 0;
  let nextDugoutCheck = 0;
  let lastCompanion;
  let scoutStart;
  const bearing = createScoutingBearing();
  let terrainRegroups = 0;
  let parkedScout = null;
  let escortedPortalTarget;
  const doPark = parkCompanion ?? (mat => askCompanionToStay(action, companionUuid, { mat }));
  const doRecall = recallCompanion ?? (() => recallNearbySeatedCompanion(action, companionUuid,
    { approach: Boolean(parkedScout?.shelter) }));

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
    if (!await doRecall()) {
      throw await companionPrerequisiteError(companionUuid,
        'Portal scout could not verify that the original Mushroom left his stay',
        ['M1-exists', 'M2-identity', 'M7-stay']);
    }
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
      if ((!dog || dog.distance > 8 || Math.abs(dog.pos[1] - owner.position.y) > 3)
          && !await waitForForagingCompanion(action, owner, dog, 8, { arrivalHeight: 3 })) {
        throw await companionPrerequisiteError(companionUuid, 'The original Mushroom could not follow the verified camp trail',
          ['M1-exists', 'M2-identity', 'M3-follow', 'M5-stuck']);
      }
    }
    escortedPortalTarget = foundTarget;
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_escort',
      dog: companionUuid, trail: breadcrumbs, site: foundTarget }));
  };

  const finishRoute = async (route, site, player) => {
    if (!routeAdvice) return;
    const advice = routeAdvice;
    routeAdvice = undefined;
    const evidence = { from: advice.from, tick: player?.gameTime, ...(site && { site }) };
    await portalCoach.outcome(advice, !site ? 'route-target-unverified'
      : route === advice.goal ? 'route-target-verified' : 'different-route-verified', evidence);
  };

  const expireFieldAdvice = async player => {
    if (!activeAdvice || player.gameTime - activeAdvice.selectedTick < 1_200) return;
    await portalCoach.outcome(activeAdvice, 'no-safe-task-boundary', { from: feet(player), tick: player.gameTime });
    activeAdvice = undefined;
  };

  const considerScoutAdvice = async (player, dog, review, attempt, { waitingForDaylight = false } = {}) => {
    if (activeAdvice || routeAdvice || !portalCoach?.shouldConsider(player.gameTime, review)
        || !player.onGround || player.inWater || player.onFire || player.health < 14 && !canRecoverDaylightFood(player)
        || player.threats?.some(threat => threat.distance <= 12)) return false;
    const here = feet(player);
    reviewDeparture = false;
    const stock = await action('get_inventory');
    const daylightRecovery = player.health < 14 && canRecoverDaylightFood(player);
    const availableGoals = daylightRecovery
      ? { 'gather-food': portalScoutGoals['gather-food'], continue: portalScoutGoals.continue }
      : { ...portalScoutGoals };
    if (ruinOnly) delete availableGoals['search-lava'];
    if (waitingForDaylight) {
      if (portalCoach.ready) return true;
      delete availableGoals['gather-food'];
      delete availableGoals['prepare-bed'];
    }
    const advice = await portalCoach.consider({
      review, scope: 'portal-scout', dimension: player.dimension,
      tick: player.gameTime, clock: player.timeOfDay, health: player.health, hunger: player.food,
      position: here, campBed: camp?.bed, daylightWaits, scoutingTurns: attempt,
      dog: { distance: Math.round(dog.distance), health: dog.health },
      inventory: (stock?.slots ?? []).map(({ id, count }) => ({ id, count })),
      currentObjective: preferNaturalCasting ? 'Find a surface lava pool in daylight' : 'Find a repairable ruined portal',
    }, availableGoals);
    if (advice && !Object.hasOwn(availableGoals, advice.goal)) {
      await portalCoach.outcome(advice, 'unsuitable-at-boundary', { from: here, tick: player.gameTime,
        blocked_by: 'availableGoals' });
    } else if (advice?.goal === 'search-lava' || advice?.goal === 'search-ruins') {
      preferNaturalCasting = advice.goal === 'search-lava';
      routeAdvice = { ...advice, from: here, startedTick: player.gameTime };
      await portalCoach.accepted?.(advice, { from: here, tick: player.gameTime });
      await portalCoach.attempted?.(advice, { from: here, tick: player.gameTime });
    } else if (advice?.goal === 'continue') {
      await portalCoach.outcome(advice, 'continued', {});
    } else if (advice) {
      activeAdvice = { ...advice, attempts: 0, selectedTick: player.gameTime };
      if (advice.goal === 'prepare-bed') nextBedCheck = 0;
    }
    return Boolean(activeAdvice || routeAdvice);
  };

  let gravelReuses = 0;
  const gatherIgnitionFlint = async (player, stock, area, dog) => {
    const here = feet(player);
    if (gravelReuses < 24 && count(stock, GRAVEL) && !count(stock, FLINT) && player.onGround
        && !player.inWater && !player.onFire && player.health >= 14 && !area.stats?.unloadedChunks
        && !player.threats?.some(threat => threat.distance <= 12)) {
      const avoid = dog ? [dog.pos.map(Math.floor)] : [];
      for (const { x, y, z, b } of area.cells) {
        if (Math.abs(y - here[1]) > 3 || !/:(?:water|lava|fire|soul_fire)$/.test(b)) continue;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) avoid.push([x + dx, y, z + dz]);
        }
      }
      gravelReuses++;
      if (await recycleGravelForFlint(action, stock, avoid)) return true;
    }
    return mineVisible(action, camp?.bed ?? here, mined, new Set([GRAVEL]), GRAVEL_DROPS);
  };
  const firstSearchLimit = ruinOnly ? 48 : 240;
  const searchLimit = !ruinOnly && onScoutReplan ? firstSearchLimit * 2 : firstSearchLimit;
  for (let attempt = 0; attempt < searchLimit; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead, 'Ruined portal scouting became unsafe');
    const here = feet(player);
    if (attempt === firstSearchLimit) {
      await finishRoute(null, null, player);
      if (activeAdvice) {
        await portalCoach.outcome(activeAdvice, 'search-replanned', { from: here, tick: player.gameTime });
        activeAdvice = undefined;
      }
      if (parkedScout) await retraceToParkedCompanion(undefined);
      preferNaturalCasting = !preferNaturalCasting;
      rulesPreferNaturalCasting = preferNaturalCasting;
      bearing.turn();
      const current = await action('observe');
      assert.ok(current?.inWorld && !current.dead && current.dimension === OVERWORLD, 'Portal scout could not resume in the Overworld');
      const strategy = preferNaturalCasting ? 'search-lava' : 'search-ruins';
      await onScoutReplan({ from: feet(current), tick: current.gameTime, strategy, explorationSector: bearing.sector });
      continue;
    }
    await expireFieldAdvice(player);
    const lastScoutStart = scoutStart;
    scoutStart = undefined;
    const underArrows = player.threats?.some(threat => threat.distance <= 14 && ARCHER.test(threat.type));
    const closePursuer = player.threats?.some(threat => threat.distance <= 5 && !ARCHER.test(threat.type));
    if (player.dimension === OVERWORLD && player.timeOfDay >= 12_542 && player.timeOfDay < 23_460
        && player.health <= 12 && player.onGround && !player.inWater && !player.onFire
        && underArrows && !closePursuer && player.gameTime >= nextDugoutCheck) {
      nextDugoutCheck = player.gameTime + 200;
      const report = message => console.log(JSON.stringify({ at: new Date().toISOString(),
        action: 'portal_scout_took_cover', position: here, health: player.health, message }));
      await shelterUnderRangedFire(action, player, { report, allowNearbySite: true });
      continue;
    }
    if (player.health < 8 && await recoverUnderCover(action, player)) continue;
    if (await retreatFromNearbyMob(action, player, visited, retreatSteps)) continue;
    assert.ok(player.health >= 8, 'Ruined portal scouting became unsafe');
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
      if (dog?.sitting === true && dog.sleeping === false) {
        if (dog.distance <= 4 && await recallNearbySeatedCompanion(action, companionUuid)) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_recalled_seated_companion',
            dog: companionUuid, from: here }));
          continue;
        }
        if (player.onGround && !player.inWater && !player.onFire && player.health >= 14
            && !player.threats?.some(threat => threat.distance <= 8)) {
          const volume = await action('get_blocks', { center: here, size: [23, 15, 23], format: 'json' });
          if (volume?.cells && !volume.stats?.unloadedChunks) {
            visited.push(here);
            const stayNear = { pos: dog.pos, distance: Math.max(4, dog.distance), avoidWaterShortcut: true };
            if (await stepOut(action, player, visited, dog.pos, 'surface', rejectedSteps, undefined, undefined,
              24, { volume, stayNear })) continue;
            const shelter = shelterExitBeside(volume.cells, here);
            if (shelter && !triedShelterDoors.has(String(shelter.door))) {
              triedShelterDoors.add(String(shelter.door));
              if (await leaveShelter(action, shelter)) continue;
            }
          }
        }
        throw new Error('Could not safely reach and recall the seated dog before portal scouting');
      }
      if (dog?.health >= 9 && dog.distance > 3.5 && dog.distance <= 18 && !dog.sitting && !dog.sleeping
          && Math.abs(dog.pos[1] - player.position.y) <= 3
          && player.onGround && !player.inWater && !player.onFire && player.health >= 14
          && !player.threats?.some(threat => threat.distance <= 8)
          && await readPortalScent?.() && await companionWaterAtFeet(action, dog.pos) === false) {
        const toward = dog.pos.map(Math.floor);
        visited.push(here);
        const stayNear = { pos: dog.pos, distance: 18, avoidWaterShortcut: true };
        if (await stepOut(action, player, visited, toward, 'surface', rejectedSteps,
          undefined, undefined, 24, { stayNear })) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_followed_ruin_scent',
            dog: dog.uuid, from: here, toward }));
          continue;
        }
      }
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
        const { outcome: care, from } = await feedFieldCompanion(action, dog);
        if (care === 'fed') {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_fed_companion',
            dog: dog.uuid, from }));
          careSteps.clear();
          continue;
        }
        const after = await action('observe');
        if (!after?.inWorld || after.dead) continue;
        const nearby = await action('get_entities', { type: DOG, radius: 24 });
        const original = nearby?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0);
        const danger = after.threats?.some(threat => threat.distance <= 8);
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_regroup_for_care',
          dog: companionUuid, from: feet(after), reason: care, tick: after.gameTime, danger }));
        if (danger && original && !original.recentlyHurt && after.timeOfDay >= 12_000
            && after.gameTime >= nextCareDawn) {
          nextCareDawn = after.gameTime + 24_000 - after.timeOfDay;
          await waitForDaylightRecovery(action, original.pos.map(Math.floor), undefined, {
            resumeEarly: async current => {
              if (!current.threats?.some(threat => threat.distance <= 8)) return true;
              const seen = await action('get_entities', { type: DOG, radius: 24 });
              const injured = seen?.entities.find(entity => entity.uuid === companionUuid);
              return !injured || injured.recentlyHurt;
            },
          });
        } else if (original && after.onGround && !after.inWater && !after.onFire
            && await stepOut(action, after, [feet(after)], original.pos, 'surface',
              careSteps, undefined, undefined, 24, { stayNear: { pos: original.pos, distance: 8, avoidWaterShortcut: true } })) {
          if (careSteps.size > 48) careSteps.clear();
        } else {
          await setTimeout(500);
        }
        continue;
      }
      const adviceEnabled = portalCoach?.isEnabled ? await portalCoach.isEnabled() : Boolean(portalCoach);
      if (!adviceEnabled && portalCoach) {
        if (portalCoach.ready) await portalCoach.consider({ tick: player.gameTime, scope: 'portal-scout', dimension: player.dimension });
        for (const advice of [routeAdvice, activeAdvice].filter(Boolean)) {
          await portalCoach.outcome(advice, 'rules-only', { tick: player.gameTime, from: here });
        }
        routeAdvice = undefined;
        activeAdvice = undefined;
        preferNaturalCasting = rulesPreferNaturalCasting;
      }
      if (routeAdvice && player.gameTime - routeAdvice.startedTick >= 1_200) await finishRoute(null, null, player);
      const review = reviewDeparture ? 'portal scout departure'
        : daylightWaits ? 'time lost waiting on the Overworld route'
          : player.health < 14 && canRecoverDaylightFood(player) ? 'injured scout needs food before field work'
            : terrainRegroups >= 2 || bearing.sector > 0 || bearing.stagnant >= 8 ? 'repeated scouting detours' : '';
      if (adviceEnabled) await considerScoutAdvice(player, dog, review, attempt);
      if (occupiedFieldShelter && player.timeOfDay < 9_800) {
        const site = occupiedFieldShelter;
        occupiedFieldShelter = undefined;
        if (await leaveShelter(action, site)) continue;
      }
      if (fieldShelter && !occupiedFieldShelter && player.timeOfDay >= 9_500 && player.timeOfDay < 17_500
          && player.onGround && !player.inWater && !player.onFire && player.health >= 16 && dog.distance <= 6
          && !player.threats?.some(threat => threat.distance <= 16)) {
        if (!fieldBedApproach && player.gameTime >= nextBedShelterCheck) {
          nextBedShelterCheck = player.gameTime + 600;
          const site = await findShelteredBed(action, player, skippedFieldBeds);
          if (site) fieldBedApproach = { site, steps: 0 };
        }
        if (fieldBedApproach) {
          const { site } = fieldBedApproach;
          if (String(here) === String(site.entrance)) {
            fieldBedApproach = undefined;
            if (await enterFieldBedShelter(action, site, companionUuid)) {
              occupiedFieldShelter = site;
              console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_entered_bed_shelter',
                bed: site.bed, dog: companionUuid }));
              continue;
            }
            skippedFieldBeds.add(String(site.bed));
            continue;
          }
          if (++fieldBedApproach.steps <= 5 && await stepOut(action, player, visited, site.entrance,
            'surface', rejectedSteps, undefined, undefined, 24,
            { stayNear: { pos: dog.pos, distance: 8, avoidWaterShortcut: true } })) continue;
          skippedFieldBeds.add(String(site.bed));
          fieldBedApproach = undefined;
          continue;
        }
      }
      if ((preferNaturalCasting || occupiedFieldShelter || activeAdvice?.goal === 'prepare-bed')
          && player.dimension === OVERWORLD && player.timeOfDay >= 12_000
          && player.gameTime >= nextDaylightShelter && player.onGround && !player.inWater && !player.onFire
          && player.health >= 14 && dog.distance <= 6 && Math.abs(dog.pos[1] - player.position.y) <= 3
          && !dog.recentlyHurt && !player.threats?.some(threat => threat.distance <= 12)) {
        if (player.gameTime >= currentNightEnds) {
          daylightWaits++;
          currentNightEnds = player.gameTime + 24_000 - player.timeOfDay;
        }
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_waiting_for_daylight',
          from: here, dog: companionUuid, gameTime: player.gameTime, daylightWaits }));
        await waitForDaylightRecovery(action, dog.pos.map(Math.floor), undefined, {
          lightShelter: fieldShelter ? async () => {
            const spot = await lightOverworldShelter(action);
            if (spot) console.log(JSON.stringify({ at: new Date().toISOString(),
              action: 'portal_scout_lit_shelter', position: spot }));
            return Boolean(spot);
          } : undefined,
          resumeEarly: async current => {
            const nearby = await action('get_entities', { type: DOG, radius: 24 });
            const seen = nearby?.entities.find(entity => entity.uuid === companionUuid);
            if (portalCoach?.ready || !seen || seen.health < 9 || seen.recentlyHurt || seen.distance > 12
                || Math.abs(seen.pos[1] - current.position.y) > 4) return true;
            if (!portalCoach || (portalCoach.isEnabled && !await portalCoach.isEnabled())) return false;
            await expireFieldAdvice(current);
            if (routeAdvice && current.gameTime - routeAdvice.startedTick >= 1_200) await finishRoute(null, null, current);
            return considerScoutAdvice(current, seen, 'time lost waiting on the Overworld route', attempt,
              { waitingForDaylight: true });
          },
        });
        const afterShelter = await action('observe');
        nextDaylightShelter = portalCoach?.ready ? 0 : afterShelter.gameTime + 160;
        continue;
      }
      if (terrainRegroups >= 2 && !escortedPortalTarget && !scentDestination && !dog.sitting && !dog.sleeping
          && dog.health >= 10 && dog.distance <= 3.6 && player.onGround && !player.inWater
          && (!Number.isFinite(player.timeOfDay) || player.timeOfDay < 9_500)
          && !player.threats?.some(threat => threat.distance <= 12)) {
        const cover = await action('get_blocks', { center: here, size: [9, 9, 9], format: 'json' });
        const shelter = cover && !cover.stats?.unloadedChunks && shelterExitBeside(cover.cells, here);
        const stocked = dogMealCount(await action('get_inventory')) > 0;
        const mat = stocked && shelter && await prepareShelteredCampMat(action, craft, player, cover.cells, shelter);
        if (stocked && (shelter || parkCompanion) && (await doPark(mat || undefined) || (mat && await doPark()))) {
          parkedScout = { breadcrumbs: [shelter?.entrance ?? here], turnsLeft: 32,
            shelter: shelter && { ...shelter, inside: here } };
          if (shelter && !await leaveShelter(action, shelter)) {
            if (!await doRecall()) {
              throw await companionPrerequisiteError(companionUuid, 'Portal scout could neither leave camp nor recall Mushroom',
                ['M1-exists', 'M2-identity', 'M7-stay']);
            }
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
    const safeForFieldAdvice = dog && canDoPortalFieldTask(player);
    const daylightRecovery = player.health < 14 && canRecoverDaylightFood(player);
    if (activeAdvice?.goal === 'gather-food' && !(safeForFieldAdvice || daylightRecovery)) {
      portalCoach.blocked?.(activeAdvice, 'safeForFieldAdvice || daylightRecovery', player.gameTime);
    } else if (activeAdvice?.goal === 'prepare-bed' && !(safeForFieldAdvice && player.health >= 16 && player.food >= 12)) {
      const reason = !safeForFieldAdvice ? 'safeForFieldAdvice' : player.health < 16 ? 'player.health >= 16' : 'player.food >= 12';
      portalCoach.blocked?.(activeAdvice, reason, player.gameTime);
    }
    if (activeAdvice?.goal === 'gather-food' && (safeForFieldAdvice || daylightRecovery)) {
      const advice = activeAdvice;
      const before = dogMealCount(stock);
      const foodBefore = player.food;
      await portalCoach.accepted?.(advice, { from: here, tick: player.gameTime, food: foodBefore });
      await portalCoach.attempted?.(advice, { from: here, tick: player.gameTime, daylightRecovery });
      if (daylightRecovery) {
        if (!expeditionPlayerMeal(stock)) await forageExpeditionMeal(action, { daylightRecovery: true });
      } else if (before < 3 && !await forageExpeditionMeal(action, { nearbyCompanion: companionUuid, minimum: 3 })) {
        if (canDoPortalFieldTask(await action('observe'))) {
          await forageExpeditionMeal(action, { companionUuid, minimum: 3, maxAttempts: 6 });
        }
      }
      let carried = await action('get_inventory');
      let ready = await action('observe');
      // Save one portion for Mushroom while letting a hungry scout use a spare.
      const meal = carried?.slots && (daylightRecovery || dogMealCount(carried) > 1) && expeditionPlayerMeal(carried);
      if (meal && (daylightRecovery ? canRecoverDaylightFood(ready)
        : ready?.inWorld && !ready.dead && ready.dimension === OVERWORLD && ready.food <= 14
          && ready.onGround && !ready.inWater && !ready.onFire && !ready.threats?.some(threat => threat.distance <= 8))) {
        await eatExpeditionMeal(action, ready, meal);
        ready = await action('observe');
        carried = await action('get_inventory');
      }
      const after = carried?.slots && dogMealCount(carried);
      const result = ready?.inWorld && !ready.dead && ready.dimension === OVERWORLD && ready.food > foodBefore
        ? 'hunger-restored' : after > before ? 'food-restocked'
          : before >= 3 ? 'food-already-stocked' : 'food-unavailable';
      await portalCoach.outcome(advice, result, { from: here, before, after, foodBefore, food: ready?.food });
      activeAdvice = undefined;
      continue;
    }
    if (activeAdvice?.goal === 'prepare-bed' && safeForFieldAdvice && player.health >= 16 && player.food >= 12) {
      const advice = activeAdvice;
      if (advice.attempts === 0) {
        await portalCoach.accepted?.(advice, { from: here, tick: player.gameTime });
        await portalCoach.attempted?.(advice, { from: here, tick: player.gameTime });
      }
      const hadBed = stock.slots.some(stack => /^minecraft:\w+_bed$/.test(stack.id));
      if (hadBed || await packFieldBed(action, craft, { bed: here }, companionUuid, { useCarriedTable: true })) {
        await portalCoach.outcome(advice, hadBed ? 'bed-already-packed' : 'bed-packed', { from: here });
        activeAdvice = undefined;
        continue;
      }
      if (++advice.attempts < 4 && await approachFieldSheep(action, here, companionUuid, visited, rejectedSteps)) {
        continue;
      }
      await portalCoach.outcome(advice, 'bed-unavailable', { from: here, approaches: advice.attempts - 1 });
      activeAdvice = undefined;
      nextBedCheck = player.gameTime + 600;
      if (++missedBedPlans >= 2) await coachHandoff?.({
        goal: advice.goal, misses: missedBedPlans, reason: 'Repeated bed detours ended without a portable bed.',
        position: here, campBed: camp?.bed, approaches: advice.attempts - 1,
      });
      continue;
    }
    if (camp?.bed && !ruinOnly && dog && player.dimension === OVERWORLD && player.timeOfDay < 9_800
        && player.gameTime >= nextBedCheck && !stock.slots.some(stack => /^minecraft:\w+_bed$/.test(stack.id))) {
      nextBedCheck = player.gameTime + 600;
      const bed = await packFieldBed(action, craft, { bed: here }, companionUuid, { useCarriedTable: true });
      if (bed) {
        bedDetourSteps = 0;
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_packed_bed',
          bed, dog: companionUuid, from: here }));
      } else if (fieldShelter && bedDetourSteps < 3
          && await approachFieldSheep(action, here, companionUuid, visited, rejectedSteps)) {
        bedDetourSteps++;
        nextBedCheck = 0;
      } else {
        bedDetourSteps = 0;
      }
      continue;
    }
    if (dog && !parkedScout && !dogMealCount(stock) && player.gameTime >= nextProvisionsCheck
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
    if (player.onGround && !player.inWater && !player.onFire && player.health >= 14
        && !player.threats?.some(threat => threat.distance <= 12)
        && !area.stats?.unloadedChunks && area.cells.some(({ x, y, z, b }) =>
          x === here[0] && y === here[1] - 1 && z === here[2] && /_(?:leaves|log)$/.test(b))
        && await descendExpeditionCanopy(action, player, { maxDrop: 3 })) {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_left_canopy', from: here }));
      continue;
    }
    const frame = findPortalFrame(area.cells, player.position, budget, {
      allowClearable: Boolean(usablePortalPickaxe(stock)),
    });
    let lighter = ignition(stock);
    if (frame && (frame.lit || lighter || (count(stock, FLINT) && count(stock, INGOT)))) {
      await finishRoute('search-ruins', frame.landing, player);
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
    const hasWaterAndPick = !ruinOnly && (lighter || count(stock, INGOT))
      && count(stock, 'minecraft:water_bucket') > 0 && Boolean(usablePortalPickaxe(stock));
    const canCast = hasWaterAndPick && hasPortalCastingSupplies(stock);
    const nearbyLavaCount = area.cells.filter(block => block.b === 'minecraft:lava'
      && Math.abs(block.y - (here[1] - 1)) <= 4).length;
    if (!chest && !frame && hasWaterAndPick && !canCast && nearbyLavaCount >= 10
        && player.onGround && !player.inWater && player.timeOfDay < 9500 && player.health >= 16
        && !player.threats?.some(threat => threat.distance <= 12)) {
      if (await mineVisible(action, camp?.bed ?? here, mined, CASTING_FILL_BLOCKS,
          new Set(['minecraft:dirt', 'minecraft:coarse_dirt', 'minecraft:cobblestone']))) continue;
    }
    let castingGravel;
    // A stocked player can check the bank already in sight before it is time to shelter.
    if (!chest && !frame && canCast && player.gameTime >= nextCastingSurvey && !isBedtime(player)
        && player.onGround && !player.inWater && player.health >= 16 && player.food >= 14
        && !player.threats?.some(threat => threat.distance <= 12)
        && nearbyLavaCount >= 10) {
      nextCastingSurvey = player.gameTime + 240;
      const survey = await action('get_blocks', { center: [here[0], here[1] + 2, here[2]], size: [29, 13, 29], format: 'json' });
      const site = findPortalCastingSite(survey, player, dog?.health >= 9 && !dog.sitting ? dog.pos : undefined);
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
          if (await gatherIgnitionFlint(player, stock, area, dog)) {
            nextCastingSurvey = 0;
            continue;
          }
          const gravel = await action('scan_blocks', { blocks: [GRAVEL], radius: 16, max: 24 });
          castingGravel = gravel?.matches.flatMap(match => match.positions)
            .filter(pos => !mined.has(String(pos)) && Math.abs(pos[1] - here[1]) <= 8)
            .sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
        } else {
          report('portal_pool_site', { origin: site.origin, sources: site.sources.length });
        }
        if (lighter) {
          await finishRoute('search-lava', site.origin, player);
          const cast = await completePortalCast(action, site, lighter, { companionUuid, onCastingPrepared });
          if (cast) return cast;
        }
      }
    }
    if (escortedPortalTarget && distance(escortedPortalTarget, player.position) < 3) {
      escortedPortalTarget = undefined;
    }
    let destination = chest ?? castingGravel ?? escortedPortalTarget ?? scentDestination;
    if (!chest && frame && !lighter && count(stock, INGOT)) {
      if (await gatherIgnitionFlint(player, stock, area, dog)) continue;
      const gravel = await action('scan_blocks', { blocks: ['gravel'], radius: 16, max: 24 });
      destination = gravel?.matches.flatMap(match => match.positions)
        .filter(pos => !mined.has(String(pos)) && Math.abs(pos[1] - here[1]) <= 8)
        .sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
    }
    const scoutSurfaceLava = async () => {
      if (!hasWaterAndPick || !(player.gameTime >= nextLavaScout) || !player.onGround || player.inWater) {
        return undefined;
      }
      if (preferNaturalCasting && (!(player.timeOfDay < 9500) || player.health < 16 || player.food < 14
          || player.threats?.some(threat => threat.distance <= 12))) return undefined;
      nextLavaScout = player.gameTime + 240;
      const radius = 28;
      const center = [here[0], here[1] + radius - 6, here[2]];
      const scan = await action('scan_blocks', { blocks: ['minecraft:lava'], center, radius, max: 96 });
      const surface = scan?.matches.flatMap(match => match.positions)
        .filter(pos => Math.abs(pos[1] - here[1]) <= 6 && distance(pos, player.position) >= 10);
      if (!(surface?.length >= 10)) return undefined;
      // The sighting is a bearing only. stepOut still chooses dry footing.
      const bearing = surface.sort((a, b) => distance(a, player.position) - distance(b, player.position))[0];
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_pool_scout', from: here, bearing }));
      return bearing;
    };
    if (!destination && preferNaturalCasting) destination = await scoutSurfaceLava();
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
    if (!destination && !preferNaturalCasting) destination = await scoutSurfaceLava();
    if (!destination && rememberedScent && attempt < 16) {
      const remaining = Math.hypot(here[0] - rememberedScent[0], here[2] - rememberedScent[2]);
      if (remaining > 8 && remaining <= 80) destination = [rememberedScent[0], here[1], rememberedScent[2]];
    }
    visited.push(here);
    if (!destination && bearing.observe(here)) {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'portal_scout_turn',
        from: here, explorationSector: bearing.sector }));
    }
    const explorationSector = bearing.sector;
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
  if (routeAdvice) await finishRoute(null, null, await action('observe'));
  if (parkedScout) await retraceToParkedCompanion(undefined).catch(() => {});
  if (ruinOnly) return null;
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
  throw typeof description === 'function' ? await description() : new Error(description);
}

export function withCompanion(action, dimension, uuid, { maxDistance } = {}) {
  const limit = maxDistance ?? 24;
  let fetchedFarDog = false;
  return withScentTargets([], () => waitFor(action, async player => {
    if (player.dimension !== dimension) return false;
    const dogs = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 64 });
    const dog = dogs?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (!dog) return false;
    if (dog.distance <= limit) return true;
    if (!Number.isFinite(dog.distance) || !dog.pos) return maxDistance === undefined;
    // He ran off or lagged far behind: a player walks back to their dog instead of waiting, minding lava and
    // drops on the way (a raw walk once crossed a portal-room lava pool), so use the careful regroup route.
    if (dimension === 'minecraft:overworld' && !fetchedFarDog) {
      fetchedFarDog = true;
      try {
        const regrouped = await regroupExpeditionCompanion(action, uuid, dog.pos);
        return maxDistance === undefined || regrouped.distance <= maxDistance;
      } catch {
        return false;
      }
    }
    await action('go_to', { pos: dog.pos.map(Math.floor), stopDistance: 4, maxTicks: 120 });
    return false;
  }, () => companionPrerequisiteError(uuid, 'The player and original living Mushroom did not arrive together in '
    + dimension, ['M1-exists', 'M2-identity', 'M3-follow', 'M4-dimension'])));
}

export async function walk(action, pos) {
  let walk = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 90 });
  // qQ30ZI: stopping to regroup with Mushroom (0.8 blocks away) is a pause, not a failed walk; a player keeps going.
  // R6Q9Bs: a ghast fireball hit mid-walk (health 20 to 16) and aborted the run; a healthy player keeps walking.
  const resumable = async reason => reason === 'interrupted: regrouped with Mushroom'
    || (/^interrupted: took damage from /.test(reason ?? '') && ((await action('observe'))?.health ?? 0) >= 10);
  for (let resumes = 0; !walk?.arrived && await resumable(walk?.reason) && resumes < 3; resumes++) {
    walk = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 90 });
  }
  assert.ok(walk?.arrived, `Could not safely walk to ${pos}: ${walk?.reason ?? 'interrupted'}`);
}

export function lavaWithin(cells, here, range = LAVA_STANDOFF) {
  return cells.filter(cell => cell.b === 'minecraft:lava' && cell.y >= here[1] - 1 && cell.y <= here[1] + 3
    && Math.hypot(cell.x + 0.5 - (here[0] + 0.5), cell.z + 0.5 - (here[2] + 0.5)) <= range)
    .map(({ x, y, z }) => [x, y, z]);
}

// MPXw2j: the native survey lists only non-air blocks, so an air set built from listed cells was empty and the lava
// retreat found no step while lava spread beside the waiting player. Unlisted cells inside the survey are air.
export function surveyAir(survey) {
  const solid = new Set(survey.cells.filter(cell => !AIR.test(cell.b)).map(({ x, y, z }) => String([x, y, z])));
  const air = new Set(survey.cells.filter(cell => AIR.test(cell.b)).map(({ x, y, z }) => String([x, y, z])));
  if (survey.origin && survey.size) {
    const [ox, oy, oz] = survey.origin, [sx, sy, sz] = survey.size;
    for (let x = ox; x < ox + sx; x++) for (let y = oy; y < oy + sy; y++) for (let z = oz; z < oz + sz; z++) {
      const key = String([x, y, z]);
      if (!solid.has(key)) air.add(key);
    }
  }
  return air;
}

// EWZxWi: step back along observed dry footing when lava is within a few blocks (it spreads); returns true if moved.
export async function retreatFromNearbyLava(action, player) {
  const here = feet(player);
  const survey = await action('get_blocks', { center: here, size: [13, 9, 13], format: 'json' });
  if (!survey?.cells?.length || survey.stats?.unloadedChunks) return false;
  // 5fw9wa: ghast fireballs lit the floor around the waiting player, who stood in the flames from 20 to 5 HP. A person
  // steps out of fire as they would away from lava, so fire within two blocks counts as a hazard to leave.
  const fires = survey.cells.filter(cell => FIRE.test(cell.b) && cell.y >= here[1] - 1 && cell.y <= here[1] + 1
    && Math.hypot(cell.x - here[0], cell.z - here[2]) <= 2);
  if (!lavaWithin(survey.cells, here).length && !fires.length) return false;
  const hazards = survey.cells.filter(cell => cell.b === 'minecraft:lava' || FIRE.test(cell.b)).map(({ x, y, z }) => [x, y, z]);
  const dryAir = surveyAir(survey);
  const retreat = dryWaypoint(survey.cells, here, [], undefined, undefined, undefined,
    hazards, undefined, { survey, knownAir: dryAir, maxDrop: 0, minimumRange: LAVA_STANDOFF + 2, escapeHazards: true });
  if (!retreat) return false;
  try { await walkToPortalLanding(action, retreat); } catch { return false; }
  return true;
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

export function lightNetherPortal(action, hold, prepared) {
  return withScentTargets([], () => lightPortalFrame(action, hold, prepared));
}

async function lightPortalFrame(action, hold, { frame, lighter }) {
  await walkToPortalLanding(action, frame.landing);
  if (frame.clear?.length) {
    for (const pos of frame.clear) {
      assert.ok((await breakVisible(action, pos))?.broken, `Could not clear obstructed portal cell at ${pos}`);
    }
  }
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
  return frame.opening;
}

// yUu4vB: if the original corridor floods, step sideways on the bank and
// verify the adjacent opening is still dry before committing to the crossing.
async function besideFloodedEntrance(action, exit, bank) {
  const alternate = findPortalFrame(bank.cells, (await action('observe')).position);
  if (!alternate?.lit || alternate.axis !== exit.axis) return;
  const adjacent = [-1, 1].some(offset => ['landing', 'opening'].every(key =>
    String(atOffset(exit[key], exit.axis, offset, 0)) === String(alternate[key])));
  if (!adjacent) return;
  await walkToPortalLanding(action, alternate.landing);
  const check = await action('get_blocks', { center: alternate.opening, size: [9, 7, 9], format: 'json' });
  if (!check?.cells || check.stats?.unloadedChunks) return;
  const confirmed = findPortalFrame(check.cells, (await action('observe')).position);
  if (confirmed?.lit && String(confirmed.opening) === String(alternate.opening)
      && String(confirmed.landing) === String(alternate.landing)) return confirmed.opening;
}

// 7ytjB0 (#891): scouting happens during the cooldown, so work that must happen after it has to wait.
// DdYuTU (#891): the wait holds its place too. Following a scent here left the staging bank for [12,39,-11].
export const afterPortalCooldown = (action, work) => (exit, returnAt) => withScentTargets([], async () => {
  await waitFor(action, player => player.gameTime >= returnAt, 'The Nether portal cooldown did not clear');
  await work(exit);
});

export async function netherRoundTrip(action, uuid, hold, prepare, startDimension = OVERWORLD, workInNether) {
  let entrance;
  if (startDimension === OVERWORLD) {
    await withCompanion(action, OVERWORLD, uuid);
    entrance = await lightNetherPortal(action, hold, await prepare());
  }
  // The native bridge classifies even unprovoked zombified piglins as hostile.
  // Keep automatic attacks quiet until the original dog is home with the player.
  const { autoDefend, chargeRanged } = await action('set_reflexes');
  await action('set_reflexes', { autoDefend: false, chargeRanged: false });
  // Keep both crossings focused, but let the separate Nether objective choose its own scents.
  const { exit, returnAt } = await withScentTargets([], async () => {
    if (entrance) await walk(action, entrance);
    await withCompanion(action, NETHER, uuid);
    const frame = await waitForPortalLanding(action, NETHER, 'Could not find the return portal with a dry landing');
    await walkToPortalLanding(action, frame.landing);
    const { gameTime } = await action('observe');
    // GL6RKj: the cooldown limits re-entry. Start scouting instead of waiting in the open.
    return { exit: frame, returnAt: gameTime + 320 };
  });
  if (workInNether) await workInNether(exit, returnAt);
  await withScentTargets([], async () => {
    if (workInNether) await walkToPortalLanding(action, exit.landing);
    // EWZxWi: a lava lake four blocks from the waiting spot flowed over the player and burned them from 20 to 4 HP while
    // they stood still. A person waiting beside lava keeps walking away from it, so retreat whenever it comes close.
    let polls = 0;
    await waitFor(action, async player => {
      if (player.dimension !== NETHER) return false;
      if (player.gameTime >= returnAt) return true;
      if (polls++ % 4 === 0 || player.onFire) await retreatFromNearbyLava(action, player);
      return false;
    }, 'The Nether portal cooldown did not clear on dry ground');
    // A lavafall can reach the dog during cooldown even when the arrival survey was dry (#891).
    const bank = await action('get_blocks', { center: exit.opening, size: [9, 7, 9], format: 'json' });
    if (!bank?.cells?.length || bank.stats?.unloadedChunks) throw new Error('Unobserved portal return corridor');
    const [x, y, z] = exit.opening;
    const [lx, ly, lz] = exit.landing;
    // SiUUwo: lava pooled behind the portal, one tile past the opening, failed a dry approach. Nobody walks there:
    // the corridor is the landing, the opening and a one-tile margin everywhere except beyond the opening.
    const dx = exit.axis === 'x' ? 0 : Math.sign(x - lx), dz = exit.axis === 'x' ? Math.sign(z - lz) : 0;
    const lava = bank.cells.find(c => c.b === 'minecraft:lava' && c.y >= Math.min(ly, y) - 1 && c.y <= y + 1
      && c.x >= Math.min(x, lx) - (dx < 0 ? 0 : 1) && c.x <= Math.max(x, lx) + (dx > 0 ? 0 : 1)
      && c.z >= Math.min(z, lz) - (dz < 0 ? 0 : 1) && c.z <= Math.max(z, lz) + (dz > 0 ? 0 : 1));
    const opening = lava ? await besideFloodedEntrance(action, exit, bank) : exit.opening;
    if (!opening) {
      // DyCLQE (#891): retreat along observed dry footing before the bank floods too.
      const here = feet(await action('observe'));
      const survey = await action('get_blocks', { center: here, size: [13, 9, 13], format: 'json' });
      if (survey?.cells?.length && !survey.stats?.unloadedChunks) {
        const hazards = survey.cells.filter(cell => cell.b === 'minecraft:lava'
          && cell.y >= here[1] - 1 && cell.y <= here[1] + 3).map(({ x, y, z }) => [x, y, z]);
        const dryAir = surveyAir(survey);
        const retreat = hazards.length && dryWaypoint(survey.cells, here, [], undefined, undefined, undefined,
          hazards, undefined, { survey, knownAir: dryAir, maxDrop: 0, minimumRange: 2 });
        if (retreat) await walkToPortalLanding(action, retreat);
      }
      throw new Error(`Lava in the portal return corridor at ${lava.x},${lava.y},${lava.z}`);
    }
    await walk(action, opening);
    await withCompanion(action, OVERWORLD, uuid);
    if (workInNether) {
      // Leave the portal before the caller crafts with the supplies.
      const arrival = await waitForPortalLanding(action, OVERWORLD, 'Could not find a dry home landing for the Nether supplies');
      await walkToPortalLanding(action, arrival.landing);
      await withCompanion(action, OVERWORLD, uuid, { maxDistance: 6 });
    }
  });
  await action('set_reflexes', { autoDefend, chargeRanged });
}

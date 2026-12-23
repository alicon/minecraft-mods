import { openWorkbench } from './expedition-crafting.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { aimAtEntity, canYieldDrops, companionRecallFood, eatExpeditionMeal, ensurePlanks, feedFieldCompanion, hold, hunt, matchWoolWithDye, openNearbyExpeditionTable, placeBeside,
  possibleCompanionObstruction, regroupExpeditionCompanion, retreatFromNearbyMob, routeFeet, spareExpeditionMeal, stepOut, visible, waitForForagingCompanion, woolColor } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport } from './expedition-navigation.mjs';
import { shelterExitBeside } from './expedition-shelter.mjs';
import { withControllerWheel } from './expedition-wheel.mjs';
import { recoverWorkbench } from './expedition-workbench.mjs';
import { sameTile, walkFlat } from './expedition-mine-route.mjs';

const HARNESS = 'mushroom_yorkie:yorkie_harness';
const VEST = 'mushroom_yorkie:padded_vest';
export const MAT = 'mushroom_yorkie:camp_mat';
const FIELD_GUIDE = 'mushroom_yorkie:field_guide';
const TABLE = 'minecraft:crafting_table';
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const LEATHER = 'minecraft:leather';
const STRING = 'minecraft:string';
const INK = 'minecraft:ink_sac';
const DYE = 'minecraft:black_dye';
const WOOL = /^minecraft:[a-z_]+_wool$/;
const GEAR = [HARNESS, VEST, MAT];
const GEAR_SEARCH_ROUNDS = 160;
export const COMPANION_WEARABLES = [HARNESS, VEST];
export const COMPANION_USE_RANGE = 4.2;
const COMPANION_APPROACH = { stopDistance: 2.2, maxTicks: 40 };
const CAMP_STAY_RADIUS = 4;
const count = (stock, item) => stock.slots.reduce((total, stack) => total + (stack.id === item ? stack.count : 0), 0);
const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);
const awakeAndSeated = dog => dog?.sitting === true && dog.sleeping === false;

export function gearNeeds(stock, equipped = [], gear = GEAR) {
  const missing = gear.filter(item => !equipped.includes(item) && !count(stock, item));
  const harness = Number(missing.includes(HARNESS));
  const vest = Number(missing.includes(VEST));
  const mat = Number(missing.includes(MAT));
  const wool = stock.slots.reduce((total, stack) => total + (WOOL.test(stack.id) ? stack.count : 0), 0);
  return { missing, leather: Math.max(0, 2 * harness + vest - count(stock, LEATHER)),
    string: Math.max(0, 3 * harness + vest + mat - count(stock, STRING)),
    wool: Math.max(0, 2 * (vest + mat) - wool),
    dye: Boolean(harness && !count(stock, DYE)), ink: Boolean(harness && !count(stock, DYE) && !count(stock, INK)) };
}

const gearSources = {
  'minecraft:cow': { need: 'leather', drops: item => item === LEATHER || item === 'minecraft:beef' },
  'minecraft:sheep': { need: 'wool', drops: item => WOOL.test(item) || item === 'minecraft:mutton' },
  'minecraft:spider': { need: 'string', drops: item => item === STRING },
  'minecraft:squid': { need: 'ink', drops: item => item === INK },
};

function ingredient(entity) {
  const item = entity.item?.id;
  if (item === LEATHER) return 'leather';
  if (item === STRING) return 'string';
  if (item === INK || item === DYE) return 'ink';
  if (WOOL.test(item)) return 'wool';
  if (canYieldDrops(entity) && !entity.sheared) return gearSources[entity.type]?.need;
}

// A last sighting is a walking direction only. Interactions require a live scan.
export function gearSightings() {
  const seen = new Map();
  const tried = new Map();
  let round = 0;
  let pursuit;
  return (player, wanted, entities, scouting = false) => {
    round++;
    const { x, y, z } = player.position;
    const distance = ([a, b, c]) => Math.hypot(a - x, b - y, c - z);
    for (const [id, until] of tried) if (round > until) tried.delete(id);
    for (const [id, sight] of seen) {
      if (!wanted[sight.need] || round - sight.round > 8 || distance(sight.pos) <= 4
          || distance(sight.pos) > 40) seen.delete(id);
    }
    const targets = [];
    for (const entity of entities) {
      const need = ingredient(entity);
      seen.delete(entity.id);
      if (!wanted[need] || tried.has(entity.id) || !entity.pos || Math.abs(entity.pos[1] - y) > 2.5
          || (entity.type === 'minecraft:spider' && player.health < 14)) continue;
      seen.set(entity.id, { id: entity.id, need, pos: entity.pos, round });
      if (entity.distance <= 6) targets.push(entity);
    }
    const target = targets.sort((a, b) => Number(!!b.item) - Number(!!a.item) || a.distance - b.distance)[0];
    if (target) {
      pursuit = undefined;
      tried.set(target.id, round + 3);
      seen.delete(target.id);
      return { target };
    }
    if (scouting) return {};
    for (const sight of [...seen.values()].sort((a, b) => distance(a.pos) - distance(b.pos))) {
      const gap = distance(sight.pos);
      if (pursuit?.id !== sight.id || gap < pursuit.best - 0.5) {
        pursuit = { id: sight.id, best: gap, round };
      }
      if (round - pursuit.round < 4) return { toward: sight.pos };
      tried.set(sight.id, round + 8);
      seen.delete(sight.id);
      pursuit = undefined;
    }
    return {};
  };
}

async function takeIngredient(action, target, together) {
  if (target.item) {
    await action('go_to', { entityId: target.id, stopDistance: 0.3, maxTicks: 22 });
  } else {
    await hunt(action, target, gearSources[target.type].drops, together, undefined, { paired: true });
  }
  // Movement or combat invalidates the terrain survey even if the drop missed.
  return true;
}

export async function collectRouteGear(action, player, dog, uuid, stock, equipped, scan) {
  const safe = (owner, companion, huntingSpider) => owner?.inWorld && !owner.dead && owner.onGround && !owner.inWater
    && !owner.onFire && !owner.screen && owner.health >= 14 && !owner.threats?.some(threat => threat.distance <= 12
      && !(huntingSpider && threat.type === 'minecraft:spider'))
    && companion?.uuid === uuid && companion.health >= 9 && !companion.recentlyHurt
    && !companion.sitting && !companion.sleeping && companion.distance <= 8
    && Math.abs(companion.pos[1] - owner.position.y) <= 3;
  const wanted = gearNeeds(stock, equipped);
  if (!safe(player, dog, wanted.string)) return false;
  if (!(wanted.leather || wanted.wool || wanted.string || wanted.ink)) return false;
  const area = await action('get_entities', { radius: 32, max: 96 });
  const { target } = scan(player, wanted, area?.entities ?? [], true);
  const huntingSpider = target?.type === 'minecraft:spider';
  if (!target || !safe(player, dog, huntingSpider)) return false;
  return takeIngredient(action, target, async () => {
    const owner = await action('observe');
    const view = await action('get_entities', { type: DOG, radius: 8 });
    return safe(owner, view?.entities.find(entity => entity.uuid === uuid), huntingSpider);
  });
}

async function gatherGearSupplies(action, uuid, equipped, scan) {
  const visited = [];
  const rejectedSteps = new Set();
  let lastSeen;
  let bestMaterialsLeft = Infinity;
  let lastSupplyProgress = 0;
  const findOriginal = async () => {
    const view = await action('get_entities', { type: DOG, radius: 24 });
    const dog = view?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (dog) lastSeen = dog.pos;
    return dog;
  };
  const nearby = (player, dog) => player?.inWorld && !player.dead && player.health > 9
    && dog?.distance <= 8 && Math.abs(dog.pos[1] - player.position.y) <= 3;
  for (let round = 0; round < 3 * GEAR_SEARCH_ROUNDS && round - lastSupplyProgress < GEAR_SEARCH_ROUNDS; round++) {
    const inventory = await action('get_inventory');
    const wanted = gearNeeds(inventory, equipped);
    const materialsLeft = wanted.leather + wanted.string + wanted.wool + Number(wanted.ink);
    if (!materialsLeft) return wanted;
    if (materialsLeft < bestMaterialsLeft) {
      bestMaterialsLeft = materialsLeft;
      lastSupplyProgress = round;
    }
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.health > 9, 'Companion equipment scavenging needs a healthy player');
    if (player.health < 14 && player.food < 18 && player.onGround && !player.inWater
        && !player.threats?.some(threat => threat.distance <= 12)) {
      const meal = spareExpeditionMeal(inventory);
      if (meal && await eatExpeditionMeal(action, player, meal)) continue;
    }
    // A deliberate, healthy hunt for string still yields to other nearby hostiles.
    const fleeing = wanted.string && player.health >= 14 ? {
      ...player, threats: player.threats?.filter(threat => threat.type !== 'minecraft:spider'),
    } : player;
    if (await retreatFromNearbyMob(action, fleeing, visited, rejectedSteps)) continue;

    const dog = await findOriginal();
    if (!nearby(player, dog)) {
      if (awakeAndSeated(dog) || !await waitForForagingCompanion(action, player, dog, 8, { arrivalHeight: 3 })) {
        await regroupExpeditionCompanion(action, uuid, lastSeen);
      }
      continue;
    }
    if (awakeAndSeated(dog)) {
      assert.ok(await releaseSeatedCompanion(action, uuid, findOriginal),
        'Could not safely release Mushroom from his stay order before gathering gear');
      continue;
    }
    // Feed Mushroom before gathering gear. In expedition-survival.ZeAPon the player
    // walked past food while Mushroom had 6 HP, and he starved during the search.
    if (dog.health <= 8) {
      const { outcome: care } = await feedFieldCompanion(action, dog);
      assert.equal(care, 'fed', `Could not feed injured Mushroom before continuing the gear search (${care})`);
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'companion_meal_consumed', dog: uuid }));
      continue;
    }
    const area = await action('get_entities', { radius: 32, max: 96 });
    const { target, toward } = scan(player, wanted, area?.entities ?? []);
    if (target) {
      const together = async () => {
        const owner = await action('observe');
        const companion = await findOriginal();
        return nearby(owner, companion) && !awakeAndSeated(companion);
      };
      await takeIngredient(action, target, together);
      continue;
    }
    visited.push(feet(player));
    await stepOut(action, player, visited, toward, toward ? undefined : 'grass', rejectedSteps,
      undefined, undefined, 24, { stayNear: { pos: dog.pos, distance: 10 } });
  }
  throw new Error('Could not gather wool, leather, string and black dye for Mushroom’s expedition gear');
}

export async function openExpeditionTable(action, craft, { allowPlacement = true } = {}) {
  if (await openNearbyExpeditionTable(action)) return true;
  if (!allowPlacement) return false;
  if (!count(await action('get_inventory'), TABLE)) {
    await ensurePlanks(action, craft, 4);
    await craft(TABLE, 1);
  }
  const pos = await placeBeside(action, TABLE);
  assert.ok(await openWorkbench(action, pos), 'Could not open the crafting table');
  return true;
}

export async function packFieldBed(action, craft, camp, uuid, { useCarriedTable = false } = {}) {
  let supplies = await action('get_inventory');
  if (supplies.slots.some(stack => /^minecraft:\w+_bed$/.test(stack.id))) return;
  if (!supplies.slots.some(stack => stack.id.endsWith('_log'))
      && supplies.slots.filter(stack => stack.id.endsWith('_planks')).reduce((total, stack) => total + stack.count, 0) < 3) return;
  const nearCamp = pos => Math.hypot(...pos.map((coordinate, axis) => coordinate - camp.bed[axis])) <= 8;
  // 7AO9el: stay close for a wool hunt, but craft at camp with a healthy dog within the local scan.
  const safeToGather = async () => {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.dimension !== 'minecraft:overworld' || !player.onGround
        || player.inWater || player.onFire || player.health < 16 || player.food < 16
        || !Number.isFinite(player.timeOfDay) || player.timeOfDay >= 9_800
        || !nearCamp(feet(player)) || player.threats?.some(threat => threat.distance <= 10)) return false;
    const nearby = await action('get_entities', { type: DOG, radius: 10 });
    return nearby?.entities.some(entity => entity.uuid === uuid && entity.health >= 9
      && (entity.distance <= 6 || woolColor(supplies)));
  };
  if (!await safeToGather()) return;
  let color = woolColor(supplies) ?? await matchWoolWithDye(action, craft, supplies);
  const tried = new Set();
  for (let attempt = 0; !color && attempt < 3; attempt++) {
    const sheep = await action('get_entities', { type: 'minecraft:sheep', radius: 8 });
    const target = sheep?.entities.find(entity => canYieldDrops(entity) && !entity.sheared
      && entity.distance <= 5 && !tried.has(entity.id) && nearCamp(entity.pos));
    if (!target) break;
    tried.add(target.id);
    await hunt(action, target, item => WOOL.test(item) || item === 'minecraft:mutton', safeToGather);
    if (!await safeToGather()) return;
    supplies = await action('get_inventory');
    color = woolColor(supplies) ?? await matchWoolWithDye(action, craft, supplies);
  }
  if (!color || !await ensurePlanks(action, craft, 3, undefined, { camp: camp.bed }) || !await safeToGather()) return;
  const bed = `minecraft:${color}_bed`;
  let placedTable;
  if (!await openNearbyExpeditionTable(action)) {
    if (!useCarriedTable || !count(await action('get_inventory'), TABLE)) return;
    placedTable = await placeBeside(action, TABLE, { required: false });
    if (!placedTable) return;
    if (!await openWorkbench(action, placedTable)) {
      await recoverWorkbench(action, placedTable);
      return;
    }
  }
  try {
    await craft(bed, 1);
  } finally {
    await action('stop', { closeScreen: true });
    if (placedTable) await recoverWorkbench(action, placedTable);
  }
  assert.ok(count(await action('get_inventory'), bed), 'The crafted field bed did not reach the inventory');
  return bed;
}

export const safeInteractionFooting = (player, { inPlace = false, singleStep = false } = {}) =>
  player?.inWorld && !player.dead && player.onGround && !player.inWater
  && player.health >= 14 && !player.threats?.some(threat => {
    // V1tXpm: behind cover, leave the four-block click buffer plus room for the next step.
    if ((inPlace || singleStep) && threat.lineOfSight === false) return threat.distance <= (singleStep ? 5 : 4);
    return threat.distance <= (threat.type === 'minecraft:zombified_piglin' ? 4 : 8);
  });

export async function showCompanionRecallFood(action) {
  const player = await action('observe');
  if (!safeInteractionFooting(player, { inPlace: true }) || player.onFire) return false;
  const stock = await action('get_inventory');
  const food = companionRecallFood(stock);
  if (!food) return false;
  // Holding meat or fish pauses a native scent lead while the owner finds a safe camp.
  return stock.mainHand?.id === food || hold(action, food, { allowConsumed: true });
}

export async function craftLootedIron(action, craft, { packWorkbench } = {}) {
  const stock = await action('get_inventory');
  const nugget = 'minecraft:iron_nugget';
  const ingot = 'minecraft:iron_ingot';
  const nuggetCount = count(stock, nugget);
  const ingotCount = count(stock, ingot);
  const amount = Math.floor(nuggetCount / 9);
  if (!amount) return 0;
  const player = await action('observe');
  if (!safeInteractionFooting(player) || player.onFire || player.screen || player.food < 12) return 0;

  let placed;
  if (!await openNearbyExpeditionTable(action)) {
    if (!count(stock, TABLE)) return 0;
    placed = await placeBeside(action, TABLE, { required: false });
    if (!placed) return 0;
    if (!await openWorkbench(action, placed)) {
      await packWorkbench?.(placed);
      return 0;
    }
  }
  try {
    await craft(ingot, amount);
    const after = await action('get_inventory');
    const earned = count(after, ingot) - ingotCount;
    assert.ok(earned === amount && nuggetCount - count(after, nugget) === amount * 9,
      'The crafting table did not convert the looted iron nuggets');
  } finally {
    await action('stop', { closeScreen: true });
    if (placed) await packWorkbench?.(placed);
  }
  return amount;
}

export async function recallNearbySeatedCompanion(action, uuid, { coveredStep = false, approach = false } = {}) {
  const findOriginal = async () => (await action('get_entities', { type: DOG, radius: 4 }))?.entities
    .find(dog => dog.uuid === uuid && dog.health > 0);
  if (!awakeAndSeated(await findOriginal())) return false;
  if (await releaseSeatedCompanion(action, uuid, findOriginal, { inPlace: !approach })) return true;
  if (!coveredStep) return false;

  const player = await action('observe');
  if (!safeInteractionFooting(player) || player.onFire) return false;
  const dog = await findOriginal();
  if (!awakeAndSeated(dog) || !dog.pos) return false;
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const roof = ([x, y, z]) => volume.cells.some(cell => cell.x === x && cell.z === z
    && cell.y >= y + 2 && cell.y <= y + 3 && hasDrySupport(cell.b));
  if (!roof(here)) return false;
  const targets = adjacentCueSpots(here, dog).filter(roof);
  if (!targets.length || !await stepOut(action, player, [], dog.pos, 'surface', new Set(),
    undefined, undefined, 24, { volume, exactTargets: targets })) return false;
  const landed = await action('observe');
  if (!safeInteractionFooting(landed) || landed.onFire
      || !targets.some(pos => String(pos) === String(feet(landed)))) return false;
  return releaseSeatedCompanion(action, uuid, findOriginal, { inPlace: true });
}

export async function releaseSeatedCompanion(action, uuid, findOriginal, { inPlace = false } = {}) {
  if (!safeInteractionFooting(await action('observe'), { inPlace })) return false;
  const wanted = await aimAtDog(action, uuid, { inPlace });
  if (wanted === undefined) return false;
  if (!await selectEmptyHand(action, { optional: true })) return false;
  const dog = await findOriginal();
  const player = await action('observe');
  if (dog?.id !== wanted || dog.sleeping !== false) return false;
  if (dog.sitting === false) return true;
  if (!awakeAndSeated(dog) || !safeInteractionFooting(player, { inPlace }) || player.crosshair?.id !== wanted
      || !(await action('interact_entity', { entityId: wanted }))?.success) return false;
  for (let check = 0; check < 6; check++) {
    await setTimeout(150);
    const recalled = await findOriginal();
    if (recalled?.id === wanted && recalled.sitting === false) return true;
  }
  return false;
}

function adjacentCueSpots([x, y, z], dog) {
  return [[x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1]].filter(pos => {
    const range = Math.hypot(pos[0] + 0.5 - dog.pos[0], pos[1] - dog.pos[1], pos[2] + 0.5 - dog.pos[2]);
    return range >= 1.1 && range <= 3.2;
  });
}

async function aimAtDogInPlace(action, uuid, { sleeping = false, inPlace = true } = {}) {
  const useRange = sleeping ? 3 : COMPANION_USE_RANGE;
  for (let attempt = 0; attempt < 3; attempt++) {
    const view = await action('get_entities', { type: DOG, radius: Math.ceil(useRange) });
    const dog = view?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (sleeping && (dog?.sleeping !== true || !safeInteractionFooting(await action('observe')))) return;
    // An eased turn can outlast the chance to click a running dog.
    if (!dog || dog.distance > useRange || !await action('look', { entityId: dog.id, fastAim: !sleeping })) return;
    const owner = await action('observe');
    if (!safeInteractionFooting(owner, { inPlace })) return;
    if (owner.crosshair?.id === dog.id) return { dog, owner };
    // 67uzPr: when another entity blocks the cue, step to a neighboring dry spot and recheck the target.
    if (!inPlace && !owner.onFire && attempt === 0 && owner.crosshair?.type === 'entity') {
      const here = feet(owner);
      const volume = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
      const exactTargets = adjacentCueSpots(here, dog);
      if (volume?.cells && !volume.stats?.unloadedChunks && exactTargets.length) {
        await stepOut(action, owner, [], dog.pos, 'surface', new Set(), undefined, undefined, 24, { volume, exactTargets });
      }
    }
    // Retarget a dog that moved across the crosshair while the camera turned.
    await setTimeout(35);
  }
}

async function aimAtDog(action, uuid, { sleeping = false, inPlace = false, emptyHand = false } = {}) {
  if (inPlace) {
    const target = await aimAtDogInPlace(action, uuid, { sleeping });
    if (emptyHand && target?.owner.mainHand?.count) return;
    return target?.dog.id;
  }
  const triedStances = new Set();
  const rejectedSteps = new Set();
  const approachVisits = new Map();
  const useRange = sleeping ? 3 : COMPANION_USE_RANGE;
  const searchRadius = sleeping ? 8 : 24;
  for (let attempt = 0; attempt < (sleeping ? 4 : 16); attempt++) {
    const view = await action('get_entities', { type: DOG, radius: searchRadius });
    const dog = view?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (sleeping && (dog?.sleeping !== true || !safeInteractionFooting(await action('observe')))) return;
    if (dog?.distance <= useRange) {
      const aimed = await aimAtEntity(action, dog.id);
      if (aimed?.crosshair?.id === dog.id) {
        // qO90hu: the approach can equip a weapon after the owner cleared their hand.
        if (emptyHand && aimed.mainHand?.count) {
          if (!await selectEmptyHand(action, { optional: true })) return;
          const ready = await action('observe');
          if (ready?.crosshair?.id !== dog.id || ready.mainHand?.count) return;
        }
        return dog.id;
      }
    }
    if (dog?.distance <= (sleeping ? 8 : useRange)) {
      const player = await action('observe');
      if (player?.onGround && !player.inWater && player.health >= 12
          && !player.threats?.some(threat => threat.distance <= 8)) {
        const here = feet(player);
        triedStances.add(String(here));
        const volume = await action('get_blocks', { center: here, size: [11, 9, 11], format: 'json' });
        if (volume && !volume.stats?.unloadedChunks) {
          const [dx, dy, dz] = dog.pos;
          const exactTargets = volume.cells.filter(({ x, y, z, b }) => {
            const reach = Math.hypot(x + 0.5 - dx, y + 1 - dy, z + 0.5 - dz);
            return hasDrySupport(b) && reach >= 1.3 && reach <= (sleeping ? 2.7 : 3.4)
              && !triedStances.has(String([x, y + 1, z]));
          }).map(({ x, y, z }) => [x, y + 1, z]);
          const preferElevation = sleeping || Math.abs(player.position.y - dy) >= 0.75;
          if (exactTargets.length) await stepOut(action, player, [], dog.pos, preferElevation ? 'elevation' : 'surface',
            rejectedSteps, undefined, undefined, 32, { volume, exactTargets });
        }
      }
    }
    if (!sleeping && dog?.distance > useRange && dog.distance < 12) {
      const before = await action('observe');
      const hereKey = before?.position ? feet(before).join(',') : undefined;
      const visits = hereKey ? (approachVisits.get(hereKey) ?? 0) + 1 : 1;
      if (hereKey) approachVisits.set(hereKey, visits);
      if (visits <= 2) {
        await action('go_to', { entityId: dog.id, ...COMPANION_APPROACH });
      } else if (before?.onGround && !before.inWater) {
        await stepOut(action, before, [], dog.pos, 'elevation', rejectedSteps, undefined, undefined, 32);
      }
    }
    await setTimeout(325);
  }
  if (!sleeping) throw new Error('Could not reach the original dog to use the expedition gear');
}

async function craftCompanionGear(action, craft, wanted, allowPlacement = true) {
  if (wanted.dye) await craft(DYE, 1);
  if (wanted.missing.length) {
    if (!await openExpeditionTable(action, craft, { allowPlacement })) return false;
    try {
      for (const item of wanted.missing) await craft(item, 1);
    } finally {
      await action('stop', { closeScreen: true });
    }
  }
  return true;
}

async function equipCompanionItem(action, uuid, item) {
  await hold(action, item);
  const before = count(await action('get_inventory'), item);
  assert.ok(before, `Could not find the crafted ${item}`);
  assert.ok((await action('interact_entity', { entityId: await aimAtDog(action, uuid) }))?.success,
    `Could not use ${item} on the original dog`);
  await setTimeout(350);
  assert.equal(count(await action('get_inventory'), item), before - 1, `The original dog did not accept ${item}`);
}

export async function equipCarriedCompanionGear(action, craft, uuid, equipped, recordEquipped) {
  for (const item of COMPANION_WEARABLES) {
    if (equipped.includes(item)) continue;
    const wanted = gearNeeds(await action('get_inventory'), equipped, [item]);
    if (wanted.leather || wanted.string || wanted.wool || wanted.ink) return;
    if (!await craftCompanionGear(action, craft, wanted, false)) return;
    await equipCompanionItem(action, uuid, item);
    await recordEquipped(item);
  }
}

export async function prepareCompanionGear(action, craft, uuid, equipped = [], recordEquipped = async () => {},
  scan = gearSightings()) {
  const wanted = await gatherGearSupplies(action, uuid, equipped, scan);
  await craftCompanionGear(action, craft, wanted);
  for (const item of COMPANION_WEARABLES) {
    if (equipped.includes(item)) continue;
    await equipCompanionItem(action, uuid, item);
    await recordEquipped(item);
  }
}

async function selectEmptyHand(action, { optional = false } = {}) {
  const stock = await action('get_inventory');
  const occupied = new Set(stock.slots.map(stack => stack.slot));
  if (Number.isInteger(stock.selectedSlot) && !occupied.has(stock.selectedSlot) && !stock.mainHand?.count) return true;
  let slot = Array.from({ length: 9 }, (_, index) => index).find(index => !occupied.has(index));
  if (slot === undefined) {
    const free = Array.from({ length: 27 }, (_, index) => index + 9).find(index => !occupied.has(index));
    if (optional && free === undefined) return false;
    assert.notEqual(free, undefined, 'The player needs an empty inventory slot to use the camp');
    slot = stock.selectedSlot;
    await action('click_slot', { slot: free, action: 'swap', hotbar: slot });
  }
  if (slot !== stock.selectedSlot) await action('select_slot', { slot });
  const empty = !(await action('get_inventory')).mainHand?.count;
  if (!optional) assert.ok(empty, 'Camp marking requires the empty main hand');
  return empty;
}

export async function markExpeditionCamp(action, target) {
  const pos = target ?? await placeBeside(action, MAT);
  if (target) {
    await hold(action, MAT);
    let block = (await action('place_block', { pos }))?.blockAtPos;
    if (block !== MAT) {
      // Recheck the tile after the placement settles before giving up (EV92dI).
      await setTimeout(300);
      const view = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
      block = view?.cells?.[0]?.b;
    }
    assert.equal(block, MAT, 'Could not place the End camp mat under cover');
  }
  await selectEmptyHand(action);
  await setTimeout(180);
  let marked = await action('interact_block', { pos, face: 'up' });
  // Out of reach, a player steps up to the mat and taps it again (uaZq2N and every End and blaze start on e91d3d02:
  // the mat went down 1.5 blocks away on a diagonal and the bridge answered out_of_range).
  if (!marked?.success && /range|reach|sight/.test(marked?.reason ?? marked?.status ?? '')) {
    await action('go_to', { pos, stopDistance: 1.2, maxTicks: 60 }).catch(() => null);
    marked = await action('interact_block', { pos, face: 'up' });
  }
  assert.ok(marked?.success, `The owner could not mark the placed camp mat: ${marked?.reason ?? marked?.status ?? 'no answer'}`);
  return pos;
}

export async function prepareShelteredCampMat(action, craft, player, cells, shelter) {
  if (!shelter || !safeInteractionFooting(player)) return;
  const { x, y, z } = player.position;
  const reachable = pos => Math.hypot(x - pos[0] - 0.5, y - pos[1], z - pos[2] - 0.5) <= 2.9;
  const indoors = pos => shelterExitBeside(cells, pos)?.door.join() === shelter.door.join();
  const existing = cells.filter(cell => cell.b === MAT).map(cell => [cell.x, cell.y, cell.z])
    .find(pos => reachable(pos) && indoors(pos));
  if (existing) return existing;
  const blocks = new Map(cells.map(cell => [`${cell.x},${cell.y},${cell.z}`, cell.b]));
  const here = feet(player);
  const target = cells.filter(cell => cell.y === here[1] - 1 && hasDrySupport(cell.b))
    .map(cell => [cell.x, cell.y + 1, cell.z]).find(pos => reachable(pos) && String(pos) !== String(here)
      && !blocks.has(pos.join()) && !blocks.has([pos[0], pos[1] + 1, pos[2]].join()) && indoors(pos));
  if (!target) return;
  const supplies = await action('get_inventory');
  if (!count(supplies, FIELD_GUIDE)) return;
  const wanted = gearNeeds(supplies, [], [MAT]);
  if (wanted.wool || wanted.string || !await craftCompanionGear(action, craft, wanted, false)) return;
  if (!safeInteractionFooting(await action('observe')) || !await hold(action, MAT, { allowConsumed: true })) return;
  if ((await action('place_block', { pos: target }))?.blockAtPos === MAT) return target;
}

export async function practiceStayAndRecall(action, uuid) {
  await useEmptyHandOnCompanion(action, uuid);
  await setTimeout(1_200);
  await useEmptyHandOnCompanion(action, uuid);
}

export async function practiceCampRecall(action, uuid, bed, verify) {
  const nearBed = (pos, distance = 7) => Math.hypot(...pos.map((coordinate, axis) => coordinate - bed[axis])) <= distance;
  const safeFooting = owner => owner?.onGround && !owner.inWater && owner.health >= 16
    && !owner.threats?.some(threat => threat.distance <= 12);
  // Yscn6V: restore the empty hand after other actions, then keep it through the aimed Use.
  const useCampCue = (id, options) => withControllerWheel('finish Mushroom’s camp cue', async () => {
    await selectEmptyHand(action);
    const owner = await action('observe');
    if (!safeFooting(owner) || owner.mainHand?.count || owner.crosshair?.id !== id) return;
    const used = await action('interact_entity', { entityId: id }, options);
    if (options?.stayPut && ['blocked', 'out_of_range'].includes(used?.status)) return;
    return Boolean(used?.success);
  });
  const findDog = async () => (await action('get_entities', { type: DOG, radius: 10 }))?.entities
    .find(entity => entity.uuid === uuid && entity.health >= 9);
  let player = await action('observe');
  if (!safeFooting(player) || !nearBed(feet(player))) return false;
  let dog = await findDog();
  if (!dog) return false;
  if (dog.distance > 3.6 && !await waitForForagingCompanion(action, player, dog, 3.6)) {
    const volume = await action('get_blocks', { center: feet(player), size: [23, 9, 23], format: 'json' });
    if (!volume || volume.stats?.unloadedChunks) return false;
    const rejected = new Set();
    for (let attempt = 0; attempt <= 5; attempt++) {
      player = await action('observe');
      dog = await findDog();
      if (!safeFooting(player) || !nearBed(feet(player), 10) || !dog) return false;
      if (dog.distance <= 3.6) break;
      if (attempt === 5) return false;
      const [dx, dy, dz] = dog.pos;
      const stops = volume.cells.filter(({ x, y, z, b }) => hasDrySupport(b)
        && nearBed([x, y + 1, z], 10) && Math.hypot(x + 0.5 - dx, y + 1 - dy, z + 0.5 - dz) <= 3.2)
        .map(({ x, y, z }) => [x, y + 1, z]);
      if (!stops.length || !await stepOut(action, player, [], undefined, 'surface', rejected,
        undefined, undefined, 45, { volume, exactTargets: stops })) return false;
    }
  }
  player = await action('observe');
  dog = await findDog();
  if (!safeFooting(player) || !dog) return false;
  const area = await action('get_blocks', { center: feet(player), size: [13, 7, 13], format: 'json' });
  if (!area || area.stats?.unloadedChunks) return false;
  const blocks = new Map(area.cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const supportedDog = ([x, y, z]) => {
    const floor = Math.round(y) - 1;
    if (Math.abs(y - (floor + 1)) > 0.05) return false;
    // The adult has a 0.42-block hitbox. Leave room for observation rounding
    // and check both columns when his paws overlap a block boundary.
    for (const dx of [x - 0.24, x + 0.24]) {
      for (const dz of [z - 0.24, z + 0.24]) {
        if (!hasDrySupport(blocks.get(`${Math.floor(dx)},${floor},${Math.floor(dz)}`))) return false;
      }
    }
    return true;
  };
  const rejected = new Set();
  const visited = [];
  for (let attempt = 0; !supportedDog(dog.pos) && attempt < 4; attempt++) {
    const [x, y, z] = dog.pos;
    const destinations = area.cells.filter(({ x: bx, y: by, z: bz, b }) => {
      const gap = Math.hypot(bx + 0.5 - x, by + 1 - y, bz + 0.5 - z);
      return hasDrySupport(b) && Math.abs(by + 1 - y) <= 2 && gap >= 3.25 && gap <= 5.5
        && nearBed([bx, by + 1, bz], 8);
    }).map(({ x: bx, y: by, z: bz }) => [bx, by + 1, bz]);
    visited.push(feet(player));
    // Let him follow onto a supported tile before issuing stay. Do not ask
    // him to sit on an edge or make a dangerous crossing to practice recall.
    if (!destinations.length || !await stepOut(action, player, visited, undefined, 'elevation', rejected,
      undefined, undefined, 35, { volume: area, exactTargets: destinations, stayNear: { pos: dog.pos, distance: 6 } })) return false;
    await setTimeout(600);
    player = await action('observe');
    dog = await findDog();
    if (!safeFooting(player) || !dog) return false;
  }
  if (!supportedDog(dog.pos) || dog.distance > 3.6) return false;
  // DOri1U: a village path is just below the route's tile, both here and at the recall stance.
  const here = routeFeet(player, area);
  const walkingArea = ([x, y, z]) => {
    // A standing player's route must not push a seated dog across a block edge.
    const occupied = new Map();
    for (const px of [Math.floor(x - 0.24), Math.floor(x + 0.24)]) {
      for (const pz of [Math.floor(z - 0.24), Math.floor(z + 0.24)]) {
        for (const py of [Math.floor(y), Math.floor(y) + 1]) {
          occupied.set(`${px},${py},${pz}`, { x: px, y: py, z: pz, b: 'minecraft:barrier' });
        }
      }
    }
    return { ...area, cells: [...area.cells, ...occupied.values()] };
  };
  const recallView = ([x, y, z], [dx, dy, dz]) => {
    const eye = [x + 0.5, y + 1.62, z + 0.5];
    const target = [dx, dy + 0.23, dz];
    // dvBkAn, kjK7qH: a lower bank can put Mushroom within reach even when our feet are farther apart.
    // The native crosshair still decides whether we can use the cue from the actual stance.
    const distance = Math.hypot(...eye.map((at, axis) => at - target[axis]));
    const beyondReach = Math.max(0, distance - 3);
    for (let sample = 1; sample < 12; sample++) {
      const block = blocks.get(eye.map((at, axis) => Math.floor(at + (target[axis] - at) * sample / 12)).join(','));
      if (hasDrySupport(block) || /:(?:crafting_table|furnace)$/.test(block ?? '')) return { open: false, beyondReach };
    }
    return { open: true, beyondReach };
  };
  const recallStances = ([dx, dy, dz]) => {
    const walkable = walkingArea([dx, dy, dz]).cells;
    const targets = area.cells.filter(({ x, y, z, b }) => {
      const fromOwner = Math.hypot(x - here[0], z - here[2]);
      const fromDog = Math.hypot(x + 0.5 - dx, y + 1 - dy, z + 0.5 - dz);
      return hasDrySupport(b) && Math.abs(y + 1 - here[1]) <= 2
        && fromDog >= 2.35 && fromDog <= 3.2 && fromOwner >= 2 && fromOwner <= 5;
    }).map(({ x, y, z }) => [x, y + 1, z]);
    // 17PSa0: step straight back when possible instead of circling behind the bed and torch.
    return targets.flatMap(target => {
      const step = dryWaypoint(walkable, here, [], target, 'surface', undefined, undefined, [target]);
      if (!step) return [];
      const view = recallView(target, [dx, dy, dz]);
      // The near face of the adult's hitbox is up to 0.21 blocks closer than its center.
      const direct = view.beyondReach <= 0.21 && String(step) === String(target);
      const margin = Math.abs(target[1] - here[1]) <= 1
        && Math.hypot(target[0] + 0.5 - dx, target[1] - dy, target[2] + 0.5 - dz) >= 2.55;
      return [{ target, ...view, direct, margin }];
    })
      .sort((first, second) => Number(second.open) - Number(first.open) || Number(second.direct) - Number(first.direct)
        || first.beyondReach - second.beyondReach
        || Number(second.margin) - Number(first.margin))
      .map(({ target }) => target);
  };
  const walkStance = async (target, seatedPosition, canWalk = safeFooting, canStop) => {
    const walked = [];
    const rejected = new Set();
    const volume = seatedPosition ? walkingArea(seatedPosition) : area;
    for (let attempt = 0; attempt < 5; attempt++) {
      let current = await action('observe');
      // The native walker can finish its input while still descending a step.
      for (let sample = 0; sample < 6 && current?.inWorld && !current.onGround
          && !current.inWater && !current.dead && current.health >= 16; sample++) {
        await setTimeout(125);
        current = await action('observe');
      }
      if (!canWalk(current)) return false;
      const at = routeFeet(current, area);
      // WbUI4S: as soon as the dog is in reach on the walk back, release him before danger closes in.
      if (canStop ? await canStop(current) : String(at) === String(target)) return true;
      if (attempt === 4) return false;
      walked.push(at);
      const stayNear = seatedPosition && { pos: seatedPosition, distance: 5 };
      const walk = exactTargets => stepOut(action, current, walked, target, 'surface', rejected,
        undefined, undefined, 45, { volume, exactTargets, stayNear });
      if (!walked.some(step => String(step) === String(target)) && await walk([target])) continue;
      // JERxas: the old stance can be under Mushroom. Walk into reach beside him instead.
      if (!canStop || !seatedPosition) return false;
      const nearby = area.cells.filter(cell => hasDrySupport(cell.b))
        .map(({ x, y, z }) => [x, y + 1, z])
        .filter(pos => {
          const view = recallView(pos, seatedPosition);
          return view.open && !view.beyondReach && !walked.some(step => String(step) === String(pos));
        });
      if (!nearby.length || !await walk(nearby)) return false;
    }
    return false;
  };
  // OzcXch and P8XqN5: clear a plant blocking either camp cue from safe footing, then aim again.
  const aimCampCue = async dogPos => {
    const aimed = await aimAtEntity(action, dog.id);
    const hit = aimed?.crosshair;
    if (hit?.id === dog.id) return true;
    if (!safeFooting(aimed) || aimed.onFire || hit?.type !== 'block' || !hit.pos
      || !/^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(hit.block)) return false;
    if (!possibleCompanionObstruction(aimed, dogPos)) return visible(action, dog.id);
    return (await action('break_block', { pos: hit.pos, maxTicks: 8 }))?.broken && visible(action, dog.id);
  };
  if (!await aimCampCue(dog.pos)) return false;
  await verify('ready');
  const beforeStay = await findDog();
  if (beforeStay?.id !== dog.id || beforeStay.distance > 3.6 || !supportedDog(beforeStay.pos)) return false;
  const stayed = await useCampCue(dog.id);
  if (stayed === undefined) return false;
  assert.ok(stayed, 'Mushroom did not accept the stay interaction');
  let triedWalk = false;
  let exercisedRecall = false;
  try {
    await verify('seated');
    // Mushroom can move between the first sighting and the Use input.
    const settled = await findDog();
    if (!settled) return false;
    // A valid walking route can still end with grass or terrain in the way.
    for (const step of recallStances(settled.pos).slice(0, 3)) {
      triedWalk = true;
      if (!await walkStance(step, settled.pos)) continue;
      if (!await aimCampCue(settled.pos)) continue;
      const waiting = await findDog();
      if (!waiting || waiting.distance < 2.27 || waiting.distance > 3.2) continue;
      await verify('waiting-at-distance');
      // SF0IIN: call from the clear stance as soon as the crosshair confirms Mushroom.
      // IDRUl8: call him from here or try the next stance. Stepping in to clear a block edge
      // left the player 1 block from Mushroom, who then had nowhere to follow.
      const recalled = await useCampCue(dog.id, { stayPut: true });
      if (recalled === undefined) continue;
      exercisedRecall = true;
      assert.ok(recalled, 'Mushroom did not accept the stay or recall interaction');
      break;
    }
  } finally {
    if (!exercisedRecall) {
      if (triedWalk) {
        const canReleaseHere = async current => {
          const seated = await findDog();
          return seated?.distance <= 3 && safeInteractionFooting(current ?? await action('observe'))
            && await visible(action, seated.id);
        };
        const seated = await findDog();
        // B8PVT0: a threat can interrupt practice while it is still safe to walk back for Mushroom.
        // zLmzzy: a walk back through leaves can fall short of the exact stance yet end beside him,
        // so look again from wherever it ended before giving up.
        assert.ok(await walkStance(here, seated?.pos, safeInteractionFooting, canReleaseHere)
          || await canReleaseHere(), 'Could not find a safe stance to release Mushroom from stay');
      }
      await useEmptyHandOnCompanion(action, uuid);
    }
  }
  if (exercisedRecall) await verify('followed');
  return exercisedRecall;
}

export async function useEmptyHandOnCompanion(action, uuid, { inPlace = false, confirmSitChange = false } = {}) {
  if (inPlace || confirmSitChange) {
    const player = await action('observe');
    // 8pVQTX: when approaching would be unsafe, give a cue only from current cover and within reach.
    inPlace ||= !safeInteractionFooting(player);
    if (!safeInteractionFooting(player, { inPlace })) return false;
  }
  if (confirmSitChange && !inPlace) {
    // Qpcpy2: a seated dog already at arm's length needs a click, not a lure and a second turn.
    const close = await action('get_entities', { type: DOG, radius: Math.ceil(COMPANION_APPROACH.stopDistance) });
    const seated = close?.entities?.some(dog => dog.uuid === uuid && dog.sitting && dog.health > 0
      && dog.distance <= COMPANION_APPROACH.stopDistance);
    if (!seated) {
      await showCompanionRecallFood(action);
      if (await aimAtDog(action, uuid) === undefined) return false;
    }
  }
  await selectEmptyHand(action);
  if (confirmSitChange) {
    // VuOAb2: read Mushroom's pose before the final aim so Use follows the crosshair check immediately.
    let target = await aimAtDogInPlace(action, uuid, { inPlace });
    if (typeof target?.dog.sitting !== 'boolean' || target.dog.sleeping || target.owner.onFire
        || target.owner.mainHand?.count) return false;
    const { id, sitting } = target.dog;
    const cue = { entityId: id };
    const options = { retryOutOfRange: false };
    let used = await action('interact_entity', cue, options);
    if (used?.status === 'out_of_range') {
      // A5wdhw: close on the dog himself after a range miss, then aim again from reach.
      if (inPlace) return false;
      const player = await action('observe');
      if (!safeInteractionFooting(player) || player.onFire) return false;
      if (!(await action('go_to', { ...cue, ...COMPANION_APPROACH }))?.arrived) return false;
      target = await aimAtDogInPlace(action, uuid, { inPlace });
      if (target?.dog.id !== id || target.dog.sitting !== sitting || target.dog.sleeping || target.owner.onFire
          || target.owner.mainHand?.count) {
        return false;
      }
      used = await action('interact_entity', cue, options);
      if (used?.status === 'out_of_range') return false;
    }
    for (let check = 0; check < 6; check++) {
      await setTimeout(100);
      const view = await action('get_entities', { type: DOG, radius: Math.ceil(COMPANION_USE_RANGE) });
      const after = view?.entities?.find(dog => dog.uuid === uuid && dog.id === id);
      if (after?.sitting === !sitting) return true;
    }
    return false;
  }
  const entityId = await aimAtDog(action, uuid, { inPlace, emptyHand: true });
  if (entityId === undefined) return false;
  const used = await action('interact_entity', { entityId });
  if (inPlace) return used?.success === true;
  assert.ok(used?.success, 'Mushroom did not accept the stay or recall interaction');
  return true;
}

export async function askCompanionToStay(action, uuid, { mat, seen } = {}) {
  const findDog = async () => (await action('get_entities', { type: DOG, radius: 8 }))?.entities
    .find(dog => dog.uuid === uuid && dog.health >= 9);
  // zJ6X6a: use the entrance sighting while clearing the hand. Check
  // Mushroom's current pose and the crosshair again at the actual cue.
  const dog = seen?.uuid === uuid && seen.health >= 9 ? seen : await findDog();
  if (dog?.sitting !== false || dog.sleeping !== false || dog.recentlyHurt) return false;
  const onMat = (dog, radius = 0.9) => dog && Math.hypot(dog.pos[0] - mat[0] - 0.5,
    dog.pos[1] - mat[1], dog.pos[2] - mat[2] - 0.5) <= radius;
  if (mat) {
    const owner = await action('observe');
    if (!safeInteractionFooting(owner)) return false;
    const { x, y, z } = owner.position;
    if (Math.hypot(x - mat[0] - 0.5, y - mat[1], z - mat[2] - 0.5) > 2.9) return false;
    if (!onMat(dog)) {
      if (!count(await action('get_inventory'), FIELD_GUIDE)
          || !await selectEmptyHand(action, { optional: true })) return false;
      if (!(await action('interact_block', { pos: mat, face: 'up' }))?.success) return false;
      await hold(action, FIELD_GUIDE);
      for (let attempt = 0; attempt < 4 && !onMat(await findDog()); attempt++) {
        const id = await aimAtDog(action, uuid, { inPlace: true });
        if (id === undefined || !(await action('interact_entity', { entityId: id }))?.success) continue;
        for (let check = 0; check < 16 && !onMat(await findDog(), 0.55); check++) await setTimeout(200);
        await setTimeout(200);
        break;
      }
    }
  }
  if (!await selectEmptyHand(action, { optional: true })) return false;
  // The guide sends Mushroom to the mat. The first empty-hand use may clear
  // that camp order before a second use can put him into a durable sit.
  for (let press = 0; press < (mat ? 2 : 1); press++) {
    // D5499F: use the pose we just aimed at. Rechecking the hand and finding
    // Mushroom again can leave him out of sight below the lip of the ravine.
    const ready = mat ? await findDog() : (await aimAtDogInPlace(action, uuid))?.dog;
    if (ready?.sleeping !== false || ready.health < 9 || ready.recentlyHurt || (mat && !onMat(ready))) return false;
    if (awakeAndSeated(ready)) return true;
    if (mat && !(ready.distance <= 3.3)) return false;
    if (!(await action('interact_entity', { entityId: ready.id }))?.success) return false;
    for (let check = 0; check < (mat ? 1 : 5); check++) {
      await setTimeout(100);
      const stayed = await findDog();
      if (awakeAndSeated(stayed)) {
        if (!mat) return true;
        await setTimeout(350);
        const settled = await findDog();
        if (awakeAndSeated(settled) && onMat(settled, 1.6)) return true;
        await recallNearbySeatedCompanion(action, uuid);
        return false;
      }
    }
  }
  return false;
}

export async function retryCompanionStay(action, camp, survey, uuid) {
  // 9Exrre and ZCCpr1: after a missed Stay cue, step closer on dry ground before trying again.
  const findDog = async () => (await action('get_entities', { type: DOG, radius: 8 }))?.entities
    .find(entity => entity.uuid === uuid);
  const readyToStay = dog => dog?.pos && !dog.sleeping && !dog.recentlyHurt && dog.health >= 9;
  const player = await action('observe');
  let companion = await findDog();
  if (!safeInteractionFooting(player, { inPlace: true }) || player.onFire || !sameTile(feet(player), camp)
      || !readyToStay(companion)) return false;
  const distance = ([x, y, z], [dx, dy, dz]) => Math.hypot(x + 0.5 - dx, y - dy, z + 0.5 - dz);
  const fromCompanion = tile => distance(tile, companion.pos);
  // MfU089, QO06E8: Mushroom can cross the camp boundary while we walk. Call him back
  // from our current footing and check the original camp before asking him to stay.
  const recall = async owner => {
    if (!owner?.position || companion.sitting) return false;
    const { x, y, z } = owner.position;
    const recallRange = CAMP_STAY_RADIUS - distance(camp, [x, y, z]);
    if (recallRange <= 0 || !await showCompanionRecallFood(action)
        || !await waitForForagingCompanion(action, owner, companion, recallRange, { stableArrival: true })) return false;
    companion = await findDog();
    return readyToStay(companion) && fromCompanion(camp) <= CAMP_STAY_RADIUS;
  };
  if (fromCompanion(camp) > CAMP_STAY_RADIUS) {
    if (!await recall(player)) return false;
    if (!companion.sitting && await askCompanionToStay(action, uuid, { seen: companion })) return true;
  }
  if (companion.sitting) return true;
  // nQu3RQ: a single step can leave the rim between us and Mushroom.
  // Approach on reversible level ground, then follow those same steps back.
  const path = [camp];
  try {
    while (path.length <= CAMP_STAY_RADIUS) {
      const here = path.at(-1);
      const nearer = survey.nextSteps(here).filter(tile => tile[1] === camp[1]
        && fromCompanion(tile) < fromCompanion(here) && !path.some(step => sameTile(step, tile))
        && survey.nextSteps(tile).some(back => sameTile(back, here)))
        .sort((a, b) => fromCompanion(a) - fromCompanion(b))[0];
      if (!nearer) return false;
      // 8sM8Iq: lead with food on the approach. Mushroom can follow a scent off the rim in a single step.
      await showCompanionRecallFood(action);
      const owner = await action('observe');
      if (!safeInteractionFooting(owner, { singleStep: true }) || owner.onFire || !await walkFlat(action, nearer)) return false;
      path.push(nearer);
      companion = await findDog();
      if (!readyToStay(companion)) return false;
      if (fromCompanion(camp) > CAMP_STAY_RADIUS && !await recall(await action('observe'))) return false;
      if (companion.sitting || await askCompanionToStay(action, uuid, { seen: companion })) return true;
    }
    return false;
  } finally {
    for (const step of path.slice(0, -1).reverse()) {
      assert.ok(await walkFlat(action, step), 'Could not return to the surveyed entrance');
    }
  }
}

export async function wakeQuarryCompanion(action, uuid, { stayOnLanding = false } = {}) {
  const entityId = await aimAtDog(action, uuid, { sleeping: true, inPlace: stayOnLanding });
  if (entityId === undefined || !await selectEmptyHand(action, { optional: true })) return;
  const observeDog = async () => (await action('get_entities', { type: DOG, radius: 4 }))?.entities
    .find(dog => dog.uuid === uuid && dog.id === entityId && dog.health > 0);
  const player = await action('observe');
  if (!safeInteractionFooting(player) || player.crosshair?.id !== entityId || (await observeDog())?.sleeping !== true) return;
  if (!(await action('interact_entity', { entityId }))?.success) return;

  // Leave time for the first Use to reach the server. If it woke him, another
  // Use would issue a sit command. Otherwise the second Use must follow within eight ticks.
  await setTimeout(90);
  let dog = await observeDog();
  if (dog?.sleeping === false) return dog;
  if (dog?.sleeping !== true || !(await action('interact_entity', { entityId }))?.success) return;
  for (let check = 0; check < 4; check++) {
    await setTimeout(90);
    dog = await observeDog();
    if (dog?.sleeping === false) return dog;
  }
}

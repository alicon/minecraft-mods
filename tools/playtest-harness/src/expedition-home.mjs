import { askReach, needsClearance } from './expedition-target-reach.mjs';
import { openWorkbench, planksFromWood } from './expedition-crafting.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { ExpeditionLoadoutRecoveryBlocked, ExpeditionStall } from './expedition-checkpoint.mjs';
import { companionPrerequisiteError } from './expedition-invariants.mjs';
import { hasCompanionWalkRoute, supportsPaws, standingTile } from './expedition-companion-tether.mjs';
import { clearPowderSnow } from './expedition-dig-out.mjs';
import { visibleBlockCenters } from './expedition-field-vision.mjs';
import { doIdleWork, IDLE_WORK_THREAT_RANGE, safeIdleWork } from './expedition-idle-work.mjs';
import { withPlayerShelterGoal } from './expedition-player-monitor.mjs';
import { withScentTargets } from './expedition-scent-follow.mjs';
import {
  SWIM_TICKS_PER_BLOCK, WALK_TICKS_PER_BLOCK,
  adjacentCanopyExit, buildingSpotsWithGroundCover, canopyBlock, canopyLanding, CHAMBER_MASONRY, DOORWAY_OBSTRUCTION, dryStepKey, dryWaypoint, exitObstruction, GROUND_COVER, hasDrySupport, hasStrongholdSupport, hasPlacedBed, isolatesLeaf, isWaterColumnBlock, nearbyBuildingSpots, waterSideSpots, workbenchNotches,
  dugoutStone, planShelterStep, gap, MAX_WALK_SEGMENT, overlapsFootprint, straightWalkLength, walkedBetween, missingQuarryExitSupport, nearestCover, pickupNeighbors, planCoveredExit, planEmergencyDugout, powderSnowExit, quarryBlock, quarryLandingIsClear, quarryStep, quarrySurfaceLandings, SCOUTING_ROCK, TALL_COVER, TERRACOTTA_OR_SANDSTONE,
  hazardClearance, saferHazardStep, seesAnyBlock, scoutingDescent, exposedPillarDirt, pillarDirtSteps, scoutingPillarExit, scoutingStairExit, pillarSummitDig, shoreDropEntries, SWIM_WARNING_DISTANCE, uphillScoutingStep, wadeExit, waterExitWaypoint, waterlineBranch, waterlineStep, withinPickupWidth,
} from './expedition-navigation.mjs';
import { craftTorchBatch, craftTorchPlanks } from './expedition-torches.mjs';
import { recallNearbySeatedCompanion, wakeQuarryCompanion } from './expedition-gear.mjs';
import { campCookingFuel, charcoalFuel, cookExpeditionMutton, FURNACE_COOK_TICKS, makeExpeditionCharcoal, openFurnace, planksForIron, safeCampCooking, smeltExpeditionIron } from './expedition-furnace.mjs';
import { canOpenPassage, chestDoor, enterShelter, findShelteredBed, leaveShelter, SHELTER_BED_SCAN_RADIUS, shelteredBed, shelterExitBeside, useShelterDoor, nearestFenceGate, openFenceGate } from './expedition-shelter.mjs';
import { withControllerWheel } from './expedition-wheel.mjs';

import { resetWalkProgress, terrainBlocked, walkResult, walkTowardGoal, withWalkRecovery } from './walk-progress.mjs';

const WOOD_TYPES = ['oak', 'birch', 'spruce', 'acacia', 'dark_oak', 'jungle', 'cherry', 'pale_oak', 'mangrove'];
export const WOOD_LOGS = WOOD_TYPES.map(wood => `${wood}_log`);
const BLOCK_REACH = 4.1;
const WOOL = /^minecraft:(.+)_wool$/;
const STRING = 'minecraft:string';
const WHITE_WOOL = 'minecraft:white_wool';
const VANILLA_BED = /^minecraft:\w+_bed$/;
const MUTTON = 'minecraft:mutton';
const INK_SAC = 'minecraft:ink_sac';
const FIELD_GUIDE = 'mushroom_yorkie:field_guide';
export const NEUTRAL_ATTACKER = /polar_bear|wolf|iron_golem|bee|llama|panda|piglin|enderman|goat|dolphin/;
const DOG = 'mushroom_yorkie:mushroom_yorkie';
const PICKAXE = 'minecraft:wooden_pickaxe';
const STONE_PICKAXE = 'minecraft:stone_pickaxe';
const DIGGABLE = /^minecraft:(?:grass_block|dirt|mud|coarse_dirt|rooted_dirt|dirt_path|podzol|mycelium|sand|red_sand|gravel|clay|soul_sand|snow_block)$/;
const MINEABLE = /^minecraft:(?:stone|cobblestone|end_stone|furnace|deepslate|tuff|andesite|diorite|granite|smooth_basalt|(?:deepslate_)?(?:coal|copper|iron|gold|lapis|redstone|diamond)_ore|obsidian|iron_door|iron_bars|spawner|(?:infested_)?(?:cracked_|mossy_|chiseled_)?stone_bricks|infested_(?:stone|cobblestone|deepslate))$/;
const requiresPickaxe = block => MINEABLE.test(block) || TERRACOTTA_OR_SANDSTONE.test(block);
const CHOPPABLE = /^minecraft:(?:crafting_table|\w+_(?:log|wood|planks))$/;
export const SOFT_VEGETATION = /(?:_leaves|:(?:vine|short_grass|tall_grass|fern|large_fern))$/;
const FRACTIONAL_ROUTE_SUPPORT = new Map([['minecraft:dirt_path', 0.9], ['minecraft:mud', 0.875], ['minecraft:soul_sand', 0.875]]);
const WOODEN_DOOR = /^minecraft:(?!(?:iron|\w*copper)_door$)\w+_door$/;
const WOODEN_FENCE = /^minecraft:(?!nether_brick_)\w+_fence$/;
const TOOL_TIERS = ['netherite', 'diamond', 'iron', 'stone', 'wooden'];
const COBBLESTONE = 'minecraft:cobblestone';
const FURNACE = 'minecraft:furnace';
const CHEST = 'minecraft:chest';
const RAW_IRON = 'minecraft:raw_iron';
const IRON_INGOT = 'minecraft:iron_ingot';
export const MAX_IRON_QUARRY_STEPS = 64;
const IRON_PROSPECTING_Y = 16;
const SHALLOW_PROSPECTING_Y = 48;
const PICKAXE_EXIT_RESERVE = 8;
const MAX_IRON_BRANCH_STEPS = 12;
const MAX_STALLED_IRON_TURNS = 190;
const MAX_IRON_TURNS = 760;
const COAL = 'minecraft:coal';
const CHARCOAL = 'minecraft:charcoal';
const SHIELD = 'minecraft:shield';
const IRON_PICKAXE = 'minecraft:iron_pickaxe';
const IRON_RECIPES = [
  [IRON_PICKAXE, 3], ['minecraft:bucket', 3], [SHIELD, 1],
];
const SWORDS = TOOL_TIERS.map(tier => `minecraft:${tier}_sword`);
const IRON_SWORD = 'minecraft:iron_sword';
const STONE_SWORD = 'minecraft:stone_sword';
const EXPEDITION_SWORD_DURABILITY = 40;
export const ARCHER = /:(?:skeleton|stray|bogged|parched|pillager)$/;
export const ARCHER_WARNING_DISTANCE = 16;
const EXTENDED_RETREAT_DISTANCE = 16;
const isRangedThreat = threat => ARCHER.test(threat.type) || threat.type === 'minecraft:witch';
export const ZOMBIE = /^minecraft:(?:zombie|husk|zombie_villager)$/;
const HOSTILE_MOUNT = /^minecraft:(?:zombie_horse|skeleton_horse|ravager|hoglin)$/;
const MOUNTED_RIDER = /^minecraft:(?:zombie|husk|zombie_villager|skeleton|stray|bogged|parched|piglin|pillager)$/;
const SCOUT_WALKS_BEFORE_ROUTE_CHOICE = 12;
const SCOUT_GROUND_RANGE = 4;
const RETURNED_RISE_RANGE = 8;
const LIVESTOCK_HUNT_RANGE = 6;
const HUNT_STOP_DISTANCE = 1.65;
const NEARBY_FLOCK_RANGE = 20;
const SCOUT_SIGHTING_ROUNDS = 6;
// EORNip: at least this many grass blocks in a scout survey count as grassland, and this far past it is too far.
const PASTURE_GRASS_BLOCKS = 16;
const PASTURE_LEASH = 64;
const LIVESTOCK_REAPPROACH_GAIN = 12;
const LIVESTOCK_REAPPROACH_MOVEMENT = 8;
const MAX_WOOL_SCOUT_ROUNDS = 400;
const hasScoutingHealth = player => player.health > 4;
const WOOL_SCOUT_ROUNDS_AFTER_SHELTER = 200;
const WOOL_SCOUT_FINISH_FLOCK_ROUNDS = 32;
const CAMP_WORK_END = 11_900;
export const FIELD_CAMP_WORK_END = 11_500;
// sFcLp3: a wool scout with full health dug in at 11,647 and sat out 11,000 ticks, spending the
// stage window on the dark. Hostiles spawn from ~13,000, so a player keeps looking until the
// light is nearly gone and digs in then (a dugout takes ~150 ticks).
export const WOOL_SCOUT_DIG_IN = 12_000;
// WOj3WP: gather timber within the same radius used to pack supplies at camp.
const CAMP_SUPPLY_RADIUS = 12;
const CAMP_FURNACE_HANDLING_TICKS = 200;
const SWIM_STROKE_TICKS = 14;
const BACKUP_MEAT = {
  'minecraft:chicken': 'minecraft:chicken',
  'minecraft:cow': 'minecraft:beef',
  'minecraft:pig': 'minecraft:porkchop',
  'minecraft:rabbit': 'minecraft:rabbit',
};
const compareLivestockApproach = (a, b, playerY) =>
  a.distance - b.distance + 2 * (Math.abs(a.pos[1] - playerY) - Math.abs(b.pos[1] - playerY));
const POLAR_BEAR = 'minecraft:polar_bear';
const POLAR_BEAR_CLEARANCE = 18;
const GOLDEN_CARROT = 'minecraft:golden_carrot';
const BREAD = 'minecraft:bread';
const MELON_SLICE = 'minecraft:melon_slice';
const HAY_BALE = 'minecraft:hay_block';
// vs4zYS: follow surveyed food up to 24 blocks from the door, but scout blindly only within 16.
const SHELTER_SCOUT_RADIUS = 16;
const SHELTER_PROVISION_RADIUS = 24;
const CAMP_DEPARTURE_CUTOFF = 9_000;
const shelterWorkThreatened = player => player.threats?.some(threat => threat.distance <= 8);
const nearShelter = (pos, entrance) =>
  Math.hypot(...pos.map((coordinate, axis) => coordinate - entrance[axis])) <= SHELTER_PROVISION_RADIUS;
const SWEET_BERRIES = 'minecraft:sweet_berries';
const RAW_FISH = ['minecraft:cod', 'minecraft:salmon'];
const VEGETABLES = ['minecraft:potato', 'minecraft:carrot', 'minecraft:beetroot'];
const PRODUCE = ['minecraft:apple', SWEET_BERRIES, MELON_SLICE, ...VEGETABLES];
const BACKUP_FOOD = [...Object.values(BACKUP_MEAT), ...RAW_FISH, ...PRODUCE];
const COOKED_FOOD = [
  'minecraft:cooked_mutton', 'minecraft:cooked_beef', 'minecraft:cooked_porkchop', 'minecraft:cooked_chicken',
  'minecraft:cooked_cod', 'minecraft:cooked_salmon', 'minecraft:cooked_rabbit',
];
const PREPARED_FOOD = [...COOKED_FOOD, BREAD, 'minecraft:baked_potato'];
// Y7KxBN: the last ready meal may be a spare in the pack, including food for the player alone.
export const PREPARED_PLAYER_FOOD = [...PREPARED_FOOD, GOLDEN_CARROT];
const PLAYER_FOOD = [
  MUTTON, ...Object.values(BACKUP_MEAT), ...COOKED_FOOD, 'minecraft:apple', ...RAW_FISH, GOLDEN_CARROT,
  BREAD, SWEET_BERRIES, MELON_SLICE, ...VEGETABLES, 'minecraft:baked_potato',
];
// Feed Mushroom the portion the player does not use for their own recovery first.
const DOG_FOOD = ['minecraft:rotten_flesh', ...PLAYER_FOOD];
const RECALL_FOOD = [MUTTON, ...Object.values(BACKUP_MEAT), ...COOKED_FOOD, ...RAW_FISH];
const FEEDING_SEARCH_RADIUS = 24;
// VSphO5: a snow-block wall stood between the player and Mushroom for eight minutes; snow is terrain like dirt.
const FEEDING_OBSTRUCTION = /^minecraft:(?:stone|andesite|diorite|granite|dirt|grass_block|snow_block|snow)$/;
const WOOL_DYES = {
  white: { 'minecraft:lily_of_the_valley': 1, 'minecraft:bone_meal': 1 },
  black: { [INK_SAC]: 1 },
  // Bm6nvI: two tall flowers of the same kind yield enough dye for all three bed wool blocks.
  magenta: { 'minecraft:lilac': 2, 'minecraft:allium': 1 },
  pink: { 'minecraft:peony': 2, 'minecraft:pink_tulip': 1, 'minecraft:pink_petals': 1 },
  blue: { 'minecraft:cornflower': 1 },
  light_blue: { 'minecraft:blue_orchid': 1 },
  orange: { 'minecraft:orange_tulip': 1 },
  // zP6czl: use nearby wildflowers to match bed wool before chasing another sheep.
  yellow: { 'minecraft:dandelion': 1, 'minecraft:sunflower': 2, 'minecraft:wildflowers': 1 },
  red: { 'minecraft:poppy': 1, 'minecraft:red_tulip': 1, 'minecraft:rose_bush': 2 },
  light_gray: { 'minecraft:oxeye_daisy': 1, 'minecraft:azure_bluet': 1, 'minecraft:white_tulip': 1 },
  brown: { 'minecraft:cocoa_beans': 1 },
};
// bcODq9: scout the harvestable block for each dye ingredient, even when its drop has a different ID.
const DYE_SOURCE_BLOCKS = { 'minecraft:cocoa_beans': 'minecraft:cocoa' };
const DYE_HARVEST_REACH = 3.6;

export const EARLIEST_NATIVE_BEDTIME = 12_542;
const BED_REACH = 3;

export function isBedtime(player) {
  return player?.dimension === 'minecraft:overworld'
    && player.timeOfDay >= EARLIEST_NATIVE_BEDTIME && player.timeOfDay < 23_460;
}

export async function lookAlongWalk(action, player) {
  const watchGround = ['minecraft:the_end', 'minecraft:the_nether'].includes(player?.dimension)
    || player?.threats?.some(threat => threat.type === 'minecraft:enderman' && threat.distance <= 18);
  // 0h0Jci: a daylight Enderman 10 blocks out was missing from the bridge threat list, the level look
  // aggravated it and it killed the player in three hits. A player never meets an Enderman's eyes: check
  // for one in any light and keep the camera on the ground.
  const endermen = !watchGround
    ? await action('get_entities', { type: 'enderman', radius: 32, max: 8 })
    : null;
  await action('look', { pitch: watchGround || endermen?.entities?.length ? 26 : 4 });
}

export function isDistantDaylightSpider(player, threat) {
  return threat.type === 'minecraft:spider' && !isBedtime(player) && threat.distance > 3;
}

function isImmediateShelterThreat(threat) {
  return threat.distance <= 7 || threat.lineOfSight !== false;
}

export function careReturnNeedsCover(player, bed) {
  if (player.dimension !== 'minecraft:overworld' || !Number.isFinite(player.timeOfDay)
      || player.timeOfDay >= 23_500) return false;
  const remaining = Math.hypot(player.position.x - bed[0] - 0.5, player.position.z - bed[2] - 0.5);
  return remaining > 24 && player.timeOfDay + remaining * 8 >= 12_250;
}

function count({ slots }, item) {
  return slots.reduce((total, stack) => total + (stack.id === item ? stack.count : 0), 0);
}

export function expeditionPlayerMeal(inventory) {
  return [...COOKED_FOOD, GOLDEN_CARROT, ...PLAYER_FOOD].find(item => count(inventory, item));
}

// B0FzLw: below seven food the player is a few minutes from starving; eating comes before any reserve.
export const starvingMeal = player => Number.isFinite(player?.food) && player.food <= 6;

export function expeditionPlayerFoodCount({ slots }) {
  return slots.reduce((total, stack) => total + (PLAYER_FOOD.includes(stack.id) ? stack.count : 0), 0);
}

export function dogMealCount(inventory) {
  return inventory.slots.reduce((total, stack) => total + (DOG_FOOD.includes(stack.id) ? stack.count : 0), 0);
}

export function companionRecallFood(inventory) {
  return inventory?.slots && RECALL_FOOD.find(food => count(inventory, food));
}

export function spareExpeditionMeal(inventory) {
  if (dogMealCount(inventory) <= 1) return;
  return [...PREPARED_FOOD, ...BACKUP_FOOD, MUTTON, GOLDEN_CARROT].find(item => count(inventory, item));
}

export async function packRecoveryMeal(action) {
  const { slots } = await action('get_inventory');
  const meals = slots.filter(stack => DOG_FOOD.includes(stack.id));
  if (!meals.length || meals.some(stack => stack.slot >= 9)) return;
  const free = Array.from({ length: 27 }, (_, index) => index + 9)
    .find(slot => !slots.some(stack => stack.slot === slot));
  if (free === undefined) return;
  await action('stop', { closeScreen: true });
  await action('click_slot', { slot: free, action: 'swap', hotbar: meals[0].slot });
}

export function woolColor(inventory) {
  const colors = new Set(inventory.slots.map(({ id }) => WOOL.exec(id)?.[1]).filter(Boolean));
  return [...colors].find(color => count(inventory, `minecraft:${color}_wool`) >= 3);
}

function woolCount({ slots }) {
  return slots.reduce((total, stack) => total + (WOOL.test(stack.id) ? stack.count : 0), 0);
}

// xES9fS: young livestock cannot drop meat, wool or leather. Older bridges omit age.
export function canYieldDrops(entity) {
  return !entity.baby;
}

// xntPl7: with 2 white wool carried, the nearest sheep was gray and left no bed to craft.
// Hunt the color already carried most; take another sheep only when none is in reach.
// agXauS: with 1 white wool it walked past black sheep 9 blocks off toward a lone white one 61 blocks
// off, which could not finish a bed. Switch when another color in view can finish one sooner.
export function pickWoolSheep(inventory, sheep) {
  const woolly = sheep.filter(entity => canYieldDrops(entity) && !entity.sheared);
  const carried = inventory.slots.map(({ id }) => WOOL.exec(id)?.[1]).filter(Boolean)
    .sort((a, b) => count(inventory, `minecraft:${b}_wool`) - count(inventory, `minecraft:${a}_wool`));
  const match = carried.map(color => woolly.find(entity => entity.color === color)).find(Boolean);
  if (!match) return woolly[0];
  // How far off the last sheep needed for a bed of this color is; each sheep is good for one wool.
  const reach = color => {
    const distances = woolly.filter(entity => entity.color === color).map(entity => entity.distance)
      .sort((a, b) => a - b);
    return distances[2 - count(inventory, `minecraft:${color}_wool`)] ?? Infinity;
  };
  let best = match.color;
  for (const { color } of woolly) {
    if (color && reach(color) < reach(best)) best = color;
  }
  return woolly.find(entity => entity.color === best);
}

function availableDye(inventory, color) {
  // EICe7L: count the dye each ingredient yields when choosing how to finish a bed.
  return count(inventory, `minecraft:${color}_dye`)
    + Object.entries(WOOL_DYES[color]).reduce((total, [item, yieldCount]) => total + count(inventory, item) * yieldCount, 0);
}

export async function matchWoolWithDye(action, craft, inventory) {
  if (woolCount(inventory) < 3) return;
  const options = Object.keys(WOOL_DYES).map(color => {
    const wool = `minecraft:${color}_wool`;
    const dye = `minecraft:${color}_dye`;
    const missing = 3 - count(inventory, wool);
    return { color, wool, dye, missing };
  }).filter(option => option.missing > 0 && availableDye(inventory, option.color) >= option.missing)
    .sort((a, b) => a.missing - b.missing);
  const recipe = options[0];
  if (!recipe) return;
  let made = count(inventory, recipe.dye);
  while (made < recipe.missing) {
    // Native crafting can select a different yield as each ingredient runs out.
    await craft(recipe.dye, 1);
    const stock = count(await action('get_inventory'), recipe.dye);
    assert.ok(stock > made, 'The native dye recipe did not increase the dye stock');
    made = stock;
  }
  for (let dyed = 0; dyed < recipe.missing; dyed++) await craft(recipe.wool, 1);
  const after = await action('get_inventory');
  assert.ok(count(after, recipe.wool) >= 3, 'The native dye recipe did not produce three matching blocks');
  return recipe.color;
}

const dyeSources = (() => {
  const sources = new Map();
  for (const [color, ingredients] of Object.entries(WOOL_DYES)) {
    for (const [drop, dyeYield] of Object.entries(ingredients)) {
      if (drop === 'minecraft:bone_meal' || drop === INK_SAC) continue;
      sources.set(DYE_SOURCE_BLOCKS[drop] ?? drop, { drop, color, dyeYield });
    }
  }
  return sources;
})();

function bedColorSupply(stock, incomingColor) {
  const supply = new Map(Object.keys(WOOL_DYES).map(color =>
    [color, availableDye(stock, color) + count(stock, `minecraft:${color}_wool`) + (color === incomingColor ? 1 : 0)]));
  return { supply, ready: [...supply.values()].some(n => n >= 3) };
}

// cdJLIG: pocket a full bed color on the way to sheep if the whole patch is within reach.
export function bedDyePatch(player, cells, stock, tried) {
  const { supply, ready } = bedColorSupply(stock);
  if (!ready) return reachableBedDye(player, cells, supply, tried);
}

async function canMatchLastWool(action, player, stock, color, tried) {
  const { supply, ready } = bedColorSupply(stock, color);
  if (ready) return true;
  const width = 2 * Math.ceil(DYE_HARVEST_REACH) + 1;
  const patch = await action('get_blocks', { center: feet(player), size: [width, width, width], format: 'json' });
  return Boolean(reachableBedDye(player, patch?.cells ?? [], supply, tried));
}

function reachableBedDye(player, cells, supply, tried) {
  const { x, y, z } = player.position;
  const nearby = [];
  for (const cell of cells) {
    const source = dyeSources.get(cell.b);
    if (!source) continue;
    const pos = [cell.x, cell.y, cell.z];
    const distance = Math.hypot(cell.x + 0.5 - x, cell.y + 0.5 - y, cell.z + 0.5 - z);
    if (distance >= DYE_HARVEST_REACH || tried.has(String(pos))) continue;
    // Count only the base of a double flower.
    if (source.dyeYield > 1 && cells.some(c => c.b === cell.b && c.x === cell.x
        && c.z === cell.z && c.y === cell.y - 1)) continue;
    supply.set(source.color, supply.get(source.color) + source.dyeYield);
    nearby.push({ ...source, name: cell.b, pos, distance });
  }
  return nearby.filter(source => supply.get(source.color) >= 3).sort((a, b) => a.distance - b.distance)[0];
}

export async function findDyeSource(action, player, stock, tried, currentTarget) {
  const sources = dyeSources;
  const { x, y, z } = player.position;
  const score = ({ color, dyeYield, distance }) => {
    const wool = count(stock, `minecraft:${color}_wool`);
    const shortage = Math.max(0, 3 - wool - availableDye(stock, color) - dyeYield);
    return distance + shortage * 5;
  };
  const scan = async (radius, maxDistance = Infinity) => {
    const observed = await action('scan_blocks', { blocks: [...sources.keys()], radius, max: 12 });
    return observed?.matches?.flatMap(({ name, positions }) => positions.map(pos => ({
      name, pos, ...sources.get(name),
      distance: Math.hypot(pos[0] + 0.5 - x, pos[1] - y, pos[2] + 0.5 - z),
    }))).filter(({ pos, distance }) => {
      if (distance >= maxDistance || tried.has(String(pos))) return false;
      // o5OFml: allow one block of elevation per horizontal block on a distant approach.
      const rise = Math.abs(pos[1] - y);
      return rise < 3 || rise <= Math.hypot(pos[0] + 0.5 - x, pos[2] + 0.5 - z);
    }).sort((a, b) => score(a) - score(b))[0];
  };
  // siEeiN: check harvest distance before taking another step toward a distant dye source.
  const reachable = await scan(Math.ceil(DYE_HARVEST_REACH), DYE_HARVEST_REACH);
  if (reachable) return reachable;
  if (!currentTarget) return scan(24);
  // LNC0U0: a capped wide scan can miss a closer flower. Switch only for a better approach.
  const [fx, fy, fz] = currentTarget.pos;
  const distance = Math.hypot(fx + 0.5 - x, fy - y, fz + 0.5 - z);
  const nearby = await scan(11);
  return nearby && score(nearby) < score({ ...currentTarget, distance }) - 0.75 ? nearby : currentTarget;
}

async function collectDyeSource(action, source) {
  // Either half of a tall flower can turn up in the scan. Harvest its base.
  const [x, y, z] = source.pos;
  const below = await action('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
  const base = below?.cells?.some(block => block.x === x && block.y === y - 1 && block.z === z && block.b === source.name);
  const pos = base ? [x, y - 1, z] : source.pos;
  if (!(await action('break_block', { pos, maxTicks: 45 }))?.broken) return;
  await setTimeout(180);
  const drops = await action('get_entities', { type: 'item', radius: 5 });
  const item = drops?.entities.find(candidate => candidate.item?.id === source.drop);
  if (item) await action('go_to', { entityId: item.id, stopDistance: 0.3, maxTicks: 30 });
}

export async function hold(action, item, { allowConsumed = false } = {}) {
  const inventory = await action('get_inventory');
  const stack = inventory.slots.filter(entry => entry.id === item)
    .sort((first, second) => durability(second) - durability(first))[0];
  if (!stack && allowConsumed) return false;
  assert.ok(stack, `Missing ${item}`);
  let slot = stack.slot;
  if (slot >= 9) {
    const menu = await action('get_container');
    const carried = menu?.slots.find(entry => entry.section === 'player' && entry.invSlot === slot);
    if (!carried && allowConsumed && !count(await action('get_inventory'), item)) return false;
    assert.ok(carried, `Cannot move ${item} to the hotbar`);
    // Keep a weapon ready over tools (G5VuR0), and tools over ordinary blocks (VY5KkT).
    // Equal priority can reuse the working slot, e.g. a full bucket replacing an empty one.
    const taken = new Map(inventory.slots.filter(entry => entry.slot < 9).map(entry => [entry.slot, entry.id]));
    const priority = id => /_(sword|axe)$|:shield$/.test(id) ? 2
      : /_(pickaxe|shovel|hoe)$|ender_eye|torch|bucket/.test(id) ? 1 : 0;
    const hotbar = Array.from({ length: 9 }, (_, index) => index);
    slot = priority(item) >= priority(taken.get(inventory.selectedSlot)) ? inventory.selectedSlot
      : hotbar.find(index => !taken.has(index)) ?? hotbar.find(index => !priority(taken.get(index)))
        ?? hotbar.find(index => priority(taken.get(index)) < 2) ?? inventory.selectedSlot;
    // zzrWbH: if a tool has to leave the hotbar, stow the weakest copy of its kind.
    const [, material, kind] = /^minecraft:(\w+)_(sword|axe|pickaxe|shovel|hoe)$/.exec(taken.get(slot)) ?? [];
    const rank = TOOL_TIERS.indexOf(material);
    if (rank >= 0) {
      for (const tier of TOOL_TIERS.slice(rank + 1)) {
        slot = hotbar.find(index => taken.get(index) === `minecraft:${tier}_${kind}`) ?? slot;
      }
    }
    await action('click_slot', { slot: carried.slot, action: 'swap', hotbar: slot });
  }
  let selected = await action('select_slot', { slot });
  // A hotbar pick can report before the hand updates (dgApyn died on an undefined hand while reaching for a torch):
  // look again once before deciding the item is not there.
  if (selected?.mainHand?.id !== item) {
    await setTimeout(100);
    selected = await action('select_slot', { slot });
  }
  if (selected?.mainHand?.id !== item && allowConsumed && !count(await action('get_inventory'), item)) return false;
  assert.equal(selected?.mainHand?.id, item);
  return true;
}

function durability(stack) {
  return (stack.maxDamage ?? 0) - (stack.damage ?? 0);
}

function blockCenter([x, y, z]) {
  return [x + 0.5, y, z + 0.5];
}

function feet(player) {
  return [player.position.x, player.position.y, player.position.z].map(Math.floor);
}

export { overlapsFootprint };

function isBelowFootprint(position, blockX, blockY, blockZ) {
  return blockY < Math.floor(position.y) && overlapsFootprint(position, blockX, blockZ);
}

export function durableExpeditionSword(inventory) {
  return SWORDS.slice(0, -1).find(id => inventory.slots.some(stack =>
    stack.id === id && durability(stack) >= EXPEDITION_SWORD_DURABILITY));
}

function isOverworldEnderman(player, threat) {
  return player.dimension === 'minecraft:overworld' && threat.type === 'minecraft:enderman';
}

const MEAL_TICKS = 36;

function exposedToRangedFire(player) {
  return player?.threats?.some(threat => threat.distance <= EXTENDED_RETREAT_DISTANCE
    && threat.lineOfSight !== false && isRangedThreat(threat));
}

// 3LYBBj: stay clear of ranged fire for as long as it takes to finish a meal.
export function withRecentRangedFire(player, previous) {
  const lastShot = exposedToRangedFire(previous) ? previous.gameTime : previous?.lastRangedFire;
  return player?.inWorld && player.gameTime >= lastShot && player.gameTime < lastShot + MEAL_TICKS
    ? { ...player, lastRangedFire: lastShot } : player;
}

export function canPauseForHealingMeal(player) {
  return hasHealingCover(player) && player.food < 18 && player.lastRangedFire === undefined;
}

export function hasHealingCover(player) {
  // Qnvjhi and Ird359: finish the extended retreat before stopping to eat.
  return player?.inWorld && !player.dead && !player.screen
    // DS6o5F: take the safe chance to regenerate before getting hurt again.
    && player.health < (player.maxHealth ?? 20) && player.onGround && !player.inWater
    && !exposedToRangedFire(player)
    && !player.threats?.some(threat => threat.distance <= 6
      // XydjfY: a charging mob can cross the open gap during one meal.
      || (threat.distance <= 12 && threat.lineOfSight !== false && HOSTILE_MOUNT.test(threat.type))
      || (threat.distance <= EXTENDED_RETREAT_DISTANCE && isOverworldEnderman(player, threat)));
}

export async function eatExpeditionMeal(action, player, meal, pitch = -75) {
  if (player.screen) await action('stop', { closeScreen: true });
  // Use can reopen the table or activate the bed if the crosshair stays on it.
  await action('look', { pitch });
  try {
    // Auto-eat can finish the last portion while the controller selects it.
    if (!await hold(action, meal, { allowConsumed: true })) {
      return ((await action('observe'))?.food ?? 0) > player.food;
    }
    const result = await action('use_item', { ticks: MEAL_TICKS });
    if (!result?.completed) return false;
    return (result.food ?? 0) > player.food || ((await action('observe'))?.food ?? 0) > player.food;
  } finally {
    if (Number.isFinite(player.pitch) && player.pitch !== pitch) {
      await action('look', { pitch: player.pitch }).catch(() => {});
    }
  }
}

export async function aimAtEntity(action, entityId) {
  if (!await action('look', { entityId })) return null;
  await setTimeout(110);
  return action('observe');
}

export async function visible(action, entityId) {
  return (await aimAtEntity(action, entityId))?.crosshair?.id === entityId;
}

// uNjYe9: a missed aim can land beyond Mushroom. Only clear blocks between our two columns.
export function possibleCompanionObstruction(aimed, dogPos) {
  const hit = aimed?.crosshair?.pos;
  if (!hit || !aimed.position || !dogPos) return false;
  const owner = feet(aimed);
  return [0, 2].every(axis => {
    const dog = Math.floor(dogPos[axis]);
    return hit[axis] >= Math.min(owner[axis], dog) && hit[axis] <= Math.max(owner[axis], dog);
  });
}

// PdRQpE: support can reach the edge of the native 0.6f-wide collision box.
const supportReach = 0.5 + Math.fround(0.6) / 2;
const touchesFeet = ({ x, z }, tx, tz) => Math.abs(x - tx - 0.5) <= supportReach
  && Math.abs(z - tz - 0.5) <= supportReach;

// PudjDJ, ysGHCm: count the same shallow support when leaving and landing on a step.
export function routeFeet(pose, volume, tile = feet(pose)) {
  const height = pose.position.y - tile[1];
  if (pose.onGround && !pose.inWater && height > 0
      && volume.cells.some(cell => cell.y === tile[1] && height >= (FRACTIONAL_ROUTE_SUPPORT.get(cell.b) ?? 1)
        && touchesFeet(pose.position, cell.x, cell.z))) {
    return [tile[0], tile[1] + 1, tile[2]];
  }
  return tile;
}

// Wt6S2F, 3AuWV7: only trim a ridge or a low branch when it opens a short walk to the drop.
function pickupRidgeStep(volume, here, targets, rejected, remaining, onTree, trunkOpenings) {
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const wet = b => isWaterColumnBlock(b) || b === 'minecraft:lava';
  // wJ1Stk: on a branch, plan a passage at the drop's height and leave its floor intact.
  const level = Math.max(here[1] - 1, Math.min(here[1] + 1, targets[0][1]));
  const caps = new Set(volume.cells.filter(({ x, y, z, b }) => {
    if (x === here[0] && z === here[2]) return false;
    const above = blocks.get(String([x, y + 1, z]));
    if (onTree) {
      const trunk = trunkOpenings?.has(String([x, y, z])) && b.endsWith('_log');
      if ((!trunk && !b.endsWith('_leaves')) || y < level || y > Math.max(here[1], level) + 1 || wet(above)) return false;
    } else {
      const ridge = /^minecraft:(?:grass_block|dirt)$/.test(b) && y > targets[0][1];
      const branch = b.endsWith('_leaves') && y === here[1] + 1;
      if (!(ridge || branch) || above || !hasDrySupport(blocks.get(String([x, y - (branch ? 2 : 1), z])))) return false;
    }
    return ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => wet(blocks.get(String([x + dx, y, z + dz]))));
  }));
  if (!caps.size) return;
  let route;
  dryWaypoint(volume.cells.filter(cell => !caps.has(cell)), here, [], undefined, onTree ? undefined : 'surface',
    rejected, undefined, targets, { survey: volume, checkBranches: onTree, plannedRoute: path => { route = path; } });
  if (!route || route.length > remaining) return;
  const [step] = route;
  const cuts = [...caps].filter(({ x, y, z }) => x === step[0] && z === step[2]
    && y >= step[1] && y <= Math.max(here[1], step[1]) + 1).sort((a, b) => b.y - a.y);
  return { step, cuts };
}

async function clearPickupStep(action, player, cuts) {
  for (const { x, y, z, b } of cuts) {
    // Leave the neighboring block that still supports the edge of our feet.
    if (y < Math.floor(player.position.y) && touchesFeet(player.position, x, z)) return false;
    if (!(await breakVisible(action, [x, y, z], undefined, { expectedBlock: b }))?.broken) return false;
  }
  return true;
}

export async function collectItemOnFoot(action, drop, canContinue, maxTicks,
    { safeToCollect = player => player.health >= 8, solo = false, radius = 8 } = {}) {
  const visited = [];
  const rejectedSteps = new Set();
  let item = drop;
  // zWgf9z: budget a step per block of survey radius for a detour around a gap.
  for (let remaining = radius; remaining && item?.pos; remaining--) {
    if (canContinue && !await canContinue()) return;
    const player = await action('observe');
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater || !safeToCollect(player)) return;
    const here = feet(player);
    const target = item.pos.map(Math.floor);
    if (String(here) === String(target)) return;
    const volume = await action('get_blocks', { center: here, size: [2 * radius + 1, 13, 2 * radius + 1], format: 'json' });
    if (!volume?.cells || volume.stats?.unloadedChunks) return;
    // VdtAsT: a falling drop can be one block above the safe footing where it will land.
    const [x, y, z] = target;
    visited.push(here);
    let exactTargets = [target, [x, y - 1, z]];
    // z1aTB0: on a tree, use the same checked branches for pickup as for walking off the canopy.
    const justBelow = y < here[1] && pickupNeighbors([x, here[1], z], item.pos).some(step => String(step) === String(here));
    const onTree = solo && !justBelow && volume.cells.some(c => c.x === here[0] && c.y === here[1] - 1 && c.z === here[2]
      && canopyBlock(c.b));
    const terrain = onTree ? undefined : 'surface';
    const canWalk = () => dryWaypoint(volume.cells, here, visited, item.pos, terrain, rejectedSteps, undefined,
      exactTargets, { survey: volume, checkBranches: onTree });
    let footing = volume;
    // CbrZOk: when we can't stand on a drop, a dry step beside it can still bring it within pickup range.
    if (!canWalk()) {
      // NPk9sr: check the whole pickup box, including a diagonal step below a ledge.
      // A standing player's 1.8-block height gets another half block of vertical reach.
      for (let feetY = y; item.pos[1] - feetY < 1.8 + 0.5; feetY--) {
        exactTargets.push(...pickupNeighbors([x, feetY, z], item.pos));
      }
      if (solo && safeCompanionWait(player) && !canWalk()) {
        const next = pickupRidgeStep(volume, here, exactTargets, rejectedSteps, remaining, onTree);
        // liGCTI: when no path reaches a drop beside the trunk, descend toward it one safe block at a time.
        if (!next && justBelow
            && await descendExpeditionCanopy(action, player, { maxDrop: 1 })) {
          const drops = await action('get_entities', { type: 'item', radius: Math.max(12, radius) });
          item = drops?.entities.find(entity => entity.id === drop.id);
          continue;
        }
        if (next?.cuts.length) {
          if (!await clearPickupStep(action, player, next.cuts)) return;
          footing = undefined; // Survey the actual landing after the cut.
        }
        if (next) exactTargets = [next.step];
      }
    }
    const moved = await stepOut(action, player, visited, item.pos, terrain, rejectedSteps, undefined, undefined, maxTicks,
      { volume: footing, exactTargets, checkBranches: onTree });
    // uuM0l7: let an unreachable drop settle and retry only if it changed blocks.
    if (!moved) await setTimeout(350);
    const drops = await action('get_entities', { type: 'item', radius: Math.max(12, radius) });
    item = drops?.entities.find(entity => entity.id === drop.id);
    if (!moved && item?.pos && String(item.pos.map(Math.floor)) === String(target)) return;
  }
}

export async function hunt(action, animal, dropMatches, canContinue, clearObstruction, { paired = false, onSighting } = {}) {
  const inventory = await action('get_inventory');
  const sword = SWORDS.find(item => count(inventory, item) > 0);
  // Mining tools lose extra durability in combat. Keep the pickaxe for
  // daylight construction even if the player has to finish by hand.
  if (sword) {
    await hold(action, sword);
  } else if (inventory.mainHand?.id === PICKAXE) {
    const empty = Array.from({ length: 9 }, (_, slot) => slot)
      .find(slot => !inventory.slots.some(stack => stack.slot === slot));
    const alternate = inventory.slots.find(stack => stack.slot < 9 && stack.id !== PICKAXE);
    if (empty !== undefined || alternate) {
      await action('select_slot', { slot: empty ?? alternate.slot });
    }
  }
  const visited = [];
  const rejectedSteps = new Set();
  let useSurveyedRoute = false;
  let blockedApproaches = 0;
  let closest = Infinity;
  let aimClearances = 0;
  const lightCover = hit => hit?.pos && /^minecraft:(?:(?:short|tall)_(?:dry_)?grass|fern|large_fern|dead_bush)$/.test(hit.block);
  const findPrey = async () => {
    const prey = (await action('get_entities', { type: animal.type, radius: 16 }))
      ?.entities.find(entity => entity.id === animal.id);
    if (prey?.pos) onSighting?.(prey);
    return prey;
  };
  for (let hit = 0; hit < 12;) {
    if (canContinue && !await canContinue()) return false;
    const present = await findPrey();
    if (!present || !canYieldDrops(present)) return false;
    // 67eXcM: a wounded sheep was 3.6 blocks off after steps of 4.8, 4.3 and 2.8 when the hunt quit.
    // An approach that gains ground is not a failed one. Only approaches that gain nothing use up the hunt.
    if (present.distance <= closest - 0.5) {
      closest = present.distance;
      blockedApproaches = 0;
    }
    const livestock = animal.type === 'minecraft:sheep' || BACKUP_MEAT[animal.type];
    const before = livestock && present.pos ? await action('observe') : undefined;
    // q4um43: even a one-block descent can hide a ravine between us and the animal.
    const lowerGround = before?.position && before.position.y - present.pos[1] >= 1;
    if (before && (before.dead || before.inWater || before.onGround === false)) return false;
    // A nearby animal can be below a cliff with no direct descent.
    const directChase = !lowerGround && !useSurveyedRoute;
    // xES9fS: aim before closing the last step. Moving prey can get away during the walk.
    // bdXdSj: the near side can be in reach while the center is still half a block farther away.
    const nearby = present.distance <= 3.5;
    const aimFirst = directChase && before && nearby;
    let aimed = aimFirst ? await aimAtEntity(action, animal.id) : null;
    // QsKBee: if a moving animal slipped off the crosshair, adjust the aim once before chasing it.
    if (aimed?.inWorld && !aimed.dead && aimed.health >= 8 && aimed.crosshair?.type === 'miss') {
      aimed = await aimAtEntity(action, animal.id);
    }
    // uyfrFL: clear the grass in our sights before chasing an animal already within reach.
    const clearFirst = aimed?.onGround && aimClearances < 3 && lightCover(aimed.crosshair);
    const movement = directChase && !clearFirst && aimed?.crosshair?.id !== animal.id
      ? await action('go_to', { entityId: animal.id, stopDistance: HUNT_STOP_DISTANCE, maxTicks: paired ? 22 : 40 }) : null;
    // HTTUMs: once a drop stops the direct chase, follow surveyed footing that reaches the animal.
    useSurveyedRoute ||= Boolean(livestock && movement?.reason?.startsWith('drop of more than '));
    if (!clearFirst && aimed?.crosshair?.id !== animal.id) aimed = await aimAtEntity(action, animal.id);
    // o8oEDS, 2ADM1w: an aim before the walk doesn't count from the new footing.
    if (movement?.arrived && (!aimFirst || movement.ticks > 0)
        && aimed?.inWorld && !aimed.dead && aimed.health >= 8 && aimed.crosshair?.id !== animal.id) {
      aimed = await aimAtEntity(action, animal.id);
    }
    if (canContinue && !await canContinue()) return false;
    if (aimed?.crosshair?.id !== animal.id) {
      const player = aimed?.inWorld ? aimed : await action('observe');
      if (!player?.inWorld || player.dead || player.health < 8) return false;
      // kEsenm: if a missed chase dropped us off a ledge, check for a dry route from the landing.
      if (directChase && before?.position && player.position && before.position.y - player.position.y > 1) {
        useSurveyedRoute = true;
      }
      const hit = player.crosshair;
      // OXzo9w, KpYE3m: leaves above our feet can block the walk or the final swing uphill.
      const leavesBlockHead = livestock && present.pos && hit?.pos && /_leaves$/.test(hit.block)
        && (nearby || movement?.reason?.includes(`blocked by ${hit.block} at ${hit.pos} (head)`))
        && hit.pos[1] > Math.floor(player.position.y) && !player.threats?.some(threat => threat.distance <= 6);
      // 4tleO7: clear the snow layer in our own feet cell before detouring around nearby prey.
      const snowAtFeet = hit?.block === 'minecraft:snow' && present.distance <= HUNT_STOP_DISTANCE
        && String(hit.pos) === String(feet(player));
      if (player.onGround && hit?.pos && aimClearances < 3
          && (snowAtFeet || leavesBlockHead || lightCover(hit))) {
        aimClearances++;
        if ((await action('break_block', { pos: hit.pos, maxTicks: 20 }))?.broken) continue;
      }
      if (++blockedApproaches > 3) return false;
      // dIrywr: reacquire moving prey before routing around a failed chase.
      const target = directChase ? await findPrey() : present;
      if (!target?.pos) return false;
      if (blockedApproaches > 1 && await clearObstruction?.(player, target, movement?.reason)) continue;
      const start = feet(player);
      visited.push(start);
      // 7MnKUE, RKUrMg: a single block above or below can put the animal behind the rim.
      const detourDownhill = livestock && player.position.y - target.pos[1] >= 1;
      const higherGround = livestock && target.pos[1] >= player.position.y + 1;
      // NjZ66w, K37w5S: check for a two-block descent with a dry exit from the first downhill step.
      const checkedDescent = detourDownhill && player.onGround && !player.inWater && !player.onFire;
      let volume;
      let exactTargets;
      if (useSurveyedRoute || checkedDescent || (livestock && movement?.reason?.startsWith('blocked by '))) {
        volume = await action('get_blocks', { center: start, size: [23, 15, 23], format: 'json' });
        if (!volume?.cells || volume.stats?.unloadedChunks) return false;
        // X2rVd5: a blocked pursuit beside lava needs surveyed footing for the rest of the chase.
        useSurveyedRoute ||= volume.cells.some(cell => cell.b === 'minecraft:lava');
      }
      if (useSurveyedRoute) {
        const [x, y, z] = target.pos;
        exactTargets = volume.cells.filter(cell => hasDrySupport(cell.b)
          && Math.hypot(cell.x + 0.5 - x, cell.y + 1 - y, cell.z + 0.5 - z) <= HUNT_STOP_DISTANCE)
          .map(cell => [cell.x, cell.y + 1, cell.z])
          .filter(pos => String(pos) !== String(start));
      }
      let detourBlockage;
      if (!await stepOut(action, player, visited, target.pos, detourDownhill || higherGround ? 'elevation' : 'surface', rejectedSteps,
        undefined, undefined, paired || detourDownhill ? 22 : undefined,
        { volume, exactTargets, allowTwoBlockDrop: checkedDescent, checkDropExit: checkedDescent,
          onBlocked: reason => { detourBlockage = reason; } })) {
        if (clearObstruction) {
          const landing = detourBlockage ? await action('observe') : player;
          if (landing?.inWorld && !landing.dead && landing.health >= 8
              && await clearObstruction(landing, target, detourBlockage ?? movement?.reason)) continue;
        }
        return false;
      }
      // Hxcq4A, WvzFnK: follow the detour around a blockage or drop. Turning straight
      // back toward the animal after the first step can undo that step.
      useSurveyedRoute ||= Boolean(lowerGround || volume);
      continue;
    }
    blockedApproaches = 0;
    closest = Infinity;
    // Ty7XzM: switching to a sword resets its charge. A weak first hit sends the animal running.
    if (livestock && sword) {
      for (let check = 0; aimed.attackStrength < 1 && check < 5; check++) {
        aimed = await aimAtEntity(action, animal.id);
        if (aimed?.crosshair?.id !== animal.id || aimed.dead || (canContinue && !await canContinue())) return false;
      }
      if (aimed.attackStrength < 1) return false;
    }
    // QK4niz: a clear view of the sheep doesn't mean it's alone. A wolf can
    // catch up during the chase and get clipped even with the right aim.
    if (livestock) {
      const { entities } = await action('get_entities', { radius: 6, max: 96 });
      const prey = entities.find(entity => entity.id === animal.id);
      // 9xGDXT: a pack of wolves hunting the same flock hit back once clipped. Four blocks from the
      // sheep or from us is too close; the player went from 20 to 1.8 HP chasing the same sheep.
      const crowds = entity => NEUTRAL_ATTACKER.test(entity.type) && entity.health > 0 && entity.pos
        && (Math.hypot(...entity.pos.map((axis, i) => axis - prey.pos[i])) < (/wolf/.test(entity.type) ? 4 : 2.5)
          || (/wolf/.test(entity.type) && aimed?.position && Math.hypot(entity.pos[0] - aimed.position.x, entity.pos[2] - aimed.position.z) < 4));
      if (prey?.pos && entities.some(crowds)) return false;
    }
    await action('attack_entity', { entityId: animal.id });
    hit++;
    await setTimeout(725);
    const { entities } = await action('get_entities', { type: animal.type, radius: 16 });
    if (!entities.some(entity => entity.id === animal.id)) {
      if (canContinue && !await canContinue()) return false;
      const drops = await action('get_entities', { type: 'item', radius: 6 });
      for (const drop of drops.entities.filter(drop => dropMatches(drop.item?.id))) {
        if (paired && !await canContinue()) return false;
        if (livestock) {
          await collectItemOnFoot(action, drop, canContinue, paired ? 22 : 65, { solo: !paired });
        } else {
          await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: paired ? 22 : 65 });
        }
      }
      await setTimeout(350);
      return true;
    }
  }
  return false;
}

export function strongholdFeet(player) {
  const position = feet(player);
  if (player.onGround) position[1] = Math.ceil(player.position.y);
  return position;
}


/** Take the new passage before the local planner can send us back down the old route. */
export async function takeWalkOpening(action, landing, preferredGround, onDeepDrop) {
  const [x, y, z] = landing;
  const player = await action('observe');
  const drop = player?.position?.y - y;
  const masonry = preferredGround === 'stronghold';
  const descending = masonry && drop >= 1;
  const across = Math.hypot(x + 0.5 - (player?.position?.x ?? x), z + 0.5 - (player?.position?.z ?? z));
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire || player.health < 8
      || (descending ? drop > 3 || across > 1.8 : Math.hypot(across, drop) > 1.8)) return false;
  const area = await action('get_blocks', { center: landing, size: [3, 5, 3], format: 'json' });
  // Lava and fire anywhere near the step stop it; water only where it touches the feet, head or floor (qfP8YL).
  const touchesStep = cell => Math.abs(cell.x - x) + Math.abs(cell.z - z) + (cell.y < y - 1 ? y - 1 - cell.y
    : cell.y > y + 1 ? cell.y - y - 1 : 0) <= (cell.y === y - 1 ? 0 : 1);
  if (!area?.cells || area.stats?.unloadedChunks || area.cells.some(cell =>
    /:(?:lava|fire|soul_fire|powder_snow|magma_block)$/.test(cell.b) || (/:water$/.test(cell.b) && touchesStep(cell))))
    return false;
  const column = area.cells.filter(cell => cell.x === x && cell.z === z);
  const floor = column.find(cell => cell.y === y - 1)?.b;
  const support = masonry ? hasStrongholdSupport : hasDrySupport;
  if (!support(floor) || column.some(cell => (cell.y === y || cell.y === y + 1)
      && !/:(?:air|cave_air|void_air|torch|wall_torch)$/.test(cell.b))) return false;
  if (descending) return reachQuarryLanding(action, landing, drop, true);
  const outcome = walkResult(await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 30 }));
  const footing = masonry ? strongholdFeet : feet;
  if (outcome?.reason?.includes('drop of more than 3 blocks')) {
    if (await stoppedOnLanding(action, outcome, landing, footing)) return true;
    onDeepDrop?.();
    return false;
  }
  return Boolean(outcome?.arrived && await settleOnDryStep(action, landing, setTimeout, false, 8, footing));
}

// XBJjiX, qUcPaG: the drop can be beyond the step. Confirm two grounded samples without moving.
function stoppedOnLanding(action, outcome, landing, footing = feet) {
  const stopped = outcome?.position;
  return Math.floor(stopped?.[0]) === landing[0] && Math.floor(stopped?.[2]) === landing[2]
    && settleOnDryStep(action, landing, setTimeout, true, 8, footing, { allowNudge: false });
}

const walkStair = pos => `walk_stair:${pos}`;

export function walkNeedsStair(rejected, position) {
  return rejected.has(walkStair(position));
}

export function needsVerticalStair(from, goal) {
  return Math.hypot(from[0] - goal[0], from[2] - goal[2]) <= 1 && Math.abs(from[1] - goal[1]) > 1;
}

export function recordStrongholdDrop(rejected, from, result) {
  if (!result?.reason?.includes('drop of more than 3 blocks')) return;
  rejected.add(walkStair(from));
  if (Array.isArray(result.position)) {
    const [x, y, z] = result.position;
    const pose = { position: { x, y, z }, onGround: result.player?.onGround };
    rejected.add(walkStair(strongholdFeet(pose)));
  }
}

const PLACED_FOOTING = new WeakMap();

export function onPlacedFooting(rejected, [x, y, z]) {
  return PLACED_FOOTING.get(rejected)?.has(String([x, y - 1, z])) ?? false;
}

const placedFootingFor = rejected => {
  let set = PLACED_FOOTING.get(rejected);
  if (!set) {
    set = new Set();
    PLACED_FOOTING.set(rejected, set);
  }
  return set;
};

// When the ray hits our own footing, crouch to its rim to expose the side face.
// Keep the actual placement and collision checks with the native client.
export async function placeBridgeFloor(action, pos) {
  const placed = await action('place_block', { pos });
  if (placed?.reason !== 'blocked' || !Array.isArray(placed.blockedAt)) return placed;
  const [x, y, z] = placed.blockedAt;
  const dx = pos[0] - x, dz = pos[2] - z;
  if (pos[1] !== y || Math.abs(dx) + Math.abs(dz) !== 1) return placed;
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  for (let n = 0; n <= 10; n++) {
    const player = await action('observe');
    if (!player?.inWorld || !player.onGround || player.dead || player.inWater || player.onFire || player.health < 8
        || player.threats?.some(threat => threat.distance <= 6)) return placed;
    const { x: px, y: py, z: pz } = player.position;
    const ahead = (px - x - 0.5) * dx + (pz - z - 0.5) * dz;
    const across = (px - x - 0.5) * dz - (pz - z - 0.5) * dx;
    if (py !== y + 1 || Math.abs(across) >= 0.5 || ahead < -0.5 || ahead >= 0.8) return placed;
    // Stop as soon as we can see the side. Releasing sneak after a long
    // push at the edge can carry us the last 0.3 blocks off the support.
    if (ahead > 0.5) return action('place_block', { pos });
    const ticks = Math.max(1, Math.min(5, Math.floor((0.5 - ahead) / 0.14)));
    if (n < 10) await action('move', { forward: true, sneak: true, yaw, ticks });
  }
  return placed;
}

// zA2tAS, IHvYAP: leave space for the dog at the edge or underfoot. Check again when he moves.
async function dogOnFooting(action, x, y, z) {
  const dogs = await action('get_entities', { type: DOG, radius: 3 });
  return dogs?.entities.find(({ pos }) => pos && Math.abs(pos[1] - y) < 1
    && Math.hypot(pos[0] - x, pos[2] - z) < 0.8);
}

/** Open one supported, inspected column (or a surveyed tunnel/stair run) toward the destination. */
export function recoverWalkRoute(...args) {
  return withWalkRecovery(() => cutOrTraverseWalkRoute(...args));
}

async function cutOrTraverseWalkRoute(action, goal, visited, rejected, preferredGround, allowReposition = true) {
  const player = await action('observe');
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire || player.health < 8
      || player.threats?.some(threat => threat.distance <= 6)) return false;
  const masonry = preferredGround === 'stronghold';
  const footing = masonry ? strongholdFeet : feet;
  const center = footing(player);
  const [x, y, z] = center;
  const targets = Array.isArray(goal?.[0]) ? goal : goal ? [goal] : [];
  const distanceTo = (position, target) => Math.hypot(...position.map((value, axis) => value - target[axis]));
  const distance = position => Math.min(...targets.map(target => distanceTo(position, target)));
  const destination = targets.reduce((nearest, target) =>
    !nearest || distanceTo(center, target) < distanceTo(center, nearest) ? target : nearest, undefined);
  const alignedStair = destination && needsVerticalStair(center, destination);
  const verticalRadius = masonry ? 4 : 3;
  // 6J1JNg: over a room, look sideways one step per level down for a solid wall.
  // Include one more column beyond the last cut to see fluids against it.
  const stairReach = masonry && alignedStair ? Math.max(3, Math.min(6, y - destination[1])) : 3;
  const width = 2 * (stairReach + 1) + 1;
  const volume = await action('get_blocks', { center, size: [width, verticalRadius * 2 + 1, width], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const air = id => id === undefined || /:(?:air|cave_air|void_air|torch|wall_torch)$/.test(id);
  const hazard = id => /:(?:lava|water|powder_snow|fire|soul_fire|magma_block)$/.test(id);
  // Gravel and sand fall in when dug: a player keeps digging until the column is clear, not walks away from them.
  const falling = id => /:(?:sand|red_sand|gravel)$/.test(id);
  const terrain = id => (quarryBlock(id) || (masonry && CHAMBER_MASONRY.test(id)) || DIGGABLE.test(id) || falling(id) || id === 'minecraft:iron_bars'
    || /:(?:tuff|cobblestone|end_stone|netherrack|blackstone|(?:cracked_|red_)?nether_bricks|(?:infested_)?(?:cracked_|mossy_|chiseled_)?stone_bricks|infested_(?:stone|cobblestone|deepslate))$/.test(id))
    && !hazard(id);
  const adjacent = ([sx, sy, sz]) => [[sx - 1, sy, sz], [sx + 1, sy, sz], [sx, sy, sz - 1], [sx, sy, sz + 1]];
  const sides = adjacent(center);
  const support = masonry ? hasStrongholdSupport : hasDrySupport;
  const walkOpening = async (landing, from = center) => {
    const walked = await takeWalkOpening(action, landing, preferredGround, () => {
      rejected.add(walkStair(from));
      rejected.add(walkStair(landing));
    });
    // Wna2z0: keep going from a new stair landing before doubling back into the old corridor.
    if (walked && landing[1] !== from[1]) rejected.add(walkStair(landing));
    return walked;
  };
  if (destination) {
    const across = pos => Math.hypot(pos[0] - destination[0], pos[2] - destination[2]);
    const rise = destination[1] - y;
    // Climb toward a room above the same way a player digs down to one: a diagonal staircase from any distance.
    const ascend = masonry && rise >= 2;
    const refusedDrop = masonry && rise < 0 && walkNeedsStair(rejected, center);
    const levels = [0];
    if (ascend) levels.push(1);
    // Step down toward a target below our feet, including a companion on a different floor.
    if ((masonry && rise <= -2 && across(center) >= 3) || (rise < 0 && (alignedStair || refusedDrop))) levels.push(-1);
    // Lined up over a room with no stair footing: a player drops onto surveyed support (up to 3 blocks, no fall damage).
    if (masonry) {
      if (refusedDrop || (alignedStair && rise <= -2)) levels.push(-2);
      if (alignedStair && rise <= -3) levels.push(-3);
    }
    // A player keeps lava and fire at arm's length, but water only matters where it can flow into what they open or
    // stand on, through a face rather than across a corner (qfP8YL: a deepslate tunnel stood 2.5 minutes because water
    // diagonally above the next cut ruled out every way forward).
    // Fluids can also enter through the takeoff ceiling, behind a safe landing.
    const hazardCells = volume.cells.filter(cell => /:(?:water|lava)$/.test(cell.b)).map(cell => [cell.x, cell.y, cell.z]);
    const burning = volume.cells.filter(cell => hazard(cell.b) && !/:water$/.test(cell.b));
    const touchesHazard = ([tx, ty, tz], repair, [fx, fy, fz]) => {
      if (burning.some(cell => Math.abs(cell.x - tx) <= 1 && Math.abs(cell.z - tz) <= 1
        && cell.y >= ty - (repair ? 2 : 1) && cell.y <= Math.max(fy, ty) + 2)) return true;
      const opened = [];
      for (let height = ty; height <= Math.max(fy, ty) + 1; height++) opened.push([tx, height, tz]);
      if (ty > fy) opened.push([fx, fy + 2, fz]);
      // KHMMtE: a cut under gravel opens the whole column, right up to the water above it.
      for (const [ox, oy, oz] of [...opened]) {
        if (air(blocks.get(String([ox, oy, oz])))) continue;
        for (let h = oy + 1; falling(blocks.get(String([ox, h, oz]))); h++) {
          if (h >= y + verticalRadius) return true; // The cap is outside the survey.
          opened.push([ox, h, oz]);
        }
      }
      const exposed = [[tx, ty - 1, tz], ...(repair ? [[tx, ty - 2, tz]] : [])];
      return hazardCells.some(([hx, hy, hz]) => exposed.some(([ex, ey, ez]) => hx === ex && hy === ey && hz === ez)
        || opened.some(([ox, oy, oz]) => Math.abs(hx - ox) + Math.abs(hy - oy) + Math.abs(hz - oz) <= 1));
    };
    const inspectLandings = (landings, repair = false, cutDrop = 1, from = center) => landings
      .filter(landing => !touchesHazard(landing, repair, from))
      .flatMap(landing => {
        const [fx, fy, fz] = from;
        const [tx, ty, tz] = landing;
        const floor = [tx, ty - 1, tz];
        const currentSupport = blocks.get(String(floor));
        if (repair ? !air(currentSupport) : !support(currentSupport)) return [];
        const top = Math.max(fy, ty) + 1;
        const clearance = Array.from({ length: top - ty + 1 }, (_, offset) => [tx, top - offset, tz]);
        if (ty > fy) clearance.unshift([fx, fy + 2, fz]);
        const clear = clearance.filter(pos => !air(blocks.get(String(pos))));
        // Prefer one-block cuts. The fallback may open a short, fully surveyed drop.
        if (fy - ty > cutDrop && clear.length) return [];
        if (!repair) return [{ landing, clear }];
        // The placement face must survive the cut. The bridge checks whether it is reachable.
        const anchors = [...adjacent(floor), [tx, ty - 2, tz], [tx, ty, tz]];
        if (!anchors.some(pos => support(blocks.get(String(pos)))
            && !clear.some(cut => String(cut) === String(pos)))) return [];
        return [{ landing, clear, placement: floor }];
      });
    const landings = sides.flatMap(([sx, , sz]) => levels.map(change => [sx, y + change, sz]))
      .filter(pos => distance(pos) < distance(center) && (alignedStair || pos[1] >= y || across(pos) < across(center)))
      .sort((a, b) => distance(a) - distance(b));
    const candidates = inspectLandings(landings);
    const placedFooting = placedFootingFor(rejected);
    let supportMaterial;
    const usableCut = ({ clear }) => clear.every(pos => !placedFooting.has(String(pos)) && terrain(blocks.get(String(pos))));
    // nzpBpz: open a supported stair to a lower goal before walking across its roof.
    if (rise === -2 && across(center) > 1) {
      const steps = sides.map(([sx, , sz]) => [sx, y - 1, sz]).filter(pos => across(pos) === 1);
      for (const step of inspectLandings(steps)) {
        const [bottom] = inspectLandings([destination], false, 1, step.landing);
        if (!bottom?.clear.length || !usableCut(step) || !usableCut(bottom)) continue;
        const moved = await traverseCut(step, center);
        if (moved === null) continue;
        if (moved) await traverseCut(bottom, step.landing);
        return moved;
      }
    }
    for (const { landing, clear } of candidates) {
      if (!clear.length && !rejected.has(dryStepKey(center, landing))) {
        const walked = await walkOpening(landing);
        if (walked) return true;
        rejected.add(dryStepKey(center, landing));
        return false;
      }
    }
    for (const { landing, clear } of candidates) {
      if (landing[1] !== y || !clear.length || !clear.every(pos => canOpenPassage(blocks.get(String(pos))))) continue;
      const key = `door:${center}>${landing}`;
      if (rejected.has(key)) continue;
      rejected.add(key);
      const walk = async () => {
        const result = walkResult(await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 30 }));
        return Boolean(result?.arrived && await settleOnDryStep(action, landing, setTimeout, false, 8, footing));
      };
      if (await walk()) return true;
      if (await useShelterDoor(action, clear.at(-1))) {
        const traversed = await walk();
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery',
          method: 'open', from: center, toward: landing, traversed }));
        if (traversed) resetWalkProgress(rejected, { terrainChanged: true });
        return traversed;
      }
      return false;
    }
    // #525: before cutting anything, look for an opening a player would notice: any standable, two-high
    // gap in the survey (doorway, gap between bars, corridor mouth) that is closer to the goal, preferring
    // places not yet visited. Walk there with the native pathfinder.
    const seen = (visited || []).filter(Array.isArray);
    const novelty = pos => (seen.some(([vx, vy, vz]) => Math.abs(vx - pos[0]) <= 1 && Math.abs(vy - pos[1]) <= 1
      && Math.abs(vz - pos[2]) <= 1) ? 2 : 0);
    const standable = pos => air(blocks.get(String(pos))) && air(blocks.get(String([pos[0], pos[1] + 1, pos[2]])))
      && support(blocks.get(String([pos[0], pos[1] - 1, pos[2]])))
      && !volume.cells.some(cell => Math.abs(cell.x - pos[0]) <= 1 && Math.abs(cell.z - pos[2]) <= 1
        && cell.y >= pos[1] - 1 && cell.y <= pos[1] + 1 && hazard(cell.b));
    // Spatial awareness: flood-fill the floor the player can walk from here (one-block steps, no gaps).
    const reach = new Map([[String(center), center]]);
    for (const queue = [center]; queue.length;) {
      const [qx, qy, qz] = queue.shift();
      for (const [sx, , sz] of adjacent([qx, qy, qz])) {
        if (Math.abs(sx - x) > 3 || Math.abs(sz - z) > 3) continue;
        for (const sy of [qy, qy + 1, qy - 1]) {
          const next = [sx, sy, sz];
          if (reach.has(String(next)) || Math.abs(sy - y) > 3 || !standable(next)) continue;
          if (sy > qy && !air(blocks.get(String([qx, qy + 2, qz])))) continue;
          reach.set(String(next), next);
          queue.push(next);
          break;
        }
      }
    }
    const openings = [...reach.values()]
      .filter(pos => Math.abs(pos[0] - x) + Math.abs(pos[2] - z) >= 2
        && distance(pos) < distance(center) - 1 && !rejected.has(`opening:${pos}`))
      .map(pos => ({ pos, score: distance(pos) + novelty(pos) }));
    openings.sort((a, b) => a.score - b.score);
    for (const { pos } of openings.slice(0, 2)) {
      rejected.add(`opening:${pos}`);
      const result = walkResult(await action('go_to', { pos, stopDistance: 0.3, maxTicks: 80 }));
      const arrived = Boolean(result?.arrived && await settleOnDryStep(action, pos, setTimeout, false, 8, footing));
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_opening',
        from: center, toward: pos, goal: destination, arrived }));
      if (arrived) return true;
    }
    // A player lays a block over a gap wherever it is, not only in stronghold masonry (S1piAD: a water channel with holes
    // in the floor lay between the player and Mushroom 3 blocks away in a cave, and the regroup gave up).
    const repairs = inspectLandings(landings.filter(pos => pos[1] <= y && pos[1] >= y - 1), true);
    async function traverseCut({ landing, clear, placement }, from, checkLight = true) {
      const [tx, ty, tz] = landing;
      const [fx, fy, fz] = from;
      const cut = placement ? `support:${placement}`
        : `tunnel:${from}>${landing}:${clear.map(pos => `${pos[1]}=${blocks.get(String(pos))}`)}`;
      if (rejected.has(cut) || !usableCut({ clear })) return null;
      if (placement && !supportMaterial) {
        const stock = await action('get_inventory');
        // Any dug block bridges a gap, the same rule holdBuildingBlock uses (J73Fbv carried only stone bricks and stood
        // three minutes at a two-wide hole in a stronghold corridor).
        supportMaterial = buildingMaterial(stock);
        if (!supportMaterial) return null;
      }
      const dog = placement && fy === ty && await dogOnFooting(action, (fx + tx + 1) / 2, fy, (fz + tz + 1) / 2);
      if (dog) {
        // 5MLs2g: two steps back give Mushroom room to follow us off the lip. Try once per edge.
        const back = n => [fx + n * (fx - tx), fy, fz + n * (fz - tz)];
        const retreat = back(2);
        const key = `flank:${from}>${retreat}`;
        if (from !== center || !allowReposition || dog.sitting || dog.sleeping || rejected.has(key)
            || !standable(back(1)) || !standable(retreat)) return null;
        rejected.add(key);
        const moved = walkResult(await action('go_to', { pos: retreat, stopDistance: 0.3, maxTicks: 45 }));
        return Boolean(moved?.arrived && await settleOnDryStep(action, retreat, setTimeout, false, 8, footing));
      }
      rejected.add(cut);
      const covered = checkLight && [2, 3].some(height => !air(blocks.get(String([tx, ty + height, tz])))
        || !air(blocks.get(String([fx, fy + height, fz]))));
      if (covered) await action.lightAtWaypoint?.();
      // Clear the head first. If even that block is occluded, try a different stance.
      const strategy = ty > fy ? 'stair-up' : ty < fy ? 'stair-down' : 'tunnel';
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_strategy_switch',
        strategy, from, toward: landing, goal: destination, ...(placement && { support: placement }) }));
      for (const pos of clear) {
        for (let dig = 0; dig < 8; dig++) {
          const observed = await action('get_blocks', { center: pos, size: [1, 3, 1], format: 'json' });
          if (!observed?.cells || observed.stats?.unloadedChunks) return null;
          const block = observed.cells.find(cell => String([cell.x, cell.y, cell.z]) === String(pos))?.b;
          if (air(block)) break;
          // A compounded obstruction such as a door can lose both halves on the first break.
          if (!terrain(block)) return null;
          const result = await breakVisible(action, pos, undefined,
            { requirePickaxe: !WOODEN_DOOR.test(block) && !falling(block) });
          if (!result?.broken) {
            // l6Mrtc: combat interrupted the swing. Survey this route again once we're safe.
            if (!result?.reason?.startsWith('interrupted:')) return null;
            rejected.delete(cut);
            return false;
          }
          blocks.delete(String(pos));
          // FLOBBE: the gap is briefly air while the gravel above is an entity.
          // Keep the bottom block in place until the next block has landed.
          const [x, y, z] = pos;
          const above = observed.cells.find(cell => cell.x === x && cell.z === z && cell.y === y + 1);
          if (!falling(above?.b)) break;
          if (dig === 7) return null;
          const start = (await action('observe'))?.gameTime;
          if (!Number.isFinite(start)) return null;
          for (let poll = 0; ; poll++) {
            await setTimeout(100);
            const now = await action('observe');
            if (!now?.inWorld || now.dead) return null;
            if (now.gameTime - start >= 12) break;
            if (poll >= 24) return null;
          }
        }
      }
      if (placement) {
        if (!await hold(action, supportMaterial, { allowConsumed: true })) return null;
        const placed = await placeBridgeFloor(action, placement);
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_support',
          pos: placement, placed: placed?.placed === true, reason: placed?.reason }));
        if (!placed?.placed || placed.blockAtPos !== supportMaterial) return null;
        placedFooting.add(String(placement));
        blocks.set(String(placement), supportMaterial);
      }
      const traversed = await walkOpening(landing, from);
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery',
        method: strategy, from, toward: landing, traversed }));
      if (traversed) {
        rejected.delete(dryStepKey(from, landing));
        resetWalkProgress(rejected, { terrainChanged: clear.length > 0 || Boolean(placement) });
      } else {
        rejected.add(dryStepKey(from, landing));
      }
      return traversed;
    }
    const surveyedCut = ([px, py, pz], from) => Math.abs(px - x) <= 3 && Math.abs(pz - z) <= 3
      && py - 1 >= y - verticalRadius && Math.max(from[1], py) + 2 <= y + verticalRadius;
    for (const candidate of [...candidates, ...repairs]) {
      if (!candidate.clear.length && !candidate.placement) continue;
      const traversed = await traverseCut(candidate, center);
      if (traversed !== null) {
        // Batch-dig the already-surveyed tunnel or stair-up run instead of re-surveying every single block (#547).
        if (traversed && candidate.clear.length && !candidate.placement && candidate.landing[1] >= center[1]) {
          const stepDelta = candidate.landing.map((value, axis) => value - center[axis]);
          let current = candidate.landing;
          for (let run = 1; run < 3; run++) {
            const nextLanding = current.map((value, axis) => value + stepDelta[axis]);
            if (!surveyedCut(nextLanding, current) || distance(nextLanding) >= distance(current)) break;
            const [nextCandidate] = inspectLandings([nextLanding], false, 1, current);
            if (!nextCandidate || !nextCandidate.clear.length || !usableCut(nextCandidate)) break;
            if (await traverseCut(nextCandidate, current, false) !== true) break;
            current = nextLanding;
          }
        }
        return traversed;
      }
    }
    if (masonry && rise < -1 && (alignedStair || refusedDrop)) {
      // If air cannot hold a block, follow the nearby solid edge of this floor
      // to a surveyed stair. Take the whole short approach so the usual
      // goal-seeking path cannot turn back before reaching the lower step.
      const routes = [];
      for (const [sx, , sz] of sides) {
        const dx = sx - x, dz = sz - z;
        const path = [];
        for (let length = 1; length <= stairReach; length++) {
          const tx = x + dx * length, tz = z + dz * length;
          const down = inspectLandings([[tx, y - 1, tz]]).find(usableCut);
          if (down) {
            routes.push([...path, down]);
            break;
          }
          const level = inspectLandings([[tx, y, tz]]).find(usableCut);
          if (!level) break;
          path.push(level);
        }
      }
      routes.sort((a, b) => a.length - b.length || distance(a.at(-1).landing) - distance(b.at(-1).landing));
      for (const route of routes) {
        const key = `stair-detour:${center}>${route.at(-1).landing}`;
        if (rejected.has(key)) continue;
        rejected.add(key);
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_stair_detour',
          from: center, toward: route.at(-1).landing, goal: destination, steps: route.length }));
        let from = center;
        for (const candidate of route) {
          const traversed = await traverseCut(candidate, from);
          if (traversed === false) return from !== center;
          if (traversed === null) break;
          from = candidate.landing;
        }
        if (from !== center) return true;
      }
      const shortDrops = sides.map(([sx, , sz]) => [sx, y - 3, sz])
        .filter(landing => landing[1] >= destination[1] && distance(landing) < distance(center))
        .sort((a, b) => distance(a) - distance(b));
      for (const candidate of inspectLandings(shortDrops, false, 3)) {
        const traversed = await traverseCut(candidate, center);
        if (traversed !== null) return traversed;
      }
    }
    if (masonry && allowReposition) {
      // 8F8yO5, fTvTT0: follow the wall to the nearest surveyed turn that gains ground.
      const routes = [];
      for (const [sx, , sz] of sides) {
        const path = [];
        for (let step = 1; step <= 3; step++) {
          const pos = [x + (sx - x) * step, y, z + (sz - z) * step];
          const [side] = inspectLandings([pos]);
          if (!side || !usableCut(side) || rejected.has(`flank:${path.at(-1)?.landing ?? center}>${pos}`)) break;
          path.push(side);
          const exit = inspectLandings(adjacent(pos).filter(next => surveyedCut(next, pos)
            && (sx === x ? next[0] !== x : next[2] !== z) && distance(next) < distance(center))).find(usableCut);
          if (exit) {
            routes.push([...path, exit]);
            break;
          }
        }
      }
      routes.sort((a, b) => a.length - b.length || a[0].clear.length - b[0].clear.length);
      const route = routes[0];
      if (route) {
        let from = center;
        for (const step of route) {
          rejected.add(`flank:${from}>${step.landing}`);
          const moved = step.clear.length ? await traverseCut(step, from) : await walkOpening(step.landing, from);
          if (moved === false) return false;
          if (!moved) break;
          from = step.landing;
        }
        if (from !== center) {
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_recovery',
            method: 'reposition', from: center, toward: from, traversed: true }));
          return true;
        }
      }
    }
  }
  // Prefer a surveyed dry change of height before placing support underfoot.
  const heights = alignedStair ? [y + Math.sign(destination[1] - y)] : [y - 1, y + 1];
  // A legal switchback can step away from the room. If it returns us to the same
  // footing, try another recovery instead of climbing the same slab again (pybZVI).
  const heightStep = pos => `stair-detour:fallback:${center}>${pos}`;
  const landings = sides.flatMap(([sx, , sz]) => heights.map(height => [sx, height, sz]))
    .filter(pos => !masonry || !rejected.has(heightStep(pos)));
  const step = dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejected,
    undefined, landings, { searchSteps: 2 });
  if (step && (!masonry || !rejected.has(heightStep(step)))) {
    const moved = await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 30 });
    if (moved?.arrived && !terrainBlocked(moved) && await settleOnDryStep(action, step, setTimeout, false, 8, footing)) {
      if (masonry) rejected.add(heightStep(step));
      resetWalkProgress(rejected);
      return true;
    }
    rejected.add(dryStepKey(center, step));
  }
  if (destination?.[1] > y) {
    const higher = sides.map(([sx, , sz]) => [sx, y + 2, sz])
      .filter(pos => !rejected.has(dryStepKey(center, pos))).sort((a, b) => distance(a) - distance(b));
    for (const pos of higher) {
      if (await raiseQuarryStance(action, player, pos)) {
        resetWalkProgress(rejected, { terrainChanged: true });
        return true;
      }
    }
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_trapped',
    from: center, goal: destination, rejected: [...rejected].slice(-8) }));
  return false;
}

// Elvftd: the player mined down two blocks (-289,67,-77 then 66) while Mushroom stood in that column at the edge of a
// cave; the second cut dropped him onto lava (fall then "tried to swim in lava"). A player does not dig out the floor
// under a friend unless something solid is right below the cut.
export async function cutDropsCompanion(action, pos) {
  const [x, y, z] = pos;
  const near = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 4 }).catch(() => null);
  const dog = near?.entities?.find(entity => Array.isArray(entity.pos)
    && Math.abs(entity.pos[0] - (x + 0.5)) < 0.8 && Math.abs(entity.pos[2] - (z + 0.5)) < 0.8
    && entity.pos[1] >= y - 0.1 && entity.pos[1] < y + 2.1);
  if (!dog) return false;
  const below = await action('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
  const block = below?.cells?.[0]?.b;
  return !below?.cells || Boolean(below.stats?.unloadedChunks) || !block || /(?:^|:)(?:(?:cave_|void_)?air|lava|water)$/.test(block);
}

const WEB_CUTTERS = ['minecraft:shears', 'minecraft:netherite_sword', 'minecraft:diamond_sword', 'minecraft:iron_sword',
  'minecraft:stone_sword', 'minecraft:golden_sword', 'minecraft:wooden_sword'];

export async function cutDetachesPerch(action, player, pos, block) {
  if (!player?.onGround || !player.position || !/_(?:log|wood|leaves)$/.test(block)) return false;
  const [x, y, z] = feet(player);
  const center = [x, y - 1, z];
  // uLeboE: harvesting the branch we stand on is a canopy descent too.
  if (String(pos) === String(center)) {
    const below = await action('get_blocks', { center: [x, y - 3, z], size: [3, 11, 3], format: 'json' });
    const starterRecovery = player.timeOfDay < 11500 && !player.threats?.some(threat => threat.distance <= 12);
    return !below?.cells || Boolean(below.stats?.unloadedChunks)
      || !canopyLanding(below.cells, [x, y, z], player.health, { starterRecovery, shallowWater: true });
  }
  const floor = await action('get_blocks', { center, size: [1, 1, 1], format: 'json' });
  if (!floor?.cells?.[0]?.b.endsWith('_leaves')) return false;
  const crown = await action('get_blocks', { center, size: [13, 13, 13], format: 'json' });
  return Boolean(crown?.cells && !crown.stats?.unloadedChunks && isolatesLeaf(crown.cells, center, pos));
}

function handSlot(stock) {
  const empty = Array.from({ length: 9 }, (_, slot) => slot).find(slot => !stock.slots.some(stack => stack.slot === slot));
  const spare = stock.slots.find(stack => stack.slot < 9 && !stack.maxDamage)?.slot;
  return empty ?? spare;
}

// ocnE34: cut bamboo with a sword. With dirt or a stick in hand six swings timed out, and a creeper walked from 16
// blocks to 8 meanwhile, while the sword sat in the hotbar. A sword takes a stalk in one swing.
export async function breakWithTemporaryTool(action, block, swing) {
  // XHSSSy: a pick wears out without speeding up leaf or soil cuts on the way through.
  const soft = block?.endsWith('_leaves') || DIGGABLE.test(block);
  if (!soft && block !== 'minecraft:bamboo') return swing();
  const inventory = await action('get_inventory');
  if (soft) {
    if (!inventory?.mainHand?.id.endsWith('_pickaxe')) return swing();
    const shovel = DIGGABLE.test(block) && inventory.slots.find(item => item.slot < 9 && item.id.endsWith('_shovel'));
    const slot = shovel?.slot ?? handSlot(inventory);
    if (slot === undefined) return swing();
    await action('select_slot', { slot });
  } else {
    const sword = WEB_CUTTERS.find(id => id.endsWith('_sword') && inventory?.slots?.some(entry => entry.id === id));
    if (!sword) return swing();
    await hold(action, sword);
  }
  try {
    return await swing();
  } finally {
    // The caller may be part way through mining with what it held before.
    await action('select_slot', { slot: inventory.selectedSlot });
  }
}

/** Cut a cobweb with shears or a sword when carried (instant), otherwise by hand. */
export async function cutCobweb(action, pos) {
  const inventory = await action('get_inventory');
  const tool = WEB_CUTTERS.find(id => inventory?.slots?.some(entry => entry.id === id));
  if (tool) await hold(action, tool).catch(() => false);
  const result = await action('break_block', { pos, maxTicks: tool ? 40 : 420 });
  return Boolean(result?.broken);
}

async function collectSalvage(action, drop, here, landing, rejectedSteps) {
  if (here[1] - landing[1] <= 1) return collectDroppedLog(action, drop);
  // rdYpVS: the item is still falling. Walk to its floor only if there's a dry way out.
  const survey = await action('get_blocks', { center: here, size: [15, 13, 15], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return;
  let path;
  dryWaypoint(survey.cells, here, [], landing, undefined, rejectedSteps, undefined, [landing],
    { survey, searchSteps: 6, maxDrop: 3, checkDropExit: true, plannedRoute: steps => { path = steps; } });
  if (String(path?.at(-1)) !== String(landing)) return;
  let from = here;
  for (const step of path) {
    if (!await reachQuarryLanding(action, step, from[1] - step[1])) return;
    from = step;
  }
}

async function salvageNearbyMaterial(action, player, here, volume, visited, rejectedSteps, allowDetour, webSword) {
  if (volume.stats?.unloadedChunks || !safeCompanionWait(player)) return false;
  const materials = volume.cells.filter(({ b }) => webSword ? b === 'minecraft:cobweb' : b.endsWith('_planks'));
  if (!materials.length) return false;
  // Aim at the near face before boards behind it or below the ledge.
  const reach = ({ x, y, z }) => blockReachDistance(player.position, [x, y, z]);
  materials.sort((a, b) => reach(a) - reach(b));
  const blocks = new Map(volume.cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const at = (x, y, z) => blocks.get(`${x},${y},${z}`);
  // 8pbUtq: rails leave room for both the player and a falling plank above the solid floor.
  const clear = block => !block || /:(?:air|cave_air|void_air|(?:powered_|detector_|activator_)?rail)$/.test(block);
  const stances = [];
  for (const { x, y, z, b } of materials) {
    if (/:(?:sand|red_sand|gravel|water|lava|powder_snow)$/.test(at(x, y + 1, z))) continue;
    const pos = [x, y, z];
    for (let floor = y - 1; floor >= y - 3; floor--) {
      const support = at(x, floor, z);
      // JwzjYp: the post under a beam can stand on the same dry floor as the walkway beside it.
      if (clear(support) || WOODEN_FENCE.test(support)) continue;
      if (!hasDrySupport(support)) break;
      const height = floor + 1;
      // m4tVnF: keep the route to a known tree, but take exposed wood along the way.
      const adjacent = allowDetour
        ? [[1, 0], [0, 1], [-1, 0], [0, -1]].map(([dx, dz]) => [x + dx, height, z + dz]) : [];
      // aPgH8j: Take planks within reach from dry footing before walking down beside them.
      if (canReachStarterWood(player.position, pos)) adjacent.unshift(here);
      for (const stance of adjacent) {
        const [sx, sy, sz] = stance;
        const attempt = `salvage-${b}:${stance}>${pos}`;
        if (rejectedSteps.has(attempt)) continue;
        // MfOMSV: the grounded player can work from a half step. Check support and clearance before walking elsewhere.
        if (String(stance) !== String(here)) {
          if (hasDrySupport(at(sx, sy - 1, sz)) && clear(at(sx, sy, sz)) && clear(at(sx, sy + 1, sz))) {
            stances.push(stance);
          }
          continue;
        }
        // NRRe5Z: a sword drops string while shears just lift the web.
        if (webSword && !await hold(action, webSword, { allowConsumed: true })) return false;
        const result = await breakVisible(action, pos, { at: pos }, { expectedBlock: b });
        if (!result?.broken) {
          rejectedSteps.add(attempt);
          if (!result) continue;
          return true; // Reobserve before choosing another approach.
        }
        const loose = await action('get_entities', { type: 'item', radius: 6 });
        const drop = loose?.entities?.find(item => item.item?.id === (webSword ? STRING : b) && item.pos
          && Math.hypot(item.pos[0] - x - 0.5, item.pos[2] - z - 0.5) <= 1.5
          && item.pos[1] >= height && item.pos[1] <= y + 1);
        if (drop) await collectSalvage(action, drop, here, [x, height, z], rejectedSteps);
        return true;
      }
      break;
    }
  }
  return stances.length > 0 && stepOut(action, player, visited, undefined, 'surface', rejectedSteps,
    undefined, undefined, 90, { volume, exactTargets: stances });
}

async function scoutHazards(action, player) {
  const threats = player.threats?.filter(threat => !isDistantDaylightSpider(player, threat));
  if (!threats?.length) return [];
  const nearby = await action('get_entities', { radius: EXTENDED_RETREAT_DISTANCE + 1, max: 96 });
  return (nearby?.entities ?? []).filter(mob => mob.hostile && threats.some(threat => threat.id === mob.id))
    .map(mob => mob.pos);
}

// IV7kng, De2whK: the first thing in the way can be closer than the block we meant to click.
async function clearBlockingPlant(action, result, target, view, feetY) {
  const cover = result?.blockedAt;
  if (result?.status !== 'blocked' || !Array.isArray(cover) || cover[1] < feetY
      || String(cover) === String(target) || view.stats?.unloadedChunks) return false;
  const cell = view.cells.find(c => c.x === cover[0] && c.y === cover[1] && c.z === cover[2]);
  return SOFT_VEGETATION.test(cell?.b) && (await action('break_block', { pos: cover, maxTicks: 30 }))?.broken;
}

// eKICcJ: take fuel from an exposed face beside the walk, leaving the floor intact.
function torchCoalFaces([x, y, z], volume, steps) {
  if (volume.stats?.unloadedChunks) return [];
  const faces = [];
  for (const ore of volume.cells) {
    if (Math.abs(ore.y - y) > 1 || Math.abs(ore.x - x) + Math.abs(ore.z - z) > steps + 1
        || !/^minecraft:(?:deepslate_)?coal_ore$/.test(ore.b)) continue;
    const pos = [ore.x, ore.y, ore.z];
    const opening = volume.cells.filter(cell => cell !== ore && Math.abs(cell.x - ore.x) <= 1
      && Math.abs(cell.z - ore.z) <= 1 && Math.abs(cell.y - ore.y) <= 1);
    // SARAuu: a solid block over the coal prevents entry, but we can pick it up from beside the wall.
    const ceiling = opening.find(c => c.x === ore.x && c.y === ore.y + 1 && c.z === ore.z && quarryBlock(c.b));
    // A diagonal gravel bank shares no face with the cut. Keep the full liquid and fire margin.
    const exposed = opening.filter(c => c !== ceiling && (c.x === ore.x || c.z === ore.z
      || !/^minecraft:(?:sand|red_sand|gravel)$/.test(c.b)));
    if (!quarryLandingIsClear(exposed, pos)
        || opening.some(cell => /:(?:fire|soul_fire)$/.test(cell.b))) continue;
    faces.push({ ore, pos, ceiling });
  }
  return faces;
}

async function takeTorchCoal(action, { ore, pos, ceiling }) {
  if (!(await breakVisible(action, pos, undefined, { expectedBlock: ore.b }))?.broken) return false;
  if (ceiling) {
    await setTimeout(600); // Give the adjacent drop its pickup delay without walking into the wall.
    return true;
  }
  const { entities } = await action('get_entities', { type: 'item', radius: 3 });
  const drop = entities.find(item => item.item?.id === COAL && String(item.pos?.map(Math.floor)) === String(pos));
  if (drop) await collectMineDrop(action, drop);
  return true;
}

export async function stepOut(action, player, visited, destination, preferredGround, rejectedSteps = new Set(),
  chooseRoute, avoid, maxTicks = 90, {
    volume: observed, exactTargets, plannedRoute, onBlocked, allowTwoBlockDrop, maxDrop, checkDropExit, avoidOverheadCover, leaveCanopy, stayNear, longDryRoute, checkBranches,
    preferInland, preferPasture, waterHorizon, explorationSector, hazardsUseBlockCenters, stayOutsideHazards,
    guardProgress = false, finalGoal, onProgress, onDryArrival, escapeHazards = false, rejectedClimbs, avoidReversal, salvagePlanks, webSword,
    requireStoneFace, avoidNearbyMobs, scoutHazardPositions = [], allowRetreatGap, pursuers, leaveCrossfire, preferShelter, needTorchCoal, bedDye, firstMeal,
  } = {}) {
  let origin = preferredGround === 'stronghold' ? strongholdFeet(player) : feet(player);
  const repeatedAt = pos => visited.filter(tile => tile.every((coordinate, axis) => coordinate === pos[axis])).length > 2;
  // gzfD9I: survey the full ten-block stride before fleeing down an open lane.
  const width = preferredGround || chooseRoute || allowRetreatGap || leaveCrossfire ? 23 : 17;
  // fkqggT: survey the supports through the valley, not just the first landing.
  // wAeqYM: back at the same ledge, check support through a full six-step descent.
  // 5mXpB1: recheck the full descent when following a planned route, including the lower exits.
  // ktfGBA: the first few downhill steps can approach a pursuer before the lower path gains clearance.
  const height = allowRetreatGap || leaveCrossfire || (checkDropExit && maxDrop === 3) ? (longDryRoute || repeatedAt(origin) ? 39 : 19)
    // Q2aNoq: survey the full climb and its headroom when repeated footing calls for stairs.
    : (rejectedClimbs && repeatedAt(origin))
      || ['surface', 'elevation', 'uphill', 'cave', 'iron', 'downhill', 'timber'].includes(preferredGround) ? 15 : 9;
  // vsPvA1: look as far up as ahead for a roof, without enlarging the underground scan.
  const extraAbove = avoidOverheadCover && preferPasture ? Math.max(0, (width - height) / 2) : 0;
  const lift = Math.ceil(extraAbove / 2);
  // j9Xq4U: a row of safe drops can continue below the survey. Look down to the
  // support at the far edge of a descent without losing sight of the headroom.
  const downhill = preferredGround === 'downhill' || destination?.[1] < origin[1];
  const depth = checkDropExit && maxDrop === 3 && downhill ? Math.floor(width / 2) * maxDrop + 1 : 0;
  const lower = Math.max(0, Math.ceil((depth - Math.floor(height / 2)) / 2));
  const volume = observed ?? await action('get_blocks', {
    center: [origin[0], origin[1] + lift - lower, origin[2]], size: [width, height + 2 * (lift + lower), width], format: 'json',
  });
  if (!volume) return false;
  if (leaveCrossfire) {
    // tdtHEu: a shot moved the scout onto the other side of the outpost
    // corner during the survey. Anchor the walk on the actual landing.
    const current = await observeAfterLanding(action);
    if (!current?.inWorld || current.dead) return false;
    if (!current.onGround && !current.inWater) {
      onBlocked?.('waiting for retreat footing');
      return false;
    }
    player = current;
    origin = feet(player);
  }
  // 0iXPTo: don't turn away from a ridge because of a mob buried under it.
  if (player.onGround && scoutHazardPositions.length) {
    const { x, y, z } = player.position;
    scoutHazardPositions = scoutHazardPositions.filter(([tx, ty, tz]) =>
      y - ty < ROCK_CHECK_HEIGHT || !rockBetween(volume, [x, y + 1.3, z], [tx, ty + 1.3, tz]));
  }
  // IKQBsu: use the same terrain survey to take cover before running past a safe spot.
  if (preferShelter && !leaveCrossfire && await shelterUnderRangedFire(action, player, { volume, fled: fledArchers.get(visited) })) return true;
  const surveyedFeet = (pose, tile) => routeFeet(pose, volume, tile);
  const center = surveyedFeet(player, origin);
  const [x, y, z] = center;
  // qfi0k8, 2mq8G3: clear the hazard touching our feet, even across a tile edge.
  if (player.onGround) {
    const hazard = volume.cells?.find(c => (c.y === origin[1] || c.y === y)
      && (c.b === 'minecraft:sweet_berry_bush' || (player.onFire && /^minecraft:(?:soul_)?fire$/.test(c.b)))
      && overlapsFootprint(player.position, c.x, c.z));
    if (hazard && (await breakVisible(action, [hazard.x, hazard.y, hazard.z], undefined,
      { expectedBlock: hazard.b }))?.broken) return true;
  }
  // NbJZyL: get out of powder snow before choosing the next walking direction.
  if (volume.cells?.some(cell => cell.b === 'minecraft:powder_snow' && cell.x === x && cell.z === z
      && (cell.y === y || cell.y === y + 1))) return escapePowderSnow(action, player);
  // YKQSrc: pack a first meal for Mushroom when the wool route passes a garden.
  if (firstMeal && !scoutHazardPositions.length && await forageBlocks(action, player, visited, rejectedSteps,
      firstMeal, { withinReach: volume })) return true;
  if (bedDye && player.onGround && !player.inWater) {
    const source = bedDyePatch(player, volume.cells, bedDye.stock, bedDye.tried);
    if (source) {
      bedDye.tried.add(String(source.pos));
      await collectDyeSource(action, source);
      return true;
    }
  }
  if (webSword && await salvageNearbyMaterial(action, player, center, volume, visited, rejectedSteps, true, webSword)) return true;
  // Cobwebs pin the player in place: cut any web at body height around them before stepping, like a player would.
  const web = volume.cells?.find(cell => /:cobweb$/.test(cell.b) && Math.abs(cell.x - x) <= 1
    && Math.abs(cell.z - z) <= 1 && cell.y >= y && cell.y <= y + 1);
  if (web && await cutCobweb(action, [web.x, web.y, web.z])) return true;
  // 5oWhEa: if we're scouting freely, spend one ordinary walk on fuel before dark.
  const coalSteps = destination ? 2 : MAX_WALK_SEGMENT;
  const coal = needTorchCoal ? torchCoalFaces(center, volume, coalSteps) : [];
  const besideCoal = ([x, y, z]) => coal.find(({ ore }) => ore.y === y && Math.abs(ore.x - x) + Math.abs(ore.z - z) === 1);
  const adjacentCoal = besideCoal(center);
  if (adjacentCoal && await takeTorchCoal(action, adjacentCoal)) return true;
  if (salvagePlanks && await salvageNearbyMaterial(action, player, center, volume, visited, rejectedSteps, !destination)) return true;
  // Oxyirk: a scout looking for stone needs to get off the treetops too.
  const defaultDropCanopy = !leaveCanopy && (preferredGround === 'surface' || preferredGround === 'stone')
    && !avoid && !exactTargets
    ? current => descendExpeditionCanopy(action, current, { maxDrop: 3, visited, toward: destination, rejected: rejectedSteps })
    : undefined;
  // yLgBmJ: use the same tree supports as the checked descent, including exposed roots.
  const canDescend = leaveCanopy ? canopyBlock : block => /_leaves$/.test(block);
  const dropCanopy = leaveCanopy ?? defaultDropCanopy;
  const onCanopy = dropCanopy && player.onGround && volume.cells.some(cell => cell.x === x && cell.z === z
    && cell.y === y - 1 && canDescend(cell.b));
  // PCUAli: walk toward a level or higher sighting before cutting the branch beneath us.
  // 1ZTCSA: try walking toward adjacent ground before cutting down onto another canopy layer.
  const besideGround = onCanopy && !destination
    && volume.cells.some(c => c.x === x && c.z === z && c.y === y - 2 && canopyBlock(c.b))
    && volume.cells.some(c => Math.abs(c.x - x) + Math.abs(c.z - z) === 1
      && c.y >= y - 2 && c.y <= y && hasDrySupport(c.b) && !canopyBlock(c.b));
  const crossCanopy = destination?.[1] >= y || besideGround;
  if (onCanopy && !crossCanopy && await dropCanopy(player)) return true;
  // hIKsI8, O0VC9i: take a clear level line across open scouting ground in one walk.
  const smoothWalk = destination ? preferredGround === 'surface' && !avoidOverheadCover
    : preferredGround === 'timber' || preferPasture;
  const smoothFrom = smoothWalk && player.dimension === 'minecraft:overworld'
    && player.onGround && !player.inWater && !player.onFire && !isBedtime(player)
    && !volume.stats?.unloadedChunks && !player.threats?.some(threat => threat.distance <= 16)
    && !chooseRoute && !preferInland
    ? [player.position.x, player.position.z] : undefined;
  let planned;
  // yS6Y4E: even a short walk uphill needs surveyed headroom at every step.
  const footing = { plannedRoute, allowTwoBlockDrop, maxDrop, checkDropExit, avoidOverheadCover, stayNear, longDryRoute, checkBranches, preferInland, preferPasture, waterHorizon,
    explorationSector, hazardsUseBlockCenters, stayOutsideHazards, smoothFrom, survey: volume, requireStoneFace };
  if (guardProgress) footing.plannedRoute = route => { planned = route; };
  if (player.inWorld && player.onGround && !player.inWater && !volume.stats?.unloadedChunks
      && !volume.cells.some(cell => cell.x === x && cell.y === y - 1 && cell.z === z && hasDrySupport(cell.b))) {
    // FnuIPS: finish stepping down into a clear target directly below before backing onto the rim.
    const below = [x, y - 1, z];
    if (exactTargets?.some(tile => String(tile) === String(below))
        && !rejectedSteps.has(dryStepKey(center, below)) && quarryLandingIsClear(volume.cells, below)) {
      return settleOnDryStep(action, below, setTimeout, true, 8, surveyedFeet, { onLanding: onDryArrival });
    }
    // PdRQpE: crouch back onto the supporting ledge before scouting farther.
    // sLXLu5: the corner of a block can carry the player across both tile seams.
    const adjacentSupport = volume.cells
      .filter(c => c.y === y - 1 && touchesFeet(player.position, c.x, c.z) && hasDrySupport(c.b))
      .map(c => [c.x, y, c.z]);
    // RCHW1T: center on the block already supporting us before applying onward terrain preferences.
    const support = adjacentSupport.length && dryWaypoint(volume.cells, center, visited, undefined,
      undefined, rejectedSteps, avoid, adjacentSupport, { ...footing, recenter: true });
    if (support && adjacentSupport.some(tile => String(tile) === String(support))) {
      const dx = support[0] + 0.5 - player.position.x;
      const dz = support[2] + 0.5 - player.position.z;
      const centered = await action('move', { forward: true, sneak: true,
        yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: Math.min(maxTicks, 7) });
      if (centered?.reason) onBlocked?.(centered.reason);
      // TB1FH8: a bump can undo a crouched step. The only shelf underfoot is still how we get back up.
      const settled = await settleOnDryStep(action, support, setTimeout, true, 8, surveyedFeet);
      if (!settled && adjacentSupport.length > 1) rejectedSteps.add(dryStepKey(center, support));
      return settled;
    }
  }
  const fence = !avoid && volume.cells.find(cell => cell.x === x && cell.y === y && cell.z === z && WOODEN_FENCE.test(cell.b));
  let routeRejections = rejectedSteps;
  let routeFooting = footing;
  let pos = escapeHazards && !volume.stats?.unloadedChunks
    ? dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps, avoid, exactTargets,
      { ...footing, escapeHazards }) : null;
  // 8p7E1d, WzbA3I: look past the first turn to get clear of crossfire.
  // A mob in a cave beneath the escape lane cannot block that lane.
  if (leaveCrossfire && !volume.stats?.unloadedChunks) {
    const dangers = avoid.filter(([tx, ty, tz]) => y - ty < ROCK_CHECK_HEIGHT
      || !rockBetween(volume, [x, y + 1.3, z], [tx, ty + 1.3, tz]));
    const from = blockCenter(center);
    const archers = leaveCrossfire.archers;
    const outsideArcherRange = archers.every(({ pos }) => hazardClearance(pos, from) >= CLOSE_ARCHER_RANGE);
    const protection = new Map();
    let crossfireRoute;
    let blockAt;
    const scoreEndpoint = (_step, route, block) => {
      blockAt = block;
      const [fx, , fz] = route[0];
      const turn = route.findIndex(([sx, , sz], i) =>
        sx !== x + (i + 1) * (fx - x) || sz !== z + (i + 1) * (fz - z));
      const stride = Math.min(MAX_WALK_SEGMENT, turn < 0 ? route.length : turn);
      // RTcAA2: the uphill leg gave every pursuer a shot. Count the lines of fire
      // the terrain blocks along the walk we can take now, before the first turn.
      // fE7SnF: credit only the separation gained before turning.
      const landing = blockCenter(route[stride - 1]);
      let score = Math.min(...dangers.map(hazard => hazardClearance(hazard, landing)));
      for (let i = 0; i < stride; i++) {
        const tile = route[i];
        if (!protection.has(tile)) {
          const at = blockCenter(tile);
          // 7nmmQp: the distant endpoint was beyond the archers, but the
          // executable walk ran toward their open shots before reaching it.
          protection.set(tile, archers.reduce((value, { pos, eye }) => {
            if (!seesAnyBlock([eye], block, tile)) return value + 1;
            return value - Number(outsideArcherRange && hazardClearance(pos, at) < CLOSE_ARCHER_RANGE);
          }, 0));
        }
        score += 1 + protection.get(tile);
      }
      return score;
    };
    pos = dryWaypoint(volume.cells, center, visited, undefined, undefined, rejectedSteps, dangers, undefined,
      { ...footing, stayOutsideHazards: true, minimumHazardClearance: 3.5, minimumRange: CLOSE_ARCHER_RANGE,
        maxDrop: 2, checkDropExit: true, searchSteps: ARCHER_WARNING_DISTANCE,
        acceptEndpoint: (step, route) => leaveCrossfire.acceptEndpoint(step, route, center),
        scoreEndpoint, plannedRoute: route => {
          crossfireRoute = route;
          footing.plannedRoute?.(route);
        } });
    if (pos && leaveCrossfire.hiddenEyes?.length) {
      // RTcAA2: once a ridge has blocked the volley, reassess from the last
      // sheltered tile before the planned walk opens those firing lines again.
      const screened = leaveCrossfire.hiddenEyes.filter(eye =>
        !seesAnyBlock([eye], blockAt, center, ARCHER_WARNING_DISTANCE));
      const stride = crossfireRoute.slice(0, crossfireRoute.indexOf(pos) + 1);
      let lowest = y;
      const reassess = stride.findIndex(tile => {
        // C3UyHg: the shooters moved during the descent. Reobserve from
        // the hollow before climbing out of it on the same walk.
        if (screened.length && lowest < y && tile[1] > lowest) return true;
        lowest = Math.min(lowest, tile[1]);
        return seesAnyBlock(screened, blockAt, tile, ARCHER_WARNING_DISTANCE);
      });
      if (reassess > 0) pos = stride[reassess - 1];
    }
  }
  // MGYcmg: keep a lead over the pursuing archers, but dig when there is no long escape lane.
  if (leaveCrossfire && !pos && preferShelter
      && await shelterUnderRangedFire(action, player, { volume, fled: fledArchers.get(visited) })) return true;
  // OH1mQd, wxxGwN: give nearby threats room even when a ridge blocks the view.
  if (!pos && (allowRetreatGap || !avoid && (avoidNearbyMobs || scoutHazardPositions.length))) {
    const hazards = avoid ?? (avoidNearbyMobs || allowRetreatGap ? await scoutHazards(action, player) : []).concat(scoutHazardPositions);
    if (hazards.length) {
      routeFooting = { ...footing, hazardsUseBlockCenters: true };
      // Iz60p2: run down a two-block ledge when the landing has a surveyed way out.
      if (allowRetreatGap && !volume.stats?.unloadedChunks) {
        routeFooting.allowTwoBlockDrop = true;
        routeFooting.checkDropExit = true;
      }
      // VhKwmu: after backing out of a dead end, take a safer turn before retracing the same escape.
      const turn = allowRetreatGap && recentScoutingReversal(visited);
      const exits = turn ? new Set([...rejectedSteps, dryStepKey(center, turn)]) : rejectedSteps;
      if (turn) {
        pos = dryWaypoint(volume.cells, center, visited, destination, preferredGround, exits, hazards, exactTargets, routeFooting);
      }
      const sidestepClearance = allowRetreatGap ? 3.5 : 5;
      // i7YnGx: when flanked, take a clear lane that opens distance from every pursuer on this walk.
      // RJ3IHh: after reversing, try a clear lane that gains distance before retracing the same dead end.
      if (!pos && allowRetreatGap && (turn || hazards.length > 1) && !volume.stats?.unloadedChunks) {
        // t5kchV: inside five blocks, gain clearance on each step until the lane gets us clear.
        const clear = (step, margin = 5) => hazards.every(hazard => hazardClearance(hazard, blockCenter(step)) >= margin);
        // 0gGfcJ: a distant mob behind a ridge should not veto the run away from both visible attackers.
        const chasing = pursuers?.length ? pursuers : hazards;
        const from = blockCenter(center);
        const opensSpace = (step, route) => {
          // MPdf1p: allow bends after reversing. Otherwise we only commit to the first straight leg.
          if (!turn && Math.max(Math.abs(step[0] - x), Math.abs(step[2] - z)) !== route.length) return false;
          const to = blockCenter(step);
          return clear(step) && saferHazardStep(hazards, from, to)
            && chasing.every(hazard => saferHazardStep([hazard], from, to));
        };
        const lane = margin => dryWaypoint(volume.cells, center, visited, undefined, preferredGround, exits, hazards,
          undefined, { ...routeFooting, stayOutsideHazards: clear(center, margin), minimumHazardClearance: margin, acceptEndpoint: opensSpace });
        pos = lane(5);
        // G4IOv1: before settling for a single step, try a straight run that stays outside the sidestep buffer.
        if (!pos && !turn && !clear(center) && clear(center, sidestepClearance)) pos = lane(sidestepClearance);
      }
      pos ??= dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps, hazards,
        exactTargets, routeFooting);
      // UZLpFJ, sOJj3Q: a sidestep must stay clear of every mob and open more space beyond the first turn.
      if (!pos && (allowRetreatGap || hazards.length > 1) && !exactTargets && !volume.stats?.unloadedChunks) {
        // zZt6OW: when already trapped, take a clear exit in any direction.
        routeFooting = { ...routeFooting, stayOutsideHazards: true, minimumHazardClearance: sidestepClearance,
          acceptEndpoint: step => saferHazardStep(hazards, blockCenter(center), blockCenter(step)) };
        pos = dryWaypoint(volume.cells, center, visited, allowRetreatGap ? undefined : destination, preferredGround, rejectedSteps, hazards,
          undefined, routeFooting);
      }
      if (pos) avoid = hazards;
      else routeFooting = footing;
    }
  }
  // r67aTY: check the ore again after approaching on dry footing.
  if (!pos && !avoid && !scoutHazardPositions.length && !adjacentCoal && coal.length) {
    const stands = coal.flatMap(({ ore: { x, y, z } }) =>
      [[x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1]])
      .filter(step => !visited.some(tile => String(tile) === String(step)));
    const approach = { ...footing, searchSteps: coalSteps, maxDrop: 1, avoidCanopy: true };
    pos = dryWaypoint(volume.cells, center, visited, undefined, undefined, rejectedSteps, undefined, stands, approach);
    if (pos) routeFooting = approach;
  }
  if (!pos && avoidReversal) {
    const withoutReversal = new Set([...rejectedSteps, dryStepKey(center, avoidReversal)]);
    pos = dryWaypoint(volume.cells, center, visited, destination, preferredGround, withoutReversal, avoid, exactTargets, footing);
    if (pos) routeRejections = withoutReversal;
  }
  // PtRGDa: take a ground route out of the current patch before climbing back onto the canopy.
  if (!pos && preferredGround === 'grass' && !destination && !exactTargets) {
    // FNclhE: on recently revisited footing, let short dry turns compete with longer walks.
    // vZKKFI: on a partial block the trail can record the player's feet a block below the route.
    const revisiting = visited.slice(-8, -1).some(([vx, vy, vz]) =>
      vx === x && vz === z && (vy === y || vy === origin[1]));
    const ground = { ...footing, avoidCanopy: true, minimumRange: revisiting ? 0 : SCOUT_GROUND_RANGE };
    pos = dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps, avoid, exactTargets, ground);
    if (pos) routeFooting = ground;
  }
  pos ??= dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps, avoid, exactTargets, footing);
  // YI071W: if the entire survey is roofed, keep walking until there's a way outside.
  if (!pos && avoidOverheadCover && (preferPasture || preferredGround === 'elevation')) {
    routeFooting = { ...footing, avoidOverheadCover: false };
    pos = dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps, avoid, exactTargets, routeFooting);
  }
  const distance = tile => Math.hypot(...tile.map((value, axis) => value - destination[axis]));
  // dCwE3t: an open walk can lead back down while a roofed route continues the climb toward timber.
  if (salvagePlanks && avoidOverheadCover && destination?.[1] > y + 1 && pos?.[1] < y
      && player.onGround && !player.inWater && !player.onFire && !volume.stats?.unloadedChunks
      && !avoid && !exactTargets && !stayNear && !chooseRoute && !scoutHazardPositions.length) {
    // uZYYcM: a climb on this side of the valley can gain height while taking us farther from the trees.
    const timberRange = ([x, , z]) => Math.hypot(x - destination[0], z - destination[2]);
    const startRange = timberRange(center);
    const ascent = { ...footing, avoidOverheadCover: false,
      acceptEndpoint: (tile, route) => tile[1] > y && distance(tile) < distance(center)
        && timberRange(tile) < startRange && route.every(step => step[1] >= y) };
    const climb = dryWaypoint(volume.cells, center, visited, destination, preferredGround, rejectedSteps,
      undefined, undefined, ascent);
    if (climb) {
      pos = climb;
      routeFooting = ascent;
    }
  }
  // qDPykT, OGtQJr: before retracing a ledge, cut a supported step closer to the uphill goal.
  const previous = avoidReversal ?? visited.at(-2);
  const turnsBack = pos && previous && dryStepKey(center, pos) === dryStepKey(center, previous);
  // AA40uI: before doubling back on a pursuit, swim to a surveyed bank closer to the goal.
  if (turnsBack && destination && rejectedClimbs && !avoid && !exactTargets && !stayNear
      && canStartSurveyedSwim(player) && !scoutHazardPositions.length && !volume.stats?.unloadedChunks) {
    const acceptBank = tile => distance(tile) < distance(center) && !visited.some(step => String(step) === String(tile));
    if (waterExitWaypoint(volume.cells, center, y + 6, { fromShore: true, toward: destination, acceptBank })?.waypoint) {
      return swimToDryGround(action, player, true, destination, { acceptBank });
    }
  }
  // wpAxVT: climbing back onto the step we just left can still take us farther from the flock.
  const retracing = turnsBack && (pos[1] <= y || destination && distance(pos) > distance(center));
  // HhWhXC: When scouting freely, take a dry shelter exit before retracing the hall.
  if (retracing && !destination && !exactTargets && !avoid && !stayNear && !requireStoneFace
      && player.onGround && !player.inWater && !volume.stats?.unloadedChunks) {
    const exit = shelterExitBeside(volume.cells, center);
    if (exit && !rejectedSteps.has(dryStepKey(center, exit.entrance))) {
      if (await leaveShelter(action, exit)) return true;
      rejectedSteps.add(dryStepKey(center, exit.entrance));
      return false;
    }
  }
  // J8zW0P: stepping back up to the ledge that just led us here repeats the same loop.
  const repeatingStep = pos && String(pos) === String(visited.at(-2)) && String(center) === String(visited.at(-3));
  // RrrkDl: when surface scouting offers no uphill walk, build up to a surveyed exit.
  if (preferPasture && !destination && rejectedClimbs && !avoid && !exactTargets && !stayNear
      && pos && pos[1] <= y && !scoutHazardPositions.length
      && volume.cells.some(c => c.y > y && Math.abs(c.x - x) + Math.abs(c.z - z) === 1 && hasDrySupport(c.b))) {
    if (await climbWithEarth(action, player)) return true;
    // UzQBXL: borrow the exposed block while this exit is still beside us on a repeat visit.
    if (salvagePlanks) {
      const nearbyLoop = visited.slice(-8, -1).some(repeatedAt);
      if ((nearbyLoop || visited.slice(0, -1).some(tile => String(tile) === String(center)))
          && await digForPillar(action, player, volume, { exposedOnly: true, allowAdjacent: nearbyLoop })) return true;
    }
  }
  // U5FcCv: try a supported stair before descending farther from an uphill goal.
  const returningToLedge = retracing || repeatingStep || (!pos && avoidReversal);
  const walkingAway = destination && pos && distance(pos) > distance(center);
  const uphill = destination?.[1] > y + 1;
  // OARmnF, FUOoZO: try a closer step before doubling back away from a goal, even if it isn't uphill.
  if (rejectedClimbs && !player.onFire && (walkingAway && (repeatedAt(center) || turnsBack && !avoid)
      || uphill && (returningToLedge || walkingAway && pos[1] < y))) {
    const untried = new Set(rejectedClimbs);
    const cut = {
      // dgPjnn: clear safe headroom for the next uphill step before retracing the climb.
      anchor: destination, rejectedClimbs, approachSurvey: volume, allowCeiling: true,
      maxAnchorDistance: Math.hypot(destination[0] - player.position.x,
        destination[1] - player.position.y, destination[2] - player.position.z),
    };
    if (await cutScoutingFoothold(action, player, cut)) return true;
    // n36L2I: if the wall resists the cut, build up before retracing the bank.
    if (uphill && returningToLedge && !avoid && !exactTargets && !stayNear && await climbWithEarth(action, player)) return true;
    // 2gnNPg: with no pick and nothing to build with, a player punches through the granite step rather than
    // walk back down from a tree overhead.
    if (uphill && await cutScoutingFoothold(action, player, { ...cut, allowHandRock: true, rejectedClimbs: untried })) {
      for (const landing of untried) rejectedClimbs.add(landing);
      return true;
    }
  }
  if (!pos && requireStoneFace) return false;
  if (!pos && onCanopy && crossCanopy && await dropCanopy(player)) return true;
  // dDbZhw: when the canopy has no safe drop here, walk across it to a checked landing.
  if (!pos && leaveCanopy && onCanopy && !exactTargets && !volume.stats?.unloadedChunks) {
    pos = dryWaypoint(volume.cells, center, visited, destination, undefined, rejectedSteps, avoid, undefined, {
      ...footing, acceptEndpoint: tile => canopyLanding(volume.cells, tile, player.health)?.[1] < y,
    });
  }
  if (!pos && fence && await clearOverlappingFence(action, center, fence.b)) return true;
  if ((avoid || exactTargets || stayNear) && !pos) return false;
  // GdFJQu: footsteps on mud and paths are recorded slightly below the planned walk height.
  const repeated = repeatedAt(center) || (center !== origin && repeatedAt(origin));
  // 8Dpp8z: before repeating a branch walk, open a step into a trunk we can descend.
  if (onCanopy && leaveCanopy && !avoid && !exactTargets && !stayNear
      && (!pos || retracing || repeated) && !volume.stats?.unloadedChunks
      && player.health >= 8 && !player.inWater && !player.onFire) {
    for (const log of volume.cells) {
      if (log.y !== y || !log.b.endsWith('_log') || Math.abs(log.x - x) + Math.abs(log.z - z) !== 1) continue;
      const step = [log.x, y, log.z];
      if (rejectedSteps.has(dryStepKey(center, step))
          || volume.cells.some(c => c.x === log.x && c.z === log.z && c.y === y + 1)
          || canopyLanding(volume.cells, step, player.health)?.[1] !== y - 1) continue;
      if ((await action('break_block', { pos: step, maxTicks: 100 }))?.broken) {
        return takeWalkOpening(action, step);
      }
    }
  }
  const backtracking = preferPasture && !destination && turnsBack && !scoutHazardPositions.length;
  // When the only walks lead back through searched ground, cut supported steps toward fresh terrain.
  if (repeated && rejectedClimbs && await escapeScoutingLedge(action, player, rejectedClimbs,
    { survey: volume, allowHandRock: true, searched: visited,
      // KTj54l: follow the walk that gets us off the ledge before choosing another scouting direction.
      followExit: backtracking && !avoid && !exactTargets && !stayNear })) return true;
  // bYGnM8: nothing to cut either? Then get our feet wet before pacing the same patch again.
  // KWWxP5: try a short crossing to fresh ground before scouting back along the approach.
  if ((repeated || backtracking) && rejectedClimbs && !avoid && !exactTargets && !stayNear && !volume.stats?.unloadedChunks) {
    const searched = backtracking || (!destination && pos && visited.some(([vx, , vz]) => vx === pos[0] && vz === pos[2]));
    const waded = await wadeOut(action, player, volume.cells, surveyedFeet, searched ? visited : []);
    if (waded !== undefined) return waded;
  }
  // 9TUUOL: clear a supported exit before walking back into the same dead end.
  const repeatsDeadEnd = avoidReversal && pos && dryStepKey(center, pos) === dryStepKey(center, avoidReversal);
  // UBTLOJ, 40vmkl: before retracing a scouting route, clear a supported exit toward the goal if known.
  const openExit = retracing && (preferPasture || (checkDropExit && destination)) && !avoid && !scoutHazardPositions.length
    && player.onGround && !player.inWater && !player.onFire && !volume.stats?.unloadedChunks;
  // zyt1tj: keep a safe retreat step even on familiar ground. Cutting a new exit lets pursuers catch up.
  if (!avoid && !exactTargets && (!pos || repeated || repeatsDeadEnd || openExit)) {
    let obstruction = exitObstruction(volume.cells, center, preferredGround === 'surface' ? destination : undefined,
      openExit ? { toward: destination, rejectedSteps } : undefined);
    // gDp1bm: cross the leaf supporting our perch instead of cutting it away.
    if (obstruction?.[1] === y - 1 && isolatesLeaf(volume.cells, [x, y - 1, z], obstruction)) {
      const across = [obstruction[0], y, obstruction[2]];
      if (!pos && !volume.stats?.unloadedChunks) {
        pos = dryWaypoint(volume.cells, center, visited, undefined, undefined, rejectedSteps, avoid, [across], footing);
      }
      obstruction = undefined;
    }
    // GQHykP: cut a cactus at the base only if losing that column opens a safe walk.
    if (!pos && !obstruction && player.onGround && !player.inWater && !player.onFire && !volume.stats?.unloadedChunks) {
      for (const plant of volume.cells) {
        if (plant.b !== 'minecraft:cactus' || plant.y !== y || Math.abs(plant.x - x) > 1 || Math.abs(plant.z - z) > 1) continue;
        const cleared = volume.cells.filter(cell => cell.x !== plant.x || cell.z !== plant.z
          || cell.y < y || !/^minecraft:cactus(_flower)?$/.test(cell.b));
        if (!dryWaypoint(cleared, center, visited, destination, preferredGround, rejectedSteps, avoid, undefined, footing)) continue;
        if ((await breakVisible(action, [plant.x, y, plant.z], undefined, { expectedBlock: plant.b }))?.broken) return true;
      }
    }
    // aCSOjN: clear foliage over a drop only if the walk planner verifies the landing and a way onward.
    if (!pos && !obstruction && checkDropExit && !volume.stats?.unloadedChunks) {
      for (const plant of volume.cells) {
        if (Math.abs(plant.x - x) + Math.abs(plant.z - z) !== 1 || plant.y < y || plant.y > y + 1
            || !/(_leaves|:bamboo)$/.test(plant.b)) continue;
        const cleared = volume.cells.filter(cell => cell !== plant);
        const step = dryWaypoint(cleared, center, visited, destination, preferredGround, rejectedSteps, avoid, undefined, footing);
        if (step && step[0] === plant.x && step[2] === plant.z && step[1] <= y - 2) {
          obstruction = [plant.x, plant.y, plant.z];
          break;
        }
      }
    }
    if (obstruction) {
      const [x, y, z] = obstruction;
      const table = volume.cells.some(cell => cell.x === x && cell.y === y && cell.z === z
        && cell.b === 'minecraft:crafting_table');
      const removed = table ? await breakVisible(action, obstruction)
        : await action('break_block', { pos: obstruction, maxTicks: 30 });
      if (removed?.broken) return true;
      if (await clearBlockingPlant(action, removed, obstruction, volume, center[1])) return true;
    }
    if (!pos) return false;
  }
  // tc7x4V, FUOoZO: when the walk repeats, cut a checked stair toward the goal or daylight.
  if (repeated && (backtracking || (destination && retracing)) && !avoid && !stayNear && !exactTargets && rejectedClimbs
      && !volume.stats?.unloadedChunks && player.onGround && !player.inWater && !player.onFire) {
    const step = uphillScoutingStep(volume.cells, center, destination ?? center, rejectedClimbs, { allowCeiling: true });
    if (step && (!destination || distance(step.landing) < distance(center))
        && (await action('get_inventory')).slots.some(readyReserveTool)
        && (await action('get_entities', { type: DOG, radius: 8 }))?.entities?.length === 0
        && await cutScoutingFoothold(action, player, {
          anchor: step.landing, landing: step.landing, allowCeiling: true, rejectedClimbs,
        })) return true;
  }
  if (chooseRoute) {
    const exits = new Set(routeRejections);
    const routes = [];
    for (let route = pos; route && routes.length < 3;) {
      const [x, y, z] = route;
      routes.push({
        pos: route,
        revisits: visited.filter(([vx, , vz]) => vx === x && vz === z).length,
        surface: volume.cells.find(cell => cell.x === x && cell.y === y - 1 && cell.z === z)?.b,
      });
      exits.add(dryStepKey(center, route));
      route = dryWaypoint(volume.cells, center, visited, destination, preferredGround, exits, avoid, undefined, routeFooting);
    }
    pos = (await chooseRoute(player, routes, destination)).pos;
  }
  // Waypoint-only callers can opt into shared recovery. Calls that manage
  // their own scouting, companion, or water recovery retain that policy.
  if (maxDrop === 3 && y - pos[1] === 3) {
    // L5uE6C: a settled descent counts toward the goal just like a level walk.
    const landed = await reachQuarryLanding(action, pos, 3, false, onDryArrival);
    if (!landed) rejectedSteps.add(dryStepKey(center, pos));
    return landed;
  }
  // YKQXdg: try a safe way forward before turning back for a single step that
  // loses ground. A longer detour can start backwards and still lead somewhere.
  if (planned?.length === 1 && destination && !exactTargets && !avoid && !stayNear) {
    const gap = tile => Math.hypot(...destination.map((axis, i) => axis - tile[i]));
    if (gap(pos) > gap(center)
        && await recoverWalkRoute(action, finalGoal ?? destination, visited, rejectedSteps, preferredGround, false)) return true;
  }
  const request = { pos, stopDistance: 0.3, maxTicks };
  const result = guardProgress
    ? await walkTowardGoal(action, request, rejectedSteps, player.position, finalGoal ?? exactTargets ?? destination)
    : walkResult(await action('go_to', request));
  if (preferredGround === 'stronghold') recordStrongholdDrop(rejectedSteps, center, result);
  if (result?.goalProgress?.gained) onProgress?.();
  if (result?.trapped) {
    rejectedSteps.add(dryStepKey(center, pos));
    return !avoid && !stayNear && await recoverWalkRoute(action, finalGoal ?? exactTargets ?? destination,
      visited, rejectedSteps, preferredGround);
  }
  if (!result?.arrived && !result?.landingPending && result?.reason) onBlocked?.(result.reason);
  const displacement = Math.hypot(result?.position?.[0] - player.position.x,
    result?.position?.[2] - player.position.z);
  if (!result?.arrived && fence && displacement < 0.35) {
    const stoppedAtFence = result.reason?.includes(`blocked by ${fence.b} at ${center} (feet)`)
      || result.reason?.startsWith('timed out');
    if (stoppedAtFence && await clearOverlappingFence(action, center, fence.b)) return true;
  }
  const stoppedAtDrop = !result?.arrived && result?.reason?.includes('drop of more than 3 blocks');
  if (stoppedAtDrop && overDryLanding(result, pos, y - pos[1])) {
    const settled = await settleOnDryStep(action, pos, setTimeout, true, 8, surveyedFeet,
      { allowNudge: false, onLanding: onDryArrival });
    if (!settled) rejectedSteps.add(dryStepKey(center, pos));
    return settled;
  }
  // y4Qqxr: finish a checked one-block descent when the walker has already reached its rim.
  if (stoppedAtDrop && result.player?.onGround && pos[1] === y - 1
      && result.position?.every((coordinate, axis) => axis === 1 || Math.floor(coordinate) === pos[axis])
      && await nudgeOntoDryQuarryTile(action, await action('observe'), pos, 1, false, onDryArrival)) return true;
  if (stoppedAtDrop && pos[1] === y + 1 && Math.abs(pos[0] - x) + Math.abs(pos[2] - z) === 1) {
    const current = await action('observe');
    if (current?.inWorld && current.onGround && !current.inWater && !current.onFire && !current.dead
        && current.health >= 8 && String(feet(current)) === String(center)) {
      // Native lookahead can reject a short rise based on the ground beyond
      // it. Check the whole jump corridor before using regular movement keys.
      const fresh = await action('get_blocks', { center, size: [5, 7, 5], format: 'json' });
      const supported = fresh?.cells.some(cell => cell.x === x && cell.y === y - 1 && cell.z === z
        && hasDrySupport(cell.b));
      if (supported && !fresh.stats?.unloadedChunks && String(dryWaypoint(fresh.cells, center, visited,
        undefined, preferredGround, rejectedSteps, avoid, [pos], footing)) === String(pos)) {
        const dx = pos[0] + 0.5 - current.position.x;
        const dz = pos[2] + 0.5 - current.position.z;
        await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true, jump: true, ticks: 6 });
        const settled = await settleOnDryStep(action, pos, setTimeout, true, current.health, surveyedFeet);
        if (!settled) rejectedSteps.add(dryStepKey(center, pos));
        return settled;
      }
    }
  }
  // cF0g1k, OI7r1X: wait for footing even when the walker reports arrival mid-jump.
  const needsLanding = result?.landingPending || result?.reason?.startsWith('landed at y ')
    || (result?.arrived && (result.player?.onGround === false || Math.abs(result.position?.[1] - pos[1]) >= 0.9));
  if (needsLanding && await settleOnDryStep(action, pos, setTimeout, false, 8, surveyedFeet,
    { allowNudge: !result.landingPending, onLanding: onDryArrival })) return true;
  // TwHOl4: momentum or a hit can carry a scout past the planned landing.
  // Replan a retreat from the new footing before resuming the old task.
  if (needsLanding && displacement >= 0.6
      && ((avoid && !exactTargets) || ['surface', 'downhill', 'timber'].includes(preferredGround))) return true;
  // 5vGgVh: missing the final landing after walking several blocks doesn't invalidate the first step.
  if (needsLanding && result.arrived && result.position && Math.max(Math.abs(pos[0] - x), Math.abs(pos[2] - z)) > 1
      && Math.floor(result.position[0]) === pos[0] && Math.floor(result.position[2]) === pos[2]) return false;
  // hjGb9g: movement up to a refused drop leaves that approach blocked.
  const moved = !stoppedAtDrop && !terrainBlocked(result) && (result?.arrived || displacement >= 0.6);
  if (onDryArrival && !needsLanding && moved && result?.arrived && result.player?.onGround && !result.player.inWater
      && result.position?.every((value, axis) => Math.floor(value) === pos[axis])) {
    onDryArrival(result.position);
  }
  // k5AP7F: a hit can stop the first stride without blocking that direction.
  const hit = result?.reason?.startsWith('interrupted: took damage');
  if (needsLanding || (!moved && result?.reason && !hit)) rejectedSteps.add(dryStepKey(center, pos));
  return !needsLanding && moved;
}

// 7EPX3x: a snow layer beside the post is walkable cover (every open tile of a snowy village pen had one), so
// it must not hide the way out and leave the player wedged in the fence for a minute.
export async function clearOverlappingFence(action, center, fence) {
  let player = await action('observe');
  for (let check = 0; player?.inWorld && !player.onGround && check < 6; check++) {
    await setTimeout(125);
    player = await action('observe');
  }
  if (!player?.inWorld || !player.onGround || player.dead || player.inWater || player.onFire || player.health < 14
      || player.threats?.some(threat => threat.distance <= 9) || String(feet(player)) !== String(center)) return false;
  const view = await action('get_blocks', { center, size: [5, 5, 5], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const [x, y, z] = center;
  const at = (bx, by, bz) => view.cells.find(cell => cell.x === bx && cell.y === by && cell.z === bz)?.b;
  if (at(x, y, z) !== fence || !hasDrySupport(at(x, y - 1, z))) return false;
  const exit = [[x + 1, z], [x - 1, z], [x, z + 1], [x, z - 1]].some(([tx, tz]) =>
    hasDrySupport(at(tx, y - 1, tz)) && (gap(at(tx, y, tz)) || at(tx, y, tz) === 'minecraft:snow') && gap(at(tx, y + 1, tz)));
  if (!exit) return false;
  // CZCgii: clear the overlapping post from the top down so the lower half is visible.
  if (at(x, y + 1, z) === fence
      && !(await breakVisible(action, [x, y + 1, z], undefined, { expectedBlock: fence }))?.broken) return false;
  return Boolean((await breakVisible(action, center, undefined, { expectedBlock: fence }))?.broken);
}

export function mountedThreatTarget(candidate, entities = []) {
  if (!candidate?.pos) return null;
  if (candidate.vehicle || candidate.mounted || candidate.riding) return candidate;
  const colocated = (a, b) => a?.pos && b?.pos
    && Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2]) <= 1.6
    && Math.abs(a.pos[1] - b.pos[1]) <= 2.4;
  if (HOSTILE_MOUNT.test(candidate.type ?? '')) {
    return entities.find(entity => entity.id !== candidate.id && entity.hostile
      && MOUNTED_RIDER.test(entity.type ?? '') && colocated(entity, candidate)) ?? null;
  }
  if (MOUNTED_RIDER.test(candidate.type ?? '')
      && entities.some(entity => entity.id !== candidate.id
        && HOSTILE_MOUNT.test(entity.type ?? '') && colocated(entity, candidate))) {
    return candidate;
  }
  return null;
}

const CLOSE_ARCHER_RANGE = 6;
// Hostiles farther than this are not part of the fight (mvnsOa).
const LONE_ARCHER_SURROUNDINGS = 14;
const MIN_CROSSFIRE_ARCHERS = 3;

export async function readySword(action, inventory) {
  const sword = SWORDS.map(id => inventory?.slots?.find(stack => stack.id === id && stack.slot < 9)).find(Boolean);
  if (sword) {
    if (sword.slot !== inventory.selectedSlot) await action('select_slot', { slot: sword.slot });
  } else {
    const packed = SWORDS.find(id => inventory?.slots?.some(stack => stack.id === id));
    if (!packed || !await hold(action, packed)) return false;
  }
  return true;
}

const recentAttacker = new WeakMap();

// o14kV2: finish a weak attacker already under the sword, without chasing it.
async function repelAttacker(action, player, target, trail) {
  const hit = player.events?.some(event => event.includes(`damage from ${target.type} #${target.id},`));
  if (hit && Number.isFinite(player.gameTime)) recentAttacker.set(trail, { id: target.id, tick: player.gameTime });
  if (!(target.health > 0 && target.distance <= 4.25 && SWORDS.includes(player.mainHand?.id))) return false;
  let aimed = player;
  if (!(hit && target.health <= 3 && target.distance <= 3)) {
    // HXdqck: if the same pursuer catches up within four seconds, knock it back with a ready sword.
    const last = recentAttacker.get(trail);
    if (!last || last.id !== target.id || !(player.gameTime >= last.tick && player.gameTime <= last.tick + 80)
        || target.type === 'minecraft:creeper' || !player.onGround || player.inWater || !(player.attackStrength >= 0.95)) return false;
    // 33AHZT: the center can be beyond three blocks while the near face is in reach.
    if (target.distance > 3) {
      if (!hit || !player.threats?.some(t => t.id === target.id && t.lineOfSight)) return false;
      const reach = await askReach(action, { entityId: target.id, operation: 'melee', suggest: false });
      if (!reach?.ok || reach.status !== 'ok') return false;
    }
    aimed = await aimAtEntity(action, target.id);
  }
  for (let check = 0; check <= 4; check++) {
    if (check) aimed = await aimAtEntity(action, target.id);
    if (aimed?.crosshair?.id !== target.id || !SWORDS.includes(aimed.mainHand?.id)) return false;
    if (aimed.attackStrength >= 0.95) {
      recentAttacker.delete(trail);
      const strike = await action('attack_entity', { entityId: target.id });
      return Number.isFinite(strike?.attackStrength);
    }
  }
  return false;
}

// csMO6h: five night zombies closed in and the player kept walking toward a fresh one 3.5 blocks away
// (go_to, "out_of_range") while two others stood at its elbow, so 20 HP became 4 without a landed hit.
// A player hits what is already in reach. Hostile land mobs of the target's kind inside reach come first.
export function meleeTargetInReach(entities, target, range) {
  const live = entities?.find(entity => entity.id === target.id && (entity.health ?? 1) > 0);
  if (!live || (live.distance ?? Infinity) > range) return undefined;
  if ((live.distance ?? Infinity) <= 3.2) return live;
  const adjacent = entities.filter(entity => entity.type === live.type && entity.hostile && (entity.health ?? 1) > 0
    && (entity.distance ?? Infinity) <= 3.2).sort((a, b) => a.distance - b.distance)[0];
  return adjacent ?? live;
}

export async function engageCloseThreat(action, player, target, { archer = false, pursued = false } = {}) {
  const range = archer ? CLOSE_ARCHER_RANGE : 12;
  if (player.health < 7) return false;
  // 5UPXQI (S1-stone): climbing out of the dugout, the player swung at a creeper from 2.6 blocks and 20 HP became 0 in
  // one blast. A player never trades blows with a creeper; it is backed away from, not fought.
  if (target?.type === 'minecraft:creeper') return false;
  const inventory = await action('get_inventory');
  if (!await readySword(action, inventory)) return false;
  await action('stop', { closeScreen: Boolean(player.screen) });
  let shield = player.offhand?.id === SHIELD || inventory?.offhand?.id === SHIELD
    || inventory?.slots?.some(stack => stack.id === SHIELD && stack.slot === 40);
  for (let beat = 0; beat < 6; beat++) {
    const view = await action('get_entities', { radius: 14, max: 96 });
    const live = meleeTargetInReach(view?.entities, target, range);
    if (!live) return true;
    const current = await action('observe');
    if (!current?.inWorld || current.dead || current.inWater || current.health < 7) return true;
    if (archer && ((current.health <= 14 && !pursued)
        || !current.threats?.some(t => t.id === target.id && t.lineOfSight)
        || current.threats.some(t => t.id !== target.id && (!pursued || t.distance <= CLOSE_ARCHER_RANGE)))) return true;
    shield = shield || current.offhand?.id === SHIELD;
    await action('look', { entityId: live.id });
    const gap = Number.isFinite(live.distance)
      ? live.distance
      : current.position && live.pos
        ? Math.hypot(live.pos[0] - current.position.x, live.pos[1] - current.position.y, live.pos[2] - current.position.z)
        : Infinity;
    if (gap > 3.6) {
      // Riders charge into reach. A bow user can keep shooting from the same spot.
      if (!archer && shield && gap <= 9) {
        await action('use_item', { ticks: 10 });
      } else {
        await action('go_to', { entityId: live.id, stopDistance: 2.6, maxTicks: 14 });
      }
      continue;
    }
    await awaitSwingCharge(action);
    await action('attack_entity', { entityId: live.id });
  }
  return true;
}

// MiEouD (S1-stone): two cave zombies, wooden sword, swings every 0.37 s. A wooden sword recharges in ~0.6 s, so
// most swings landed at 0.9-2 damage instead of 4 and 20 HP became 5 with both zombies still standing.
// A player waits for the sword to recharge before swinging. Poll the charge, bounded to about 0.8 s.
export async function awaitSwingCharge(action, { pollMs = 100, polls = 8 } = {}) {
  for (let poll = 0; poll < polls; poll++) {
    const aimed = await action('observe');
    if ((aimed?.attackStrength ?? 1) >= 0.85) return true;
    await setTimeout(pollMs);
  }
  return false;
}

const CLOSE_CREEPER_RANGE = 6;
const CLOSE_ZOMBIE_RANGE = 6;

// gltCDw: a zombie walked up while the player quarried before bed. Every pass re-held the pickaxe and stepped away,
// so the sword never came out and 20 HP became 6.5 in six seconds. A player turns and fights a zombie in reach.
export function closeZombieInReach(player) {
  return player?.threats?.find(threat => ZOMBIE.test(threat.type ?? '') && threat.distance <= 4.5);
}

// Gsi3MP: nearest zombie in sight within 8 blocks, the kind that blocks sleep and can be fought.
// SV957i (S0-adopt): a night spider 8.8 blocks away, out of sight, kept the bed answering "monsters nearby" while the
// player clicked it 40 times in two minutes. The bed ignores sightlines, so any melee land mob near the bed is the
// one to clear: zombies in sight within 8, spiders within 10 even behind terrain.
export function closeBedtimeZombie(player) {
  return player?.threats
    ?.filter(threat => !(threat.health <= 0) && (
      (ZOMBIE.test(threat.type ?? '') && threat.distance <= 8 && threat.lineOfSight !== false)
      || (threat.type === 'minecraft:spider' && threat.distance <= 10)))
    .sort((a, b) => a.distance - b.distance)[0];
}

export function isCloseCreeper(threat) {
  return threat.type === 'minecraft:creeper' && threat.distance <= CLOSE_CREEPER_RANGE;
}

// gAfiOk: a creeper walked from 8 blocks to 2.7 in plain sight while the player cut a step, then blew them up.
// Back off before walking past a close creeper, and before digging with one in view. A creeper the player cannot
// see may be behind the rock being worked, so only a seen or hissing one stops the dig.
export function creeperInTheWay(name, player) {
  if (name === 'go_to') return Boolean(player?.threats?.some(isCloseCreeper));
  return name === 'break_block' && Boolean(player?.threats?.some(threat =>
    isCloseCreeper(threat) && (threat.lineOfSight === true || threat.hissing)));
}

export async function retreatFromCloseCreeper(action, player, destination) {
  const threats = player.threats?.filter(isCloseCreeper);
  return Boolean(threats?.length) && retreatFromNearbyMob(action, { ...player, threats }, [], new Set(),
    undefined, undefined, undefined, { destination });
}

// WR9z4m, Q8gL5K: bears with cubs can charge before they appear in the threat list.
export async function giveBearsSpace(action, player, visited, rejectedSteps, rememberEscape, entities) {
  entities ??= (await action('get_entities', { type: POLAR_BEAR, radius: POLAR_BEAR_CLEARANCE, max: 16 }))?.entities;
  const bear = entities?.find(entity => entity.type === POLAR_BEAR && entity.distance <= POLAR_BEAR_CLEARANCE);
  return Boolean(bear) && retreatFromNearbyMob(action, { ...player, threats: [bear] }, visited, rejectedSteps,
    POLAR_BEAR_CLEARANCE, undefined, undefined, rememberEscape);
}

// JVZFzu: a skeleton kept a clear shot for 30 seconds while every retreat step "worked" by moving. The player went
// from 20 HP to 0.1 carrying 83 cobblestone. A wounded player sprints from an archer once; if it can still see them,
// they stack blocks between.
const fledArchers = new WeakMap();

async function wallOffArcher(action, player, archer) {
  if (!player.onGround || player.inWater) return false;
  const [x, y, z] = feet(player);
  const dx = archer.pos[0] - player.position.x;
  const dz = archer.pos[2] - player.position.z;
  // A diagonal shot needs both sides of the corner.
  const sides = [[Math.sign(dx), 0, Math.abs(dx)], [0, Math.sign(dz), Math.abs(dz)]]
    .filter(([, , reach]) => reach > Math.max(Math.abs(dx), Math.abs(dz)) / 3);
  const volume = await action('get_blocks', { center: [x, y, z], size: [3, 5, 3], format: 'json' });
  if (!volume?.cells) return false;
  const blocks = new Map(volume.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  // Work bottom up. Beside a drop, the wall also needs a foundation.
  const wall = sides.flatMap(([sx, sz]) => [y - 1, y, y + 1].map(height => [x + sx, height, z + sz]))
    .filter(pos => gap(blocks.get(String(pos))));
  if (!wall.length || !await holdBuildingBlock(action, undefined, wall.length)) return false;
  let placed = 0;
  for (const pos of wall) {
    const result = await action('place_block', { pos }).catch(() => null);
    if (result?.blockAtPos && !gap(result.blockAtPos)) placed++;
    else if (pos[1] >= y) return false;
  }
  return placed > 0;
}

// sXfclj: with three clear shots the next volley can erase the digging
// window. Use the first safe patch after damage, while the group is distant.
function needsRangedCover(player, fled) {
  if (!(player.health >= 8 && player.health < 20) || player.onFire || isBedtime(player)
      || !player.threats?.every(t => t.distance > 7)) return false;
  // MQtBhe: keep the shelter opportunity when the ridge blocks a known
  // pursuer. A hidden archer never seen on this retreat is not evidence.
  const archers = player.threats.filter(t => (t.lineOfSight || fled?.has(t.id)) && ARCHER.test(t.type) && t.distance <= 16);
  // ncnCnY: without natural regeneration a single shot can now push us
  // below the eight-health scouting floor before the next opening.
  // 9s8uEp: one pillager 12.6 blocks off took 19 -> 3 HP in two minutes of scouting (food 13, no regeneration);
  // the bot dug in only at dusk. A player already down a quarter of their health, with no regeneration to
  // refill it, covers up from a single shooter instead of walking on.
  if (player.health <= 15 && player.food < 18) return archers.length > 0;
  return archers.length >= (player.health <= 14 ? 2 : 3);
}

function crossfireExit(player, visible, creepers, creeperWarning) {
  const archers = visible.filter(entity => ARCHER.test(entity.type));
  if (archers.length < MIN_CROSSFIRE_ARCHERS) return;
  const acceptEndpoint = (step, route, [x, , z]) => {
    const dx = step[0] - x;
    const dz = step[2] - z;
    const [tx, , tz] = blockCenter(step);
    return archers.every(({ pos }) => (tx - pos[0]) * dx + (tz - pos[2]) * dz > 0)
      && creepers.every(({ pos }) => route.every(tile =>
        Math.hypot(...blockCenter(tile).map((v, axis) => v - pos[axis])) > creeperWarning));
  };
  const eyes = archers.map(({ pos: [x, y, z] }) => [Math.floor(x), Math.floor(y + 1.62), Math.floor(z)]);
  const hiddenEyes = eyes.filter((_, index) =>
    !player.threats?.some(threat => threat.id === archers[index].id && threat.lineOfSight));
  return { acceptEndpoint, archers: archers.map(({ pos }, index) => ({ pos, eye: eyes[index] })), hiddenEyes };
}

// zaMkLo: true once the last MAX_STALLED_RETREATS retreats all began within 2 blocks of here.
const MAX_STALLED_RETREATS = 3;
export function tridentRetreatStalled(history, position) {
  history.push([position.x, position.z]);
  if (history.length > MAX_STALLED_RETREATS) history.shift();
  return history.length === MAX_STALLED_RETREATS
    && history.every(([x, z]) => Math.hypot(x - position.x, z - position.z) <= 2);
}

export async function retreatFromNearbyMob(action, player, visited, rejectedSteps,
  warningDistance = 7, creeperWarning = 16, skeletonWarning, { onEscape, destination } = {}) {
  const retreatReach = Math.hypot(8, 8);
  let danger;
  let pursuit;
  let hazards;
  let mountedTarget;
  const wounded = player.health <= 14;
  let exposedToRangedThreat;
  let pursuers;
  let nearHazardCount;
  let reachHazardCount;
  let allowRetreatGap;
  let creeperInRange;
  let leaveCrossfire;
  // QAOHuL: clear the blast threat first so backing away from a nearer mob does not lead into it.
  const threats = [...(player.threats ?? [])].sort((a, b) => Number(isCloseCreeper(b)) - Number(isCloseCreeper(a)));
  const fled = fledArchers.get(visited) ?? new Set();
  const previous = new Set(fled);
  const trackingCrossfire = previous.size >= MIN_CROSSFIRE_ARCHERS;
  if (!trackingCrossfire) {
    for (const id of fled) {
      if (!threats.some(t => t.id === id && t.distance <= EXTENDED_RETREAT_DISTANCE)) fled.delete(id);
    }
  }
  for (const threat of threats) {
    const creeper = threat.type === 'minecraft:creeper';
    const ranged = isRangedThreat(threat);
    const couldBeMounted = Boolean(threat.vehicle || threat.mounted || threat.riding)
      || HOSTILE_MOUNT.test(threat.type ?? '') || MOUNTED_RIDER.test(threat.type ?? '');
    const woundedUnderFire = ranged && wounded;
    // rq48Lm: leave an exposed ranged threat before the first hit. Arrow cover only applies to archers.
    const archer = ARCHER.test(threat.type);
    const exposed = ranged && (threat.lineOfSight === true || archer && fled.has(threat.id))
      && !(archer && player.offhand?.id === SHIELD);
    const rangedWarning = exposed ? Math.max(warningDistance, EXTENDED_RETREAT_DISTANCE) : warningDistance;
    const normalWarning = archer ? skeletonWarning ?? rangedWarning : rangedWarning;
    // HLBNFB: give Endermen extra room before the melee reflex engages. A hidden one
    // across a ravine only needs the usual warning distance unless we're hurt.
    const enderman = isOverworldEnderman(player, threat) && (wounded || threat.lineOfSight !== false);
    const warning = woundedUnderFire || enderman ? Math.max(normalWarning, EXTENDED_RETREAT_DISTANCE) : normalWarning;
    // Mounted spear zombies close fast. The native threat list can omit their horse (#648).
    const surveyRange = couldBeMounted ? Math.max(warning, 12) : warning;
    if (threat.distance > (creeper ? creeperWarning : surveyRange)
        || isDistantDaylightSpider(player, threat)) continue;
    pursuit = woundedUnderFire || threat.distance < (warning > 7 ? 7 : 3) && !creeper;
    const surveyGroup = threats.length > 1 || pursuit || warning > 7 || couldBeMounted || trackingCrossfire;
    // 7apKmQ: include hazards that could enter warning range during a full retreat.
    const nearby = await action('get_entities', surveyGroup
      ? { radius: (creeper ? creeperWarning : surveyRange) + Math.ceil(retreatReach), max: 96 } : { type: threat.type, radius: 18, max: 16 });
    const isHazard = entity => entity.hostile || (threat.type === POLAR_BEAR && entity.type === POLAR_BEAR)
      || HOSTILE_MOUNT.test(entity.type ?? '');
    const candidate = nearby?.entities?.find(entity => entity.id === threat.id && isHazard(entity));
    if (!candidate || (creeper && await separatedByRock(action, player, candidate, threat, destination))) continue;
    mountedTarget = mountedThreatTarget(candidate, nearby?.entities);
    if (!mountedTarget && !creeper && threat.distance > warning) continue;
    // TUt1SA: a zombie can fall off the ledge between the warning and the survey. Keep the high ground.
    if (!mountedTarget && ZOMBIE.test(threat.type) && player.onGround && !player.inWater
        && candidate.pos[1] < player.position.y - 3) {
      const latest = (await action('observe'))?.threats?.find(t => t.id === threat.id);
      if (latest?.lineOfSight === false && latest.distance > 4.5) continue;
    }
    danger = { ...candidate, type: threat.type };
    exposedToRangedThreat = ranged && woundedUnderFire && threat.lineOfSight === true;
    // LBTaby: retreat from the whole group so backing away from one mob doesn't lead straight into another.
    const group = nearby.entities.filter(isHazard);
    // 82JKJw: the same shooters remained in the larger survey past the ridge.
    // Stop tracking one only when that survey no longer confirms it.
    if (trackingCrossfire) {
      const confirmed = new Set(group.filter(entity => ARCHER.test(entity.type)).map(entity => entity.id));
      for (const id of fled) {
        if (!confirmed.has(id)) fled.delete(id);
      }
    }
    hazards = group.map(entity => entity.pos);
    // mvnsOa: the survey reaches 27 blocks, so a zombie and a spider far off hid a lone close skeleton from the fight rule.
    nearHazardCount = group.filter(entity => !(entity.distance > LONE_ARCHER_SURROUNDINGS)).length;
    reachHazardCount = group.filter(entity => !(entity.distance > CLOSE_ARCHER_RANGE)).length;
    const visible = group.filter(entity => threats.some(t => t.id === entity.id && t.lineOfSight));
    pursuers = visible.map(entity => entity.pos);
    const creepers = nearby.entities.filter(entity => entity.type === 'minecraft:creeper');
    allowRetreatGap = !creeper && !creepers.length;
    // 7op4to: a creeper beyond warning range can block a running lane, but not a shaft under our feet.
    creeperInRange = creeper || creepers.some(entity => !(entity.distance > creeperWarning));
    if (!creeperInRange) {
      const chasing = group.filter(entity => visible.includes(entity) || previous.has(entity.id));
      leaveCrossfire = crossfireExit(player, chasing, creepers, creeperWarning);
    }
    break;
  }
  if (!danger) return false;
  if (await repelAttacker(action, player, danger, visited)) return true;
  if (mountedTarget && await engageCloseThreat(action, player, mountedTarget)) return true;
  // X86xDp: running from a lone skeleton at close range led it sixty blocks away from Mushroom.
  // YH8Ij0: a lone pillager followed a wounded scout for 80 seconds (20 -> 4 HP) because only a healthy player
  // fought archers. An archer already fled once and still within sword range cannot be outrun: turn and fight.
  // sJSS4n: at 18 HP a chasing pillager stood 6 blocks off and a second one 8 blocks off. The second one kept the
  // sword in the pack while both walked in (18 -> 4 HP). Against a chaser, only a second hostile in the same sword
  // fight counts.
  const pursued = fled.has(danger.id);
  const duel = pursued ? reachHazardCount === 1 && !creeperInRange
    : !wounded && nearHazardCount === 1 && threats.length === 1;
  if (duel && player.onGround && !player.inWater && ARCHER.test(danger.type)
      && threats.some(t => t.id === danger.id && t.lineOfSight) && danger.distance <= CLOSE_ARCHER_RANGE
      && await engageCloseThreat(action, player, danger, { archer: true, pursued })) return true;
  // Wx5quK: a wounded wool scout walked on 20 -> 4 HP with an iron sword in the pack while a zombie followed it at
  // five blocks and landed every hit from behind. A zombie keeps pace with a walker, so a player who has a sword
  // turns and fights it once it is close, even hurt. engageCloseThreat still stops below 7 HP.
  if (ZOMBIE.test(danger.type) && danger.distance <= CLOSE_ZOMBIE_RANGE && player.onGround && !player.inWater
      && !creeperInRange && await engageCloseThreat(action, player, danger)) return true;
  // xmmjU1: running from the nearest zombie also counts as fleeing every archer with a clear shot.
  if (exposedToRangedThreat && ARCHER.test(danger.type) && fled.has(danger.id)
      && threats.every(threat => threat.distance > 5) && await wallOffArcher(action, player, danger)) return true;
  for (const threat of threats) {
    if (threat.lineOfSight && ARCHER.test(threat.type)) fled.add(threat.id);
  }
  if (fled.size) fledArchers.set(visited, fled);
  const here = feet(player);
  // ei9Zqh: a pursuer just off the path shouldn't turn a straight escape into a diagonal.
  const dx = player.position.x - danger.pos[0];
  const dz = player.position.z - danger.pos[2];
  // Aim as far as a corner of the surveyed square, on the actual escape bearing.
  const scale = retreatReach / (Math.hypot(dx, dz) || 1);
  const away = [here[0] + dx * scale, here[1], here[2] + dz * scale];
  // Fu7DbD: a pillager stood below, and a cliff stood straight away from it. The flight paced two tiles
  // under the cliff until hurt, because the open slope beside it first loses height toward the archer. Back
  // on a tile already fled from, drop the compass bearing and count only the gap along the ground.
  const stalled = visited.some(tile => String(tile) === String(here));
  const gaps = stalled ? hazards.map(([x, , z]) => [x, here[1], z]) : hazards;
  visited.push(here);
  // A blow or ranged commitment reflex while running should not leave the player standing next to the pursuer (#842).
  const reflexes = await action('set_reflexes').catch(() => null);
  const restoreInterrupt = pursuit && reflexes?.interruptOnDamage;
  const restoreCharge = reflexes?.chargeRanged;
  const disable = {};
  if (restoreInterrupt) disable.interruptOnDamage = false;
  if (restoreCharge) disable.chargeRanged = false;
  if (Object.keys(disable).length) await action('set_reflexes', disable);
  try {
    const evade = action.evade ?? action;
    let interruptedByCombat = false;
    let nativeFlee = false;
    // Take the escape step before regrouping with Mushroom (8gb7Pw).
    // ohSDdb: measure mob clearance at the block centers the player walks to.
    // NGKY9G: drop the escape bearing if it would leave us closer to another threat.
    const bearing = !stalled && saferHazardStep(hazards, blockCenter(here), blockCenter(away)) ? away : undefined;
    // z794Xz: when the wall breaks sight, use that cover to dig before stepping back into the same archer's view.
    const underFire = exposedToRangedThreat || (wounded && fled.has(danger.id)) || needsRangedCover(player);
    const preferShelter = underFire && !creeperInRange && threats.every(t => t.distance > 7);
    const moved = await stepOut(evade, player, visited, bearing, undefined, rejectedSteps, undefined, gaps,
      pursuit ? 40 : 90, { hazardsUseBlockCenters: true, allowRetreatGap, pursuers, leaveCrossfire, preferShelter, onBlocked: reason => {
        // qV6gyL: yield to native retreat movement before resuming the interrupted task.
        nativeFlee = reason === 'interrupted: fleeing a creeper'
          || reason === 'interrupted: retreating from a nearby threat';
        interruptedByCombat = reason.includes('took damage') || reason.includes('committed to')
          || reason === 'backed away from a creeper' || reason === 'waiting for retreat footing';
      } });
    // EtBCx1: a stop immediately after the native flee took over cut its movement short.
    if (nativeFlee) {
      for (let check = 0; check < 8; check++) {
        await setTimeout(125);
        if (!((await evade('observe'))?.agent?.moveTicksLeft > 0)) break;
      }
      return true;
    }
    // A hit or reflex interruption can change health and footing even when the retreat barely moved.
    // 6Scp1K: keep the whole group in view for the first scouting step after a retreat.
    if (moved) onEscape?.(hazards);
    if (moved || interruptedByCombat) return true;
  } finally {
    const restore = {};
    if (restoreInterrupt) restore.interruptOnDamage = true;
    if (restoreCharge) restore.chargeRanged = true;
    if (Object.keys(restore).length) await action('set_reflexes', restore);
  }
  // 6nmOeJ: the last safe retreat step ended on an exposed shelf. Take solid
  // cover before the scout can step back into view.
  if (exposedToRangedThreat && !player.threats.some(threat => threat.distance < 5 && !isRangedThreat(threat))
      && await shelterUnderRangedFire(action.evade ?? action, player, { allowNearbySite: true })) return true;
  // No step away from a creeper that is still far off (mVQxgP froze ~480 times in a dirt hole for a creeper 11-14
  // blocks away, then lost Mushroom): a player keeps working and only holds still once it is within 7 blocks.
  if (danger.type !== 'minecraft:creeper' || danger.distance > 7) return false;
  // 18lgqM: cornered with no walk out, put a solid block between our feet and the blast.
  if (player.onGround && !player.inWater && (dx || dz) && Math.abs(danger.pos[1] - player.position.y) < 2
      && threats.some(t => t.id === danger.id && (t.lineOfSight || t.hissing))) {
    const [x, y, z] = here;
    const pos = Math.abs(dx) > Math.abs(dz) ? [x - Math.sign(dx), y, z] : [x, y, z - Math.sign(dz)];
    const site = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
    if (site?.cells && !site.stats?.unloadedChunks && gap(site.cells[0]?.b) && await holdBuildingBlock(action)
        && (await action('place_block', { pos }))?.placed) return true;
  }
  await action('stop');
  await setTimeout(250);
  return true;
}

export async function chooseDistantStarterLog(action, positions, player, surveyedCaps) {
  // eMBQ1c: count the climb to the nearest log. Survey each trunk from the base as before.
  const columns = Map.groupBy(positions, ([x, , z]) => String([x, z]));
  const trees = Array.from(columns.values(), logs => ({
    logs, distance: Math.min(...logs.map(pos => blockReachDistance(player, pos))),
  })).sort((a, b) => a.distance - b.distance);
  // jc8jUy: a mineshaft open to the sky is wood too. Take it when no tree is in the survey.
  let openPost;
  for (const pos of trees.flatMap(tree => tree.logs)) {
    const [logX, logY, logZ] = pos;
    // D4s8ns: a distant mineshaft post can be level with the scout across a ridge.
    if (canReachStarterWood(player, pos)) return pos;

    // Take reachable wood, and prefer a tree over a post holding up planks.
    const key = String(pos);
    const rise = 8;
    let post = surveyedCaps.get(key);
    if (post === undefined) {
      const overhead = await action('get_blocks', {
        center: [logX, logY + rise, logZ], size: [1, 2 * rise + 1, 1], format: 'json',
      });
      if (!overhead?.cells || overhead.stats?.unloadedChunks) return pos;
      const column = new Map(overhead.cells.map(({ y, b }) => [y, b]));
      const log = column.get(logY);
      if (!WOOD_LOGS.includes(log?.replace(/^minecraft:/, ''))) return pos;

      // zbwjjU: a mineshaft post may have several contiguous logs under its cap.
      let top = logY;
      while (column.get(top + 1) === log) top++;
      if (top === logY + 2 * rise) return pos;
      // Kamdyu: a post under a flooded deck is as inaccessible from shore as a buried one.
      const covered = overhead.cells.some(cell => cell.y > top && (isWaterColumnBlock(cell.b)
        || (hasDrySupport(cell.b) && !/(_planks|_log|_fence|rail)$/.test(cell.b))));
      // 1b7Ogm: skip distant trunks topped by water even without a plank deck.
      const cap = column.get(top + 1) ?? '';
      post = (isWaterColumnBlock(cap) || /^minecraft:\w+_planks$/.test(cap)) && (covered ? 'buried' : 'open');
      for (let height = logY; height <= top; height++) {
        surveyedCaps.set(String([logX, height, logZ]), post);
      }
    }
    if (!post) return pos;
    // The clear column has to reach our own height, or the post is deep underground.
    if (post === 'open' && logY + 2 * rise >= player.y) openPost ??= pos;
  }
  return openPost;
}

// PfysJ0: a capped wood scan listed a jungle tree from one tile and dropped it from the next. The "nearest" tree
// flipped on every step, so the scout walked one stair up and down for two minutes and no approach ever stalled.
// Keep heading for a far tree until a clearly closer one turns up. Up close, trust the fresh survey.
export function keepPickedTimber(picked, found, player, nearby = 16) {
  if (!picked || !found) return found;
  const range = blockReachDistance(player, picked);
  return range > nearby && blockReachDistance(player, found) > range - 8 ? picked : found;
}

function blockReachDistance(position, [x, y, z]) {
  return Math.hypot(x + 0.5 - position.x, y + 0.5 - (position.y + 1.62), z + 0.5 - position.z);
}

export function canReachStarterWood(position, pos) {
  return !isBelowFootprint(position, ...pos) && blockReachDistance(position, pos) <= BLOCK_REACH;
}

// QYvXJc: the lowest logs sat behind a leafy skirt the scout could not enter, so the ground that reaches all three
// was out of range. The route bounced between two ledge tiles for 110s. A player who keeps coming back to the same
// tile stops insisting on the bottom log and chops whatever they can reach from the ledge.
const approachTiles = new WeakMap();

export async function approachStarterTrunk(action, player, logs, visited, rejectedSteps, { nearby = false, canCross } = {}) {
  const [x, y, z] = feet(player);
  const tiles = approachTiles.get(visited) ?? [];
  approachTiles.set(visited, tiles);
  tiles.push(String([x, y, z]));
  tiles.splice(0, Math.max(0, tiles.length - 4));
  const bouncing = tiles.length >= 3 && tiles.at(-1) === tiles.at(-3) && tiles.at(-1) !== tiles.at(-2);
  // The caller chops this same array once we are in reach, so trim it in place.
  if (bouncing && logs.length > 1) logs.splice(0, logs.length - 1);
  const [first, approach = first] = logs;
  const inReachFrom = position => logs.every(pos => canReachStarterWood(position, pos));
  // O0TC9x: stay put when we can chop the trunk from our footing, including on the canopy.
  if (player.onGround && !player.inWater && inReachFrom(player.position)) return 'in-reach';
  // cDF6XT, hDpIHZ: even a nearby tree may be across a drop. Route to chopping ground.
  const volume = await action('get_blocks', nearby
    ? { center: [x, y - 2, z], size: [17, 13, 17], format: 'json' }
    : { center: [x, y, z], size: [33, 17, 33], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return 'unreachable';

  // Look for solid footing from which the player can chop all the requested logs.
  const targets = volume.cells.filter(({ x, y, z, b }) => hasDrySupport(b) && !/_(?:log|leaves)$/.test(b)
    && inReachFrom({ x: x + 0.5, y: y + 1, z: z + 0.5 }))
    .map(({ x, y, z }) => [x, y + 1, z]);
  if (!targets.length) return 'unreachable';
  if (await stepOut(action, player, visited, approach, 'surface', rejectedSteps, undefined, undefined, 90,
    { volume, exactTargets: targets, avoidNearbyMobs: true })) return 'routed';
  if (canCross && volume.cells.some(({ b }) => isWaterColumnBlock(b))) {
    const current = await action('observe');
    if (canCross(current) && String(feet(current)) === String([x, y, z])) {
      const choppingGround = new Set(targets.map(String));
      const inReach = tile => choppingGround.has(String(tile));
      if (await leaveSearchedShore(action, current, inReach, approach, volume)) return 'routed';
    }
  }
  return 'unreachable';
}

// ZaUzJL: if the bridge stops waiting mid-chop, finish and verify that log before aiming at the next one.
export async function chopLog(action, pos, maxTicks = 100) {
  const result = await action('break_block', { pos, maxTicks });
  if (!result && await finishObservedBreak(action, pos)) return { broken: true };
  return result;
}

async function finishObservedBreak(action, pos, stillThere = block => WOOD_LOGS.includes(block.replace(/^minecraft:/, ''))) {
  const target = String(pos);
  let player = await action('observe');
  if (player?.agent?.breaking !== target) return false;
  // The bridge can return before the native swing has finished. Keep the
  // exact swing in charge while the world catches up and verify its result.
  return withControllerWheel('finishing the active block break', async () => {
    const deadline = performance.now() + 90_000;
    while (performance.now() < deadline) {
      if (player?.inWorld) {
        if (player.dead || player.health < 8 || player.onFire
            || player.threats?.some(threat => threat.distance < 6)) break;
        if (player.agent?.breaking !== target) {
          const survey = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
          return Boolean(survey?.cells && !survey.stats?.unloadedChunks
            && !survey.cells.some(({ b }) => stillThere(b)));
        }
      }
      await setTimeout(250);
      player = await action('observe');
    }
    await action('stop');
    return false;
  });
}

export async function harvestAimedStarterLog(action, player, visited, rejectedSteps, collectDrops, inventory) {
  const hit = player?.crosshair;
  // 2nz1Ni, XB5v7F: Take the aimed log before scouting unless it supports the player's stance.
  if (!safeCompanionWait(player) || hit?.type !== 'block' || !hit.pos
      || !WOOD_LOGS.includes(hit.block?.replace(/^minecraft:/, ''))
      || isBelowFootprint(player.position, ...hit.pos)) return;
  const [x, y, z] = hit.pos;
  const logs = [hit.pos];
  // f0pQAw: Check both directions along the trunk before pickup changes the player's aim.
  const survey = await action('get_blocks', { center: hit.pos, size: [1, 3, 1], format: 'json' });
  if (survey?.cells && !survey.stats?.unloadedChunks) {
    for (const height of [y - 1, y + 1]) {
      if (height < Math.floor(player.position.y) || !canReachStarterWood(player.position, [x, height, z])) continue;
      if (survey.cells.some(cell => cell.x === x && cell.y === height && cell.z === z && cell.b === hit.block)) {
        logs.push([x, height, z]);
      }
    }
  }
  return chopStarterTrunk(action, logs, visited, rejectedSteps, collectDrops, inventory);
}

export async function chopStarterTrunk(action, logs, visited, rejectedSteps, collectDrops, inventory) {
  // PghkYO: use a carried axe before chopping, even on the first tree or while setting up camp.
  if (inventory) await equipCarriedTool(action, inventory, 'axe');
  // 20T3fI: Once the trunk is yielding wood, finish the harvest and collect the drops before handing over.
  const reason = 'finishing the productive timber harvest';
  let progressing = false;
  let partialHarvest = false;
  const harvest = (...args) => progressing ? withControllerWheel(reason, () => action(...args)) : action(...args);
  const pendingLogs = new Set(logs.map(String));
  trunk: for (const pos of logs) {
    if (!pendingLogs.has(String(pos))) continue;
    // FHQbjm: a pursuer can catch up during a single bare-handed chop.
    if (progressing) {
      const player = await harvest('observe');
      if (!player?.inWorld || player.dead || !player.onGround || player.health < 8
          || await retreatFromNearbyMob(action, player, visited, rejectedSteps)) return false;
    }
    let mined = await chopLog(harvest, pos);
    const clearedCover = new Map();
    while (mined?.status === 'blocked' && mined.blockedAt) {
      const player = await harvest('observe');
      const blocker = mined.blockedAt;
      if (!player?.inWorld || !player.onGround || player.dead || player.health < 8) break;
      // WCnzwB: leave the tree when mobs close in, before clearing any more leaves.
      if (await retreatFromNearbyMob(action, player, visited, rejectedSteps)) return false;
      const { y } = player.position;
      const belowFeet = blocker[1] < Math.floor(y);
      if (isBelowFootprint(player.position, ...blocker)) break;
      const survey = await harvest('get_blocks', { center: blocker, size: [1, 3, 1], format: 'json' });
      if (!survey?.cells || survey.stats?.unloadedChunks) break;
      const at = offset => survey.cells.find(cell => cell.y === blocker[1] + offset)?.b;
      const block = at(0);
      // gIUQyu: harvest an exposed log in the way before trying the lower log again.
      const blockerKey = String(blocker);
      const plannedLog = blockerKey !== String(pos) && pendingLogs.has(blockerKey)
        && WOOD_LOGS.includes(block?.replace(/^minecraft:/, ''));
      // GnOwTz: clear wooden cover beside the player only when it leaves solid footing.
      const wood = /^minecraft:(\w+)_(?:stairs|slab|planks)$/.exec(block)?.[1];
      // raawHK: the space left by our last cut still has the dry footing we checked below it.
      const supported = hasDrySupport(at(-1))
        || (!at(-1) && clearedCover.get(String([blocker[0], blocker[1] - 1, blocker[2]])));
      // Tj3WYw: a supported root can block the swing too. More canopy above it will stay up.
      const woodenCover = (WOOD_TYPES.includes(wood) || block === 'minecraft:mangrove_roots')
        && safeCompanionWait(player) && (!at(1) || canopyBlock(at(1))) && supported
        && !overlapsFootprint(player.position, blocker[0], blocker[2]);
      // MD3SfA: keep clearing vegetation along the swing while each cut reveals a new blocker.
      // Retain the four-cut limit for slower wooden cover (54KtTg).
      // xpa1Ga: brush snow layers out of the swing just like leaves before abandoning a trunk.
      const clearable = !clearedCover.has(blockerKey) && (SOFT_VEGETATION.test(block) || block === 'minecraft:snow'
        // DeLFas: brush overhead snow out of the swing without digging into footing or dropping blocks.
        || (block === 'minecraft:snow_block' && blocker[1] > Math.floor(y) && !at(1))
        || (clearedCover.size < 4 && !belowFeet && woodenCover));
      if (!plannedLog && !clearable) {
        // A buried base can be left in place while we collect the accessible part of the trunk.
        if (belowFeet && pos[1] < Math.floor(y) && safeCompanionWait(player)
            && logs.some(log => log[0] === pos[0] && log[2] === pos[2]
              && log[1] >= Math.floor(y) && pendingLogs.has(String(log)))) {
          partialHarvest = true;
          continue trunk;
        }
        break;
      }
      const cleared = plannedLog ? await chopLog(harvest, blocker)
        : await harvest('break_block', { pos: blocker, maxTicks: woodenCover ? 100 : 30 });
      if (!cleared?.broken) {
        if (cleared) mined = cleared;
        break;
      }
      if (plannedLog) {
        pendingLogs.delete(blockerKey);
        progressing = true;
      } else {
        clearedCover.set(blockerKey, woodenCover);
      }
      mined = await chopLog(harvest, pos);
    }
    if (mined?.broken) {
      pendingLogs.delete(String(pos));
      progressing = true;
      continue;
    }
    // cd7h0O, kPY8bt: defense pauses the chop even on the first log. Recheck safety before resuming.
    if (mined?.reason?.startsWith('interrupted: defending against ')) return { interruptedLog: pos };
    if (mined?.reason?.includes('took damage')) {
      const player = await action('observe');
      if (player?.inWorld && !player.dead) {
        await retreatFromNearbyMob(action, player, visited, rejectedSteps, 16);
      }
      return false;
    }
    // 5dC5Ja: a bee nest hid the base of an oak three blocks away, so we left the whole tree and
    // walked into the sea. A log we cannot see does not condemn the rest of its trunk.
    if (mined?.status === 'blocked' && safeCompanionWait(await harvest('observe'))) {
      partialHarvest = true;
      continue;
    }
    if (!progressing || !safeCompanionWait(await action('observe'))) return false;
    partialHarvest = true;
    break;
  }
  if (progressing && collectDrops) await withControllerWheel(reason, collectDrops);
  if (partialHarvest) return progressing ? 'partial' : false;
  return true;
}

// ahoOxf: stepping down toward a trunk top and back up to the canopy repeated for two minutes beside
// a reachable oak. Try each footing once; after that a player just chops what is in reach.
export function claimTrunkDescent(tried, position) {
  const tile = String([position.x, position.y, position.z].map(Math.floor));
  if (tried.has(tile)) return false;
  tried.add(tile);
  return true;
}

export async function descendStarterTrunk(action, player, matches, visited, rejected) {
  if (player.threats?.some(threat => threat.distance <= 12)) return false;
  const { x, y, z } = player.position;
  const here = [x, y, z].map(Math.floor);
  const logs = matches.flatMap(match => match.positions);
  const timber = new Set(logs.map(String));
  // JO85Cu: the side of a tall trunk is a landing too. Leave two solid logs beneath the opening.
  const trunkOpenings = new Set();
  const tops = logs.filter(([a, h, b]) => {
    if (h > here[1] || h < here[1] - 2 || !timber.has(String([a, h - 1, b]))
        || Math.abs(a - here[0]) > 6 || Math.abs(b - here[2]) > 6) return false;
    if (!timber.has(String([a, h + 1, b]))) return true;
    if (h !== here[1] - 1 || !timber.has(String([a, h + 2, b]))) return false;
    trunkOpenings.add(String([a, h + 1, b]));
    trunkOpenings.add(String([a, h + 2, b]));
    return true;
  });
  if (!tops.length) return false;
  if (tops.some(([a, , b]) => a === here[0] && b === here[2])) {
    return descendExpeditionCanopy(action, player, { maxDrop: 1 });
  }
  const volume = await action('get_blocks', { center: here, size: [15, 9, 15], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const crown = (a, b) => volume.cells.some(c => c.x === a && c.y === here[1] - 1 && c.z === b && canopyBlock(c.b));
  if (!crown(here[0], here[2])) return false;
  // Rx0kdU, uN8gT9: step onto the trunk within one step up or down before cutting its support.
  const targets = tops.map(([a, h, b]) => [a, h < here[1] && crown(a, b) ? here[1] : h + 1, b]);
  // dT43MO: plan the opening at the nearest trunk's height, regardless of which tree species was scanned first.
  const range = ([a, h, b]) => Math.hypot(a - here[0], h - here[1], b - here[2]);
  targets.sort((a, b) => range(a) - range(b));
  const options = { volume, exactTargets: targets, avoidNearbyMobs: true, checkBranches: true };
  // AuRB1Z: clear a direct step onto this trunk before walking away to another one.
  const safe = safeCompanionWait(player);
  const direct = safe && pickupRidgeStep(volume, here, [targets[0]], rejected, 1, true, trunkOpenings);
  if (direct || (safe && !dryWaypoint(volume.cells, here, visited, targets[0], undefined, rejected,
    undefined, targets, { survey: volume, checkBranches: true }))) {
    const next = direct || pickupRidgeStep(volume, here, targets, rejected, 6, true, trunkOpenings);
    if (!next) return false;
    if (!await clearPickupStep(action, player, next.cuts)) return false;
    options.volume = undefined;
    options.exactTargets = [next.step];
  }
  return stepOut(action, player, visited, targets[0], undefined, rejected, undefined, undefined, 90, options);
}

export async function descendExpeditionCanopy(action, player, {
  starterRecovery = false, visited, toward, rejected, maxDrop = Infinity,
} = {}) {
  const safe = current => current?.inWorld && !current.dead && !current.inWater && !current.onFire && current.health >= 8;
  // A pickup walk can return while the scout is still dropping through the canopy.
  for (let wait = 0; safe(player) && !player.onGround && wait < 8; wait++) {
    await setTimeout(125);
    player = await action('observe');
  }
  if (!safe(player) || !player.onGround) return null;
  if (starterRecovery && (player.health < 20
      || player.threats?.some(threat => threat.distance <= 12))) return null;
  // IFxRfN: keep surveyed branch walks available after dusk, when longer drops are unsafe.
  const allowLongDrop = starterRecovery && !(player.timeOfDay >= 11500);
  const start = feet(player);
  const [x, y, z] = start;
  let vineDrop = false;
  const survey = () => vineDrop
    ? action('get_blocks', { center: [x, y - 9, z], size: [3, 19, 3], format: 'json' })
    : action('get_blocks', { center: [x, y - (allowLongDrop ? 3 : 2), z],
      size: [3, allowLongDrop ? 11 : 7, 3], format: 'json' });
  let volume = await survey();
  // T8jpuU: a vine hanging under the leaf is a ladder; look past it to the floor it reaches.
  if (volume?.cells?.some(c => c.x === x && c.z === z && c.y === y - 2 && c.b === 'minecraft:vine')) {
    vineDrop = true;
    volume = await survey();
  }
  // pqTWS3: our feet may still rest on a neighboring leaf after reaching the item column.
  const openStep = !volume?.cells?.some(cell => cell.x === x && cell.z === z && cell.y === y - 1);
  const check = cells => canopyLanding(cells, start, player.health, { starterRecovery: allowLongDrop, openStep });
  let landing = !volume?.stats?.unloadedChunks && check(volume?.cells ?? []);
  // IX8PBf, xpa1Ga: clear a way out before dropping one block onto a trunk, even under snow.
  const aboveTrunk = cells => cells.some(c => c.x === x && c.y === y - 2 && c.z === z && /_log$/.test(c.b));
  if (!landing && maxDrop >= 1 && volume?.cells && !volume.stats?.unloadedChunks && aboveTrunk(volume.cells)
      && !player.threats?.some(threat => threat.distance <= 12)) {
    const cover = volume.cells.find(c => c.y === y && Math.abs(c.x - x) + Math.abs(c.z - z) === 1
      && (/_leaves$/.test(c.b) || c.b === 'minecraft:snow'));
    if (cover && check(volume.cells.filter(c => c !== cover))) {
      const cleared = await action('break_block', { pos: [cover.x, y, cover.z], maxTicks: 30 });
      if (!cleared?.broken) return null;
      player = await action('observe');
      if (!safe(player) || !player.onGround || String(feet(player)) !== String(start)
          || player.threats?.some(threat => threat.distance <= 12)) return null;
      volume = await survey();
      if (!volume?.cells || volume.stats?.unloadedChunks || !aboveTrunk(volume.cells)) return null;
      landing = check(volume.cells);
    }
  }
  if (!landing) {
    return starterRecovery && await stepOffStarterCanopy(action, player, visited, toward, rejected)
      ? action('observe') : null;
  }
  if (y - landing[1] > maxDrop) return null;
  if (openStep) {
    await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 18 });
    return await settleOnDryStep(action, landing) ? action('observe') : null;
  }
  // The player is wider than a point. Center over the checked column so
  // the edge of a neighboring leaf does not catch the fall.
  for (let adjustment = 0; adjustment < 4; adjustment++) {
    const dx = x + 0.5 - player.position.x;
    const dz = z + 0.5 - player.position.z;
    // A 0.6-block-wide player still fits in this column at a 0.2-block offset.
    if (Math.max(Math.abs(dx), Math.abs(dz)) <= 0.2) {
      // 4R08CU, QMPinE: clear loose cover over a checked drop before cutting its support.
      if (volume.cells.some(cell => cell.x === x && cell.y === y && cell.z === z
          && (cell.b === 'minecraft:snow' || cell.b.endsWith('_carpet')))) {
        const cleared = await action('break_block', { pos: start, maxTicks: 30 });
        if (!cleared?.broken) return null;
        player = await action('observe');
        if (!safe(player) || !player.onGround || String(feet(player)) !== String(start)
            || Math.max(Math.abs(x + 0.5 - player.position.x), Math.abs(z + 0.5 - player.position.z)) > 0.2) return null;
      }
      // P82Ls3: finish the drop before a watcher can steer us off the surveyed landing.
      return withControllerWheel('landing after a canopy cut', async () => {
        const removed = await action('break_block', { pos: [x, y - 1, z], maxTicks: 100 });
        return removed?.broken && await settleOnDryStep(action, landing) ? action('observe') : null;
      });
    }
    await action('move', { forward: true, sneak: true, ticks: 3, yaw: Math.atan2(-dx, dz) * 180 / Math.PI });
    player = await action('observe');
    if (!player?.onGround || String(feet(player)) !== String(start)) return null;
  }
  return null;
}

export async function finishStarterCanopyDescent(action, player) {
  // mJqRvw: a tall trunk can need more than six verified steps before reaching crafting ground.
  while (player) {
    const lower = await descendExpeditionCanopy(action, player);
    if (!lower || lower.position.y >= player.position.y) break;
    player = lower;
  }
  return player;
}

export async function escapePowderSnow(action, player) {
  if (!await clearPowderSnow(action, player)) return false;
  player = await action('observe');
  if (!player?.onGround || player.inWater) return true;
  const start = feet(player);
  const survey = await action('get_blocks', { center: start, size: [13, 17, 13], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return true;
  await followPowderSnowExit(action, start, powderSnowExit(survey.cells, start));
  return true;
}

async function followPowderSnowExit(action, start, steps, checkSafety = false) {
  let expected = start;
  const broken = new Set();
  for (const { landing, clear } of steps) {
    if (checkSafety) {
      const current = await action('observe');
      if (!safeCompanionWait(current) || String(feet(current)) !== String(expected)) break;
    }
    for (const pos of clear) {
      if (broken.has(String(pos))) continue;
      if (!(await action('break_block', { pos, maxTicks: 80 }))?.broken) return expected !== start;
      broken.add(String(pos));
    }
    const move = await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 60 });
    const arrived = move?.arrived ? await settleOnDryStep(action, landing)
      : move?.reason?.includes('drop of more than 3 blocks') && await stoppedOnLanding(action, move, landing);
    if (!arrived) break;
    expected = landing;
  }
  return expected !== start;
}

export async function stepOffStarterCanopy(action, player, visited, toward, rejectedSteps) {
  const center = feet(player);
  const [x, y, z] = center;
  const volume = await action('get_blocks', { center, size: [17, 9, 17], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const supports = volume.cells.filter(cell => cell.y === y - 1 && /_(?:leaves|log)$/.test(cell.b));
  if (!supports.some(cell => cell.x === x && cell.z === z)) {
    // The scout's collision box can still be resting on a leaf beside its feet column.
    const support = supports.find(cell => Math.abs(cell.x + 0.5 - player.position.x) < 0.8
      && Math.abs(cell.z + 0.5 - player.position.z) < 0.8
      && !volume.cells.some(block => block.x === cell.x && block.z === cell.z && (block.y === y || block.y === y + 1)));
    if (!support) return false;
    const dx = support.x + 0.5 - player.position.x;
    const dz = support.z + 0.5 - player.position.z;
    await action('move', { forward: true, sneak: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 6 });
    return settleOnDryStep(action, [support.x, y, support.z], setTimeout, true);
  }
  // After chopping, check the next branch before leaving the current one.
  return stepOut(action, player, visited, toward, undefined, rejectedSteps, undefined, undefined, 80,
    { volume, longDryRoute: true, checkBranches: true });
}

// Pbpw0G, gP8aAc: a creeper outside a sealed tunnel can run downhill alongside it.
// OLflpf, bn71gT: a covered staircase can keep going beyond the survey.
// Trace connected air within a warning range for each side. A nearby opening
// into unknown terrain, or a creeper in this passage, still calls for retreat.
async function sealedStep(action, [x, y, z], destination, enemy, rock) {
  if (!destination?.every(Number.isInteger) || Math.abs(destination[1] - y) > 1
      || Math.abs(destination[0] - x) + Math.abs(destination[2] - z) !== 1) return false;
  const view = await action('get_blocks', { center: [x, y, z], size: [17, 17, 17], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const walls = new Set(view.cells.filter(({ b }) => rock.test(b) || /^minecraft:\w+_planks$/.test(b))
    .map(({ x, y, z }) => String([x, y, z])));
  if (!walls.has(String([destination[0], destination[1] - 1, destination[2]]))) return false;
  const danger = String(enemy.map(Math.floor));
  const seen = new Set();
  const queue = [[x, y, z, 0]];
  for (const [tx, ty, tz, steps] of queue) {
    const key = String([tx, ty, tz]);
    if (seen.has(key) || walls.has(key)) continue;
    if (key === danger || Math.max(Math.abs(tx - x), Math.abs(ty - y), Math.abs(tz - z)) >= 8) return false;
    seen.add(key);
    if (steps >= 2 * CLOSE_CREEPER_RANGE) continue;
    queue.push([tx + 1, ty, tz, steps + 1], [tx - 1, ty, tz, steps + 1], [tx, ty + 1, tz, steps + 1],
      [tx, ty - 1, tz, steps + 1], [tx, ty, tz + 1, steps + 1], [tx, ty, tz - 1, steps + 1]);
  }
  return seen.has(String(destination));
}

const ROCK_CHECK_HEIGHT = 6;
// Z1XQPI: count solid layers of coarse dirt and terracotta just like stone above a hidden creeper.
const solidRock = /^minecraft:(?:stone|deepslate|andesite|diorite|granite|tuff|dirt|coarse_dirt|grass_block|cobblestone|(?:[a-z_]+_)?terracotta)$/;

async function separatedByRock(action, player, candidate, { lineOfSight, hissing }, destination) {
  const { x, y, z } = player.position;
  const [tx, ty, tz] = candidate.pos;
  if (!player.onGround || lineOfSight === true || hissing) return false;
  if (Math.abs(y - ty) < ROCK_CHECK_HEIGHT) {
    if (lineOfSight !== false) return false;
    if (await sealedStep(action, feet(player), destination, candidate.pos, solidRock)) return true;
    // VQuUFY: proximity alone is no reason to flee a creeper sealed inside solid rock.
    const base = Math.floor(ty);
    const height = Math.max(2, Math.floor(y) - base);
    const center = [Math.floor(tx), base + Math.floor(height / 2), Math.floor(tz)];
    const view = await action('get_blocks', { center, size: [3, height, 3], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks) return false;
    const solid = view.cells.filter(({ b }) => solidRock.test(b));
    if (solid.filter(cell => cell.y < base + 2).length === 18) return true;
    // TmBlIL: keep walking when solid ground covers every column above a hidden creeper, even on a sloping bank.
    const cover = solid.filter(cell => cell.y >= base + 2);
    return height >= 4 && new Set(cover.map(cell => `${cell.x},${cell.z}`)).size === 9;
  }
  const from = [x, y + 1.3, z];
  const to = [tx, ty + 1.3, tz];
  const low = from.map((value, index) => Math.floor(Math.min(value, to[index])));
  const high = from.map((value, index) => Math.floor(Math.max(value, to[index])));
  const size = high.map((value, index) => value - low[index] + 1);
  const center = low.map((value, index) => value + Math.floor(size[index] / 2));
  const view = await action('get_blocks', { center, size, format: 'json' });
  return rockBetween(view, from, to);
}

function rockBetween(view, from, to) {
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const [upper, lower] = from[1] > to[1] ? [from, to] : [to, from];
  const rock = new Set(view.cells.filter(cell => solidRock.test(cell.b))
    .map(cell => String([cell.x, cell.y, cell.z])));
  let layers = 0;
  for (let height = Math.ceil(lower[1]); height < Math.floor(upper[1]); height++) {
    const progress = (upper[1] - height - 0.5) / (upper[1] - lower[1]);
    const column = [
      Math.floor(upper[0] + progress * (lower[0] - upper[0])),
      height,
      Math.floor(upper[2] + progress * (lower[2] - upper[2])),
    ];
    if (rock.has(String(column)) && ++layers >= 3) return true;
  }
  return false;
}

export function scoutingDetour(trail, { minRise = -12 } = {}) {
  const recent = trail.slice(-8);
  if (recent.length < 8) return null;
  const origin = recent.at(-1);
  // Ahr2ek, 7Q3K0L: retracing a slope one block over is still pacing. Compare height too so switchbacks can climb.
  // zkredp: the whole straight walk has been searched, including tiles between stops.
  const firstWalk = [recent[0], ...walkedBetween(recent[0], recent[1]), recent[1]];
  const earlier = [...firstWalk, recent[2], recent[3]];
  for (let i = 2; i < 4; i++) earlier.push(...walkedBetween(recent[i - 1], recent[i]));
  // EnoOhr: count exact returns from a longer lap without penalizing a fresh parallel path.
  const older = new Set(trail.slice(-12, -8).map(String));
  const retraced = recent.slice(4).every(([x, y, z]) => older.has(String([x, y, z]))
    || earlier.some(([px, py, pz]) => Math.abs(x - px) <= 1 && Math.abs(y - py) <= 1 && Math.abs(z - pz) <= 1));
  // 312vL5: walking the same level stretch twice one block over is already a loop.
  const [from, to, back, again] = recent.slice(-4);
  const beside = ([x, , z], [px, , pz]) => Math.abs(x - px) <= 1 && Math.abs(z - pz) <= 1;
  const repeatedWalk = recent.slice(-4).every(([, y]) => y === origin[1])
    && Math.hypot(from[0] - to[0], from[2] - to[2]) > 4 && beside(from, back) && beside(to, again);
  // hIod6q, a3Qzbm: returning beside the first walk at the same height closes the lap, even over a hill.
  const closedLap = firstWalk.some(tile => tile[1] === origin[1] && beside(tile, origin));
  if (!retraced && !repeatedWalk && !closedLap
      && recent.some(tile => Math.hypot(...tile.map((value, axis) => value - origin[axis])) > 4)) {
    // A longer loop can still revisit the same small patch while each short walk looks different.
    const loop = trail.slice(-16);
    if (loop.length < 16) return null;
    // i2nKWr: a lap returning to the foot of the hill is still a lap. Allow a switchback to gain height.
    const returned = Math.hypot(loop[0][0] - origin[0], loop[0][2] - origin[2]) <= SCOUT_GROUND_RANGE
      && Math.abs(loop[0][1] - origin[1]) <= 2;
    if (!returned && loop.some(([, y]) => Math.abs(y - origin[1]) > 2)) return null;
    const repeatsFooting = new Set(loop.map(String)).size <= 10
      && loop.every(([x, , z]) => Math.hypot(x - origin[0], z - origin[2]) <= 8);
    if (!repeatsFooting) {
      // DmmSq1: count distance spent circling the same patch even when the footing changes.
      const xs = loop.map(([x]) => x);
      const zs = loop.map(([, , z]) => z);
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
      const walked = loop.slice(1).reduce((distance, [x, , z], index) =>
        distance + Math.hypot(x - xs[index], z - zs[index]), 0);
      if (span > 18 || walked < Math.max(24, 2 * span)) return null;
    }
  }
  const anchor = trail.slice(0, -8).findLast(([x, y, z]) => {
    const distance = Math.hypot(x - origin[0], z - origin[2]);
    const rise = y - origin[1];
    return distance >= 9 && distance <= 18 && rise >= minRise && rise <= 12;
  });
  return { origin, anchor, steps: 0, best: Infinity, stalled: 0, walked: [], rejectedClimbs: new Set() };
}

export function scoutingDetourVisits(detour, visited) {
  // zr0JUz: only a deliberate return to an anchor should ignore the outbound trail.
  return detour.anchor ? detour.walked : visited.concat(detour.walked);
}

export function scoutApproachStalled(recent, target, { x, y, z }) {
  // buGo61: a second level walk between the same blocks repeats the route.
  // Give a climb time to reach the upper step where the scout can cut a stair.
  const [from, to, back, again] = recent.slice(-4);
  const repeated = again && from[1] === to[1] && String(from) !== String(to)
    && String(from) === String(back) && String(to) === String(again);
  if (recent.length !== 8 && !repeated) return false;
  const [targetX, targetY, targetZ] = target;
  const [startX, , startZ] = recent[0];
  const range = (px, pz) => Math.hypot(targetX - px, targetZ - pz);
  // i564jx: reaching a new height toward higher timber counts even on a sideways detour.
  const climbedTowardTarget = recent.slice(0, -1).every(([, height]) => Math.min(y, targetY) - height >= 1);
  return !climbedTowardTarget
    && recent.every(tile => Math.hypot(tile[0] - x, tile[2] - z) <= 6)
    && range(startX + 0.5, startZ + 0.5) - range(x, z) < 1;
}

function recentScoutingReversal(trail) {
  const [start, turn, current] = trail.slice(-3);
  if (!current || String(start) === String(turn)) return undefined;
  // 71Y1S7: stepping straight past the return tile still leaves the same dead end behind us.
  if (String(trail.at(-4)) === String(turn) && dryStepKey(start, turn) === dryStepKey(start, current)) return start;
  // a48TEI: retracing a straight walk counts even if we pass the starting tile.
  return dryStepKey(turn, start) === dryStepKey(turn, current) ? turn : undefined;
}

export function timberScoutingRecovery(trail, target, walksWithoutTimber, rejectedAscents, returnedRises = []) {
  if (!target && walksWithoutTimber < 12) return null;
  const detour = scoutingDetour(trail, { minRise: 2 });
  // G7gzHV: the scout climbed back to one ridge again and again and never left a 25-block pocket.
  // A player who has been back up a rise and seen no wood walks on instead.
  if (detour?.anchor && !returnedRises.some(([x, , z]) =>
    Math.hypot(x - detour.anchor[0], z - detour.anchor[2]) <= RETURNED_RISE_RANGE)) return detour;
  // 56IV7p: spawned in a cave, the scout paced two tiles for 150s with no higher trail tile to retrace.
  // With no tree in sight and no trail to climb back to, a player digs a stair up toward the sky.
  if (detour && !target && trail.slice(-8).every(([x, y, z]) => Math.abs(y - detour.origin[1]) <= 1
      && Math.hypot(x - detour.origin[0], z - detour.origin[2]) <= 3)) {
    // GS11z5: moving around the same floor doesn't give a failed climb a new destination.
    const overhead = ([x, y, z]) => [x, y + 10, z];
    if (trail.slice(-8).some(tile => rejectedAscents?.has(String(overhead(tile))))) return null;
    return { ...detour, anchor: overhead(detour.origin) };
  }
  return null;
}

export async function digDownPillar(action, player) {
  if (!player?.onGround || player.inWater || player.health < 8) return false;
  const here = feet(player);
  const view = await action('get_blocks', { center: here, size: [5, 9, 5], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const dig = pillarSummitDig(view.cells, here);
  return Boolean(dig && (await breakVisible(action, dig, undefined, { allowHandRock: true }))?.broken);
}

export async function descendScoutingLedge(action, player, toward, rejected) {
  if (!safeCompanionWait(player)) return false;
  const rim = feet(player);
  const survey = () => action('get_blocks', { center: rim, size: [13, 15, 13], format: 'json' });
  const descent = view => view?.cells && !view.stats?.unloadedChunks && scoutingDescent(view.cells, rim, toward, rejected);
  const view = await survey();
  const plan = descent(view);
  if (!plan) {
    if (view?.stats?.unloadedChunks || !view?.cells?.some(cell => cell.b === 'minecraft:powder_snow')) return false;
    const snow = await action('get_blocks', { center: rim, size: [27, 21, 27], format: 'json' });
    if (!snow?.cells) return false;
    const steps = powderSnowExit(snow.cells, rim, { toward, survey: snow });
    return followPowderSnowExit(action, rim, steps, true);
  }
  const { stand, step, landing, clear } = plan;
  if (!await reachQuarryLanding(action, stand, 0)) return false;
  const current = await action('observe');
  if (!safeCompanionWait(current) || String(feet(current)) !== String(stand)
      || JSON.stringify(descent(await survey())) !== JSON.stringify(plan)) return false;
  const dogs = (await action('get_entities', { type: DOG, radius: 8 }))?.entities;
  if (!dogs || dogs.length) return false;
  rejected.add(String(step));
  for (const pos of clear) {
    if (!(await breakVisible(action, pos))?.broken) return false;
  }
  return await reachQuarryLanding(action, step, stand[1] - step[1])
    && await reachQuarryLanding(action, landing, step[1] - landing[1]);
}

// eKkBje, y3wJav: the centre ray passes over thin snow and young crops. Aim one pixel above the soil.
function lowBlockAim(stance, [x, y, z]) {
  const dx = x + 0.5 - stance.x;
  const dz = z + 0.5 - stance.z;
  const dy = y + 0.0625 - (stance.y + 1.62);
  return { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
    pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI };
}

async function breakSnowLayer(action, pos) {
  const player = await action('observe');
  if (!player?.position || !player.onGround) return null;
  return breakVisible(action, pos, lowBlockAim(player.position, pos), { expectedBlock: 'minecraft:snow' });
}

async function walkScoutingRoute(action, expected, route, searched) {
  let arrival;
  while (route.length) {
    // K37w5S: cross a straight, level stretch in one walk, within the 17-block survey.
    const length = Math.min(8, straightWalkLength(expected, route));
    const tile = route[length - 1];
    const current = arrival ?? await action('observe');
    const drop = expected[1] - tile[1];
    if (!safeCompanionWait(current) || String(feet(current)) !== String(expected)
        || !await stepOut(action, current, [], undefined, undefined, new Set(), undefined, undefined, 45,
          { exactTargets: [tile], longDryRoute: true, maxDrop: drop > 1 ? 3 : 1, checkDropExit: drop > 1 })) break;
    arrival = length > 1 ? await action('observe') : undefined;
    if (length > 1 && (!arrival?.position || String(feet(arrival)) !== String(tile))) break;
    // 51qdH2: remember the footing we walked off so scouting won't immediately retrace the climb.
    searched?.push(expected, ...route.slice(0, length - 1));
    expected = tile;
    route = route.slice(length);
  }
  return expected;
}

// zooTWR: after a skeleton shot the scout, it walled itself in with cobblestone and then stalled five rounds in the
// one-block pocket (9 HP, so the foothold cutter refused) and aborted the run. A player breaks out of their own wall.
// Pick the side whose feet-level block is solid, preferring our cobblestone and the side facing away from threats.
export function pocketExitSide(cells, here, threats = []) {
  const at = (x, y, z) => cells.find(cell => cell.x === x && cell.y === y && cell.z === z)?.b;
  const solid = block => block && !/air$|water$|lava$/.test(block);
  const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (!sides.every(([dx, dz]) => solid(at(here[0] + dx, here[1], here[2] + dz)))) return undefined;
  const score = ([dx, dz]) => {
    const block = at(here[0] + dx, here[1], here[2] + dz);
    const away = Math.min(...threats.map(({ pos }) => Math.hypot(here[0] + dx - pos[0], here[2] + dz - pos[2])), 99);
    return (block === 'minecraft:cobblestone' ? 100 : 0) + away - (/bedrock|obsidian/.test(block) ? 1e3 : 0);
  };
  const [dx, dz] = sides.reduce((best, side) => score(side) > score(best) ? side : best);
  return [[here[0] + dx, here[1], here[2] + dz], [here[0] + dx, here[1] + 1, here[2] + dz]]
    .filter(([x, y, z]) => solid(at(x, y, z)));
}

async function breakOutOfPocket(action, player) {
  if (!player.onGround) return false;
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [3, 3, 3], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blocks = pocketExitSide(volume.cells, here, player.threats?.filter(threat => threat.pos));
  if (!blocks?.length) return false;
  for (const block of blocks.reverse()) {
    if (!(await breakVisible(action, block, undefined, { allowHandRock: true }))?.broken) return false;
  }
  return true;
}

// ri2pHM: the stair back up toward the sky refused to cut one granite step by hand, gave up 11 blocks under
// the grass and walked down into a dark cave. A scout with no pick digs its way up with its fists.
export function cutTimberStair(action, player, climb, options) {
  // A walked-out route needs no detour search. A climb toward a tree looks for a dry way around before tunneling.
  if (climb.returning) return cutScoutingFoothold(action, player, { ...climb, allowHandRock: true });
  const [tx, ty, tz] = climb.anchor;
  const { x, y, z } = player.position;
  return cutScoutingFoothold(action, player, {
    ...climb, ...options, handCutBareRock: true, maxAnchorDistance: Math.hypot(tx - x, ty - y, tz - z),
  });
}

export async function cutScoutingFoothold(action, player, detour) {
  if (!player.onGround || player.inWater || player.health < 12 || player.threats?.some(threat => threat.distance <= 8)) return false;
  const here = feet(player);
  const volume = await action('get_blocks', { center: here, size: [5, 9, 5], format: 'json' });
  // S1VApo, XRsA72: only count soft ground underfoot or within the next step.
  if (detour.handCutBareRock && volume?.cells && !volume.cells.some(cell => DIGGABLE.test(cell.b)
      && Math.abs(cell.x - here[0]) + Math.abs(cell.z - here[2]) <= 1
      && cell.y >= here[1] - 1 && cell.y <= here[1] + 2)) {
    // CtQ042: before tunneling by hand, follow a dry route around the wall even if it starts away from the tree.
    const survey = await action('get_blocks', { center: here, size: [35, 21, 35], format: 'json' });
    if (!survey?.cells || survey.stats?.unloadedChunks) return false;
    const [tx, ty, tz] = detour.anchor;
    const range = ([x, , z]) => Math.hypot(tx - x, tz - z);
    let route;
    dryWaypoint(survey.cells, here, detour.visited ?? [], detour.anchor, 'surface', detour.rejectedSteps,
      undefined, undefined, { survey, avoidOverheadCover: true, searchSteps: 48, maxDrop: 3, checkDropExit: true,
        acceptEndpoint: tile => range(tile) <= range(here) - 4, plannedRoute: path => { route = path; } });
    if (route) return await walkScoutingRoute(action, here, route, detour.visited) !== here;
    // lEHITW: boxed in below the trees, a stair out is progress even if it faces away from them.
    if (here[1] < ty) detour = { ...detour, allowHandRock: true, maxAnchorDistance: undefined };
  }
  const step = volume && !volume.stats?.unloadedChunks
    && uphillScoutingStep(volume.cells, here, detour.anchor, detour.rejectedClimbs, detour);
  if (!step || detour.landing && String(step.landing) !== String(detour.landing)) return false;
  const [x, y, z] = step.stair ?? step.landing;
  if (detour.maxAnchorDistance !== undefined && Math.hypot(
    x + 0.5 - detour.anchor[0], y - detour.anchor[1], z + 0.5 - detour.anchor[2],
  ) > detour.maxAnchorDistance) return false;
  detour.rejectedClimbs.add(String(step.landing));
  if (detour.protectedDog) {
    const [x, y, z] = detour.protectedDog.map(Math.floor);
    if (step.clear.some(([bx, by, bz]) => bx === x && bz === z && Math.abs(by - y) <= 1)) return false;
  }
  if (detour.landing) {
    // Either the lower face or the ceiling can hide another planned cut.
    let remaining = [...step.clear].reverse();
    while (remaining.length) {
      const hidden = [];
      for (const block of remaining) {
        const result = await breakVisible(action, block, undefined, detour);
        if (!result) hidden.push(block);
        else if (!result.broken) return false;
      }
      if (hidden.length === remaining.length) {
        // 09EZBf: the snow above a stair can fall away when its support is cut.
        const fresh = await action('get_blocks', { center: here, size: [5, 9, 5], format: 'json' });
        if (!fresh?.cells || fresh.stats?.unloadedChunks) return false;
        for (const pos of hidden) {
          const block = fresh.cells.find(({ x, y, z }) => x === pos[0] && y === pos[1] && z === pos[2]);
          if (block && (block.b !== 'minecraft:snow' || !(await breakSnowLayer(action, pos))?.broken)) return false;
        }
        break;
      }
      remaining = hidden;
    }
  } else {
    for (const block of step.clear) {
      if (!(await breakVisible(action, block, undefined, detour))?.broken) return false;
    }
  }
  if (!await climbQuarry(action, step.landing)) return false;
  if (step.stair) {
    const current = await action('observe');
    if (current?.inWorld && !current.dead && !current.onFire && String(feet(current)) === String(step.landing)) {
      await cutScoutingFoothold(action, current, {
        anchor: detour.anchor, landing: step.stair, rejectedClimbs: detour.rejectedClimbs,
        allowHandRock: detour.allowHandRock,
      });
    }
  }
  return true;
}

export async function pillarUp(action, player, top, dangerous) {
  for (let height = Math.floor(player.position.y); height < top; height++) {
    if (await dangerous(player)) break;
    const placed = await action('place_block', { pos: feet(player) });
    if (!placed?.placed) break;
    player = await action('observe');
    for (let settle = 0; !player.onGround && settle < 8; settle++) {
      await setTimeout(110);
      player = await action('observe');
    }
    if (!player.onGround || Math.floor(player.position.y) !== height + 1) break;
  }
  return player;
}

export async function climbWithEarth(action, player) {
  if (!safeCompanionWait(player)) return false;
  const stock = await action('get_inventory');
  // hmEwpz: once the workbench is packed, spare planks can finish the climb.
  // Bl5Jb0: a quarry pit left the bot 3 blocks down holding 48 cobblestone and 4 dirt, and it never climbed out.
  // Cobblestone is the player's obvious pillar block after quarrying.
  const solid = new Set(['minecraft:dirt', 'minecraft:cobblestone']);
  // 5DVIp9: a pillar spent one of the bed's three boards mid wool-search; the bed then failed 2 short of planks and the
  // run died 100 blocks from any tree. Boards are spare only beyond the bed's three, until a bed is carried.
  const bedReserve = stock.slots.some(stack => /_bed$/.test(stack.id)) ? 0 : 3;
  const sparePlanks = stock.slots.reduce((sum, stack) => sum + (stack.id.endsWith('_planks') ? stack.count : 0), 0) - bedReserve;
  const usable = id => id.endsWith('_planks') ? Math.max(0, Math.min(count(stock, id), sparePlanks)) : count(stock, id);
  if (count(stock, 'minecraft:crafting_table') && sparePlanks > 0) {
    for (const stack of stock.slots) if (stack.id.endsWith('_planks')) solid.add(stack.id);
  }
  const blocks = [...solid].reduce((sum, id) => sum + usable(id), 0);
  const loose = ['minecraft:red_sand', 'minecraft:sand', 'minecraft:gravel'];
  const falling = loose.reduce((sum, id) => sum + count(stock, id), 0);
  if (!blocks && !falling) return false;
  const [x, y, z] = feet(player);
  const survey = await action('get_blocks', { center: [x, y + 6, z], size: [15, 17, 15], format: 'json' });
  const plan = scoutingPillarExit(survey, [x, y, z], blocks, falling);
  if (!plan) return false;
  const { top, clear, landing } = plan;
  if (clear && !(await breakVisible(action, [x, clear.y, z], undefined, { expectedBlock: clear.b }))?.broken) return false;
  const unsafe = p => !safeCompanionWait(p) || Math.floor(p.position.x) !== x || Math.floor(p.position.z) !== z;
  let height = y;
  let raised = player;
  for (const id of [...solid, ...loose]) {
    const size = usable(id);
    if (!size) continue;
    if (!await hold(action, id, { allowConsumed: true })) return height > y;
    const here = await action('observe');
    if (unsafe(here) || Math.floor(here.position.y) !== height) return true;
    const next = Math.min(top, height + size);
    raised = await pillarUp(action, here, next, unsafe);
    if (unsafe(raised) || Math.floor(raised.position.y) !== next) return height > y || raised !== here;
    height = next;
    if (height === top) break;
  }
  const landed = await stepOut(action, raised, [], undefined, undefined, new Set(), undefined, undefined, 45,
    { exactTargets: [landing] });
  if (landed && plan.step) {
    const current = await action('observe');
    if (safeCompanionWait(current) && String(feet(current)) === String(landing)) {
      await cutScoutingFoothold(action, current, { anchor: plan.step, landing: plan.step,
        expectedBlock: plan.cut.b, rejectedClimbs: new Set() });
    }
  }
  return true;
}

async function digForPillar(action, player, survey, { exposedOnly = false, allowAdjacent = false } = {}) {
  if (!safeCompanionWait(player)) return false;
  const start = feet(player);
  if (!survey.origin || !survey.size || !survey.cells.some(({ x, y, z, b }) =>
    x === start[0] && y === start[1] - 1 && z === start[2] && (SCOUTING_ROCK.test(b) || DIGGABLE.test(b)))) return false;
  const stock = await action('get_inventory');
  if (stock.slots.some(isReserveTool)) return false;
  const dirt = count(stock, 'minecraft:dirt');
  const ready = !exposedOnly && dirt && scoutingPillarExit(survey, start, dirt);
  const plan = !exposedOnly && !ready && pillarDirtSteps(survey, start, dirt);
  let exposed = !ready && !plan && exposedPillarDirt(survey, start, dirt);
  let anchor = start;
  if (!exposed && allowAdjacent) {
    const [x, y, z] = start;
    // NBUog1: the dry foothold beside us can make the one-block ascent possible.
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const step = [x + dx, y, z + dz];
      if (!survey.cells.some(c => c.x === step[0] && c.y === y - 1 && c.z === step[2] && hasDrySupport(c.b))) continue;
      exposed = exposedPillarDirt(survey, step, dirt);
      if (exposed) {
        anchor = step;
        break;
      }
    }
  }
  if (!ready && !plan && !exposed) return false;
  const dogs = await action('get_entities', { type: DOG, radius: 8 });
  if (dogs?.entities?.length !== 0) return false;
  if (ready) return climbWithEarth(action, player);
  if (exposed) {
    const { route, stand, block, kind, pickup } = exposed;
    const staging = route.at(-1) ?? anchor;
    const approach = anchor === start ? route : [anchor, ...route];
    const reached = await walkScoutingRoute(action, start, approach);
    if (reached !== staging) return reached !== start;
    const owner = await action('observe');
    if (!safeCompanionWait(owner) || String(feet(owner)) !== String(stand)
        || !(await breakVisible(action, block, undefined, { expectedBlock: kind }))?.broken) return staging !== start;
    if (await walkScoutingRoute(action, staging, [pickup]) !== pickup) return true;
    await setTimeout(500);
    if (await walkScoutingRoute(action, pickup, [...route.toReversed(), anchor]) === anchor) {
      await climbWithEarth(action, await action('observe'));
    }
    return true;
  }
  const { step, bottom, cuts } = plan;
  const walk = async pos => (await action('go_to', { pos, stopDistance: 0.3, maxTicks: 40 }))?.arrived
    && settleOnDryStep(action, pos, setTimeout, true, 14);
  let standing = start;
  for (const [index, { pos, block }] of cuts.entries()) {
    const owner = await action('observe');
    if (!safeCompanionWait(owner) || String(feet(owner)) !== String(standing)
        || (!index && touchesFeet(owner.position, pos[0], pos[2]))
        || !(await breakVisible(action, pos, undefined, { expectedBlock: block, allowHandRock: true }))?.broken) return index > 0;
    if (String(pos) === String(step) || String(pos) === String(bottom)) {
      if (!await walk(pos)) return true;
      standing = pos;
    }
  }
  // X8vpGq: leaving the stair before the last drop can be picked up cost a second trench.
  if (cuts.length > 3) await setTimeout(600);
  if (await walk(step) && await walk(start)) await climbWithEarth(action, await action('observe'));
  return true;
}

async function escapeScoutingLedge(action, player, rejectedClimbs, {
  bed, table, protectedGround, survey: observed, allowHandRock = false, searched, followExit = false,
} = {}) {
  if (!safeCompanionWait(player)) return false;
  const start = feet(player);
  const survey = observed ?? await action('get_blocks', { center: start, size: [27, 21, 27], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return false;
  let exit = !bed && adjacentCanopyExit(survey.cells, start, rejectedClimbs);
  // NGdEx7: if a neighboring trunk continues below the scan, check its base and sides before stepping over.
  const bottom = survey.origin?.[1];
  if (!bed && !exit && Number.isInteger(bottom) && survey.cells.some(c => c.y === bottom
      && Math.abs(c.x - start[0]) + Math.abs(c.z - start[2]) === 1 && /_log$/.test(c.b))) {
    const below = await action('get_blocks', { center: [start[0], bottom - 11, start[2]], size: [5, 21, 5], format: 'json' });
    if (below?.cells && !below.stats?.unloadedChunks) {
      exit = adjacentCanopyExit([...survey.cells, ...below.cells], start, rejectedClimbs);
    }
  }
  if (exit) {
    rejectedClimbs.add(String(exit.landing));
    for (const pos of exit.clear) {
      const current = await action('observe');
      if (!safeCompanionWait(current) || String(feet(current)) !== String(start)) return false;
      if (!(await action('break_block', { pos, maxTicks: 100 }))?.broken) return false;
    }
    const current = await action('observe');
    return safeCompanionWait(current) && String(feet(current)) === String(start)
      && stepOut(action, current, [], undefined, undefined, new Set(), undefined, undefined, 45,
        { exactTargets: [exit.landing], maxDrop: 3, checkDropExit: true });
  }
  const campGround = new Set(protectedGround);
  if (bed && table) {
    const furniture = [table, bed, ...survey.cells.filter(({ x, y, z, b }) => y === bed[1]
      && Math.abs(x - bed[0]) + Math.abs(z - bed[2]) === 1 && /_bed$/.test(b)).map(({ x, y, z }) => [x, y, z])];
    for (const [x, y, z] of furniture) campGround.add(String([x, y - 1, z]));
  }
  const nearbyDog = async () => (await action('get_entities', { type: DOG, radius: 8 }))?.entities;
  const dogs = bed ? await nearbyDog() : [];
  if (!dogs) return false;
  const dog = dogs.find(entity => entity.health > 0);
  const options = { survey, onlyIfTrapped: true, protectedGround: campGround, allowHandRock, searched };
  let walkRoute;
  let canopyRoute;
  const stairs = scoutingStairExit(survey.cells, start, rejectedClimbs, dog?.pos,
    { ...options, onWalkExit: followExit ? route => { walkRoute = route; } : undefined })
    ?? (!bed && scoutingStairExit(survey.cells, start, rejectedClimbs, dog?.pos,
      { ...options, canopyHealth: player.health, onCanopyExit: route => { canopyRoute = route; } }));
  if (!stairs && allowHandRock && !bed && !campGround.size) return digForPillar(action, player, survey);
  if (!stairs) return false;

  let expected = start;
  for (const { landing, clear, approach } of stairs) {
    if (approach) {
      expected = await walkScoutingRoute(action, expected, approach, searched);
      if (expected !== approach.at(-1)) break;
    }
    const current = await action('observe');
    if (!safeCompanionWait(current) || String(feet(current)) !== String(expected)) break;
    if (allowHandRock && clear.some(([x, y, z]) => survey.cells.some(c =>
      c.x === x && c.y === y && c.z === z && (SCOUTING_ROCK.test(c.b) || TERRACOTTA_OR_SANDSTONE.test(c.b))))
        && await climbWithEarth(action, current)) return true;
    const currentDogs = bed ? await nearbyDog() : [];
    if (!currentDogs || !await cutScoutingFoothold(action, current, {
      anchor: landing, landing, allowCeiling: true, levelApproach: true, allowHandRock, rejectedClimbs, protectedGround: campGround,
      canopyStep: Boolean(canopyRoute),
      protectedDog: currentDogs.find(entity => entity.health > 0)?.pos,
    })) break;
    expected = landing;
  }
  if (walkRoute || (canopyRoute && expected === stairs.at(-1).landing)) {
    expected = await walkScoutingRoute(action, expected, walkRoute ?? canopyRoute, searched);
    if (canopyRoute && expected === canopyRoute.at(-1)) {
      const current = await action('observe');
      if (safeCompanionWait(current) && String(feet(current)) === String(expected)) {
        await descendExpeditionCanopy(action, current);
      }
    }
  }
  return expected !== start;
}

async function standingOverWater(action, [x, y, z]) {
  const floor = await action('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
  return floor?.cells?.some(block => block.x === x && block.y === y - 1 && block.z === z
    && isWaterColumnBlock(block.b));
}

// Returns undefined when there is nowhere to wade.
async function wadeOut(action, player, cells, footing, visited) {
  if (!safeCompanionWait(player)) return;
  const route = wadeExit(cells, footing(player), visited);
  if (!route) return;
  for (const [x, y, z] of route) {
    for (let stroke = 0; ; stroke++) {
      if (!player?.inWorld || player.dead || player.onFire || player.health < 12 || player.air < 200) return false;
      const dx = x + 0.5 - player.position.x;
      const dz = z + 0.5 - player.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= 0.4) break;
      if (stroke === 6) return false;
      await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true,
        jump: player.inWater || y > footing(player)[1], ticks: Math.max(2, Math.min(6, Math.ceil(distance * 5))) });
      player = await action('observe');
    }
  }
  return settleOnDryStep(action, route.at(-1), setTimeout, true, 12, footing);
}

async function surveyOpenWater(action, [x, y, z]) {
  const cells = new Map();
  for (const dx of [-27, 27]) {
    for (const dz of [-27, 27]) {
      const view = await action('get_blocks', { center: [x + dx, y, z + dz], size: [63, 13, 63], format: 'json' });
      if (!view?.cells || view.stats?.unloadedChunks) continue;
      for (const cell of view.cells) cells.set(`${cell.x},${cell.y},${cell.z}`, cell);
    }
  }
  return [...cells.values()];
}

export async function swimToDryGround(playerAction, player, leaveShelf = false, toward, { openWaterYaw, acceptBank, tryOtherShore, maxOpenWater = Infinity } = {}) {
  const swimOrigin = player?.position;
  const shelf = leaveShelf ? String(feet(player)) : undefined;
  const pulseLimit = Number.isFinite(openWaterYaw) ? 2_400 : 48;
  const stalledStrokes = new Map();
  let clearedStep = false;
  const edge = (x, z, nextX, nextZ) => String([x, z, nextX, nextZ]);
  const skipEdge = (...positions) => (stalledStrokes.get(edge(...positions)) ?? 0) >= 2;
  let bank;
  let widerCells;
  let chartOrigin;
  let distanceInOpenWater = 0;
  let pulses = 0;
  let settlePolls = 0;
  let advancedLastStroke = false;
  while (true) {
    if (!player?.inWorld || player.dead || player.health <= 0) return false;
    // r9B6pR: let an advancing swim finish its next stroke and verify footing before handing off.
    const action = player.inWater && bank && advancedLastStroke
      ? (...args) => withControllerWheel('swimming toward the surveyed bank', () => playerAction(...args))
      : playerAction;
    advancedLastStroke = false;
    const center = feet(player);
    const standing = player.onGround && !player.inWater;
    // A boat can support the player without giving them a route back over land.
    const overWater = standing && await standingOverWater(action, center);
    const fromShore = standing && !overWater && String(center) === shelf;
    if (standing && !fromShore && !overWater) return !acceptBank || acceptBank(center);
    if (fromShore || overWater || player.inWater) {
      if (pulses === pulseLimit) return false;
      pulses++;
      settlePolls = 0;
      // cE4LoN: compare both banks before committing to a crossing toward a known target.
      const width = fromShore && toward && acceptBank && !bank ? 63 : 35;
      const volume = await action('get_blocks', { center, size: [width, 13, width], format: 'json' });
      const cells = volume && !volume.stats?.unloadedChunks ? volume.cells : undefined;
      const hazards = player.inWater && player.air >= 270 && player.threats?.length
        ? await scoutHazards(action, { ...player, threats: player.threats.filter(t => t.lineOfSight) }) : [];
      // 8W2NDa: a player's feet can still touch water when their weight is on the bank.
      const wetFooting = player.inWater && player.onGround && cells
        ? cells.find(({ x, y, z, b }) => x === center[0] && z === center[2] && hasDrySupport(b)
          && y + (FRACTIONAL_ROUTE_SUPPORT.get(b) ?? 1) === player.position.y)?.y : undefined;
      // LUHbJ0: start the swim at the surface of the bank, even when our feet sink into mud.
      const plan = (cells, options) => waterExitWaypoint(cells,
        fromShore ? routeFeet(player, { cells }, center) : center, center[1] + 6,
        { ...options, skipEdge, hazards, wetFooting, seekAir: player.inWater && player.air < 270 });
      let route = cells && plan(cells,
        { fromShore, requireContinuation: leaveShelf, toward, bank, acceptBank });
      if (width === 63 && route?.bank) widerCells = cells;
      // eKD94r: the planner verified the ground under a snowy landing.
      const bankStep = block => hasDrySupport(block) || block === 'minecraft:snow';
      // EDkJOq: the swim can end with the player balancing on an isolated lip. Finish that last step.
      if (overWater && !leaveShelf && !acceptBank && !route?.waypoint && cells) {
        const lip = plan(cells);
        const [x, z] = lip?.waypoint ?? [];
        if (Math.hypot(x + 0.5 - player.position.x, z + 0.5 - player.position.z) < 1
            && cells.some(b => b.x === x && b.z === z && b.y === lip.surface && bankStep(b.b))) route = lip;
      }
      if ((fromShore || overWater) && !route?.waypoint) {
        if (!acceptBank) return false;
        widerCells ??= await surveyOpenWater(action, center);
        route = plan(widerCells, { fromShore, toward, bank, acceptBank });
        if (!route?.waypoint) return fromShore && tryOtherShore ? tryOtherShore(player, widerCells) : false;
      }
      if (player.inWater && bank && !route?.waypoint && cells && !acceptBank) {
        route = plan(cells);
      }
      if (player.inWater && (!leaveShelf || acceptBank) && player.air >= 270 && route && !route.waypoint
          && player.position.y >= route.surface - 0.6) {
        // Crossing on purpose (openWaterYaw), the bank we just left is not a way on (tw0fsT: six times the player waded
        // into a lake toward a stronghold fix 40 blocks off, saw no far bank, and swam back to the near shore).
        const crossing = Number.isFinite(openWaterYaw);
        if (cells && toward && !bank && !crossing && !acceptBank) route = plan(cells);
        if (!route?.waypoint) {
          // From open water the bank can be out of the ordinary walking view.
          // Chart one wider area while the player has air, then reuse it as we swim.
          if (!widerCells || (Number.isFinite(openWaterYaw)
              && Math.hypot(center[0] - chartOrigin[0], center[2] - chartOrigin[2]) >= 32)) {
            widerCells = await surveyOpenWater(action, center);
            chartOrigin = center;
          }
          const chart = plan(widerCells, { toward, bank, acceptBank });
          if (acceptBank && !crossing && !chart?.waypoint) return false;
          route = chart?.waypoint || crossing ? chart ?? route : plan(widerCells) ?? route;
        }
      }
      if (player.inWater && cells && route && !route.waypoint && !leaveShelf && !acceptBank
          && !Number.isFinite(openWaterYaw) && player.air >= 270 && player.position.y >= route.surface - 0.6
          && !player.threats?.some(t => t.distance <= 12)) {
        const branch = !toward && waterlineBranch(cells, center, route.surface, skipEdge);
        const clear = !clearedStep && !branch?.waypoint
          && (branch?.clear ?? waterlineStep(cells, center, route.surface, skipEdge));
        if (clear) {
          const { x, y, z, b } = clear;
          // IoX86o: bobbing can drop the crosshair onto the support. Surface and aim again.
          const cut = await breakVisible(action, [x, y, z], undefined, { expectedBlock: b });
          if (cut?.broken) {
            clearedStep = true;
            player = await action('observe');
            continue;
          }
        }
        if (branch?.waypoint) route = branch;
      }
      // MAYIwf: out of cuts, jump up onto a rim one block above the waterline rather than bobbing in place.
      if (route && !route.waypoint && route.rim) route = { ...route, waypoint: route.rim };
      if (route?.bank) bank = route.bank;
      const waypoint = route?.waypoint && (route.seekAir || player.air >= 270 && player.position.y >= route.surface - 0.6)
        ? route.waypoint : null;
      if (waypoint) {
        const dx = waypoint[0] + 0.5 - player.position.x;
        const dz = waypoint[1] + 0.5 - player.position.z;
        const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
        const distanceToWaypoint = Math.hypot(dx, dz);
        let ticks = SWIM_STROKE_TICKS;
        let jump = player.inWater;
        if (distanceToWaypoint * SWIM_TICKS_PER_BLOCK < SWIM_STROKE_TICKS) {
          const target = cells?.find(({ x, y, z }) => x === waypoint[0] && y === route.surface && z === waypoint[1]);
          // 7ZYvLv: when already standing at the bank's edge, walk just to the nearby dry block.
          if ((overWater || wetFooting === route.surface) && bankStep(target?.b)) {
            ticks = Math.ceil(distanceToWaypoint * WALK_TICKS_PER_BLOCK);
            jump = false;
          }
          // pHWCkK: shorten strokes in water so the next stroke can turn from the right column.
          if (player.inWater && isWaterColumnBlock(target?.b)) ticks = Math.ceil(distanceToWaypoint * SWIM_TICKS_PER_BLOCK);
        }
        // The automatic vertical kick interrupts a sideways stroke under a ledge.
        const restore = route.seekAir && (await action('set_reflexes', {}))?.escapeFluids;
        if (restore) await action('set_reflexes', { escapeFluids: false });
        try {
          await action('move', { yaw, forward: true, jump, ticks });
        } finally {
          if (restore) await action('set_reflexes', { escapeFluids: true });
        }
        const advanced = await action('observe');
        if (!advanced?.position) return false;
        // bKLgX1: bobbing at the same bank lip is not a successful stroke.
        const [x, , z] = center;
        const nextX = x + Math.sign(waypoint[0] - x);
        const nextZ = z + Math.sign(waypoint[1] - z);
        const attemptedEdge = edge(x, z, nextX, nextZ);
        const distance = Math.hypot(advanced.position.x - player.position.x, advanced.position.z - player.position.z);
        advancedLastStroke = distance >= 0.12;
        if (!advancedLastStroke) {
          stalledStrokes.set(attemptedEdge, (stalledStrokes.get(attemptedEdge) ?? 0) + 1);
        } else {
          stalledStrokes.delete(attemptedEdge);
        }
        player = advanced;
        continue;
      } else if (Number.isFinite(openWaterYaw) && route && player.inWater && player.air >= 270
          && player.position.y >= route.surface - 0.6 && player.health >= 8) {
        // Don't fall back to a blind crossing when every escape stroke was blocked.
        if (hazards.some(([x, , z]) => Math.hypot(center[0] + 0.5 - x, center[2] + 0.5 - z) <= SWIM_WARNING_DISTANCE)) return false;
        // Hold a bearing through breathing water until a surveyed bank becomes reachable.
        // zrN6zZ: a scout swam 650 blocks of empty ocean. A player turns back once no shore has shown up within a
        // reasonable crossing; the caller then swims to the nearest known bank.
        if (swimOrigin && Math.hypot(player.position.x - swimOrigin.x, player.position.z - swimOrigin.z) > maxOpenWater) return false;
        await action('move', { yaw: openWaterYaw, forward: true, jump: true, ticks: SWIM_STROKE_TICKS });
        const advanced = await action('observe');
        if (!advanced?.position) return false;
        distanceInOpenWater += Math.hypot(advanced.position.x - player.position.x, advanced.position.z - player.position.z);
        if (pulses % 24 === 0) {
          if (distanceInOpenWater < 3) return false;
          distanceInOpenWater = 0;
        }
        player = advanced;
        continue;
      } else {
        // ISq4ox: buried in powder snow with no swim route, the scout jumped in place for 40s while freezing
        // (20 -> 0 HP). A player digs out of the snow filling their own column instead of bobbing.
        if (cells?.some(({ b }) => b === 'minecraft:powder_snow') && await clearPowderSnow(action, player)) {
          player = await action('observe');
          continue;
        }
        await action('move', { jump: true, ticks: 18 });
      }
    } else {
      // d1TnIe: a surface bob can take several observations. Give it time to
      // settle without spending a stroke, including on the final landing.
      if (++settlePolls > 8) return false;
      await setTimeout(150);
    }
    player = await action('observe');
  }
}

// dM8FSW, zNBQFY: a surveyed crossing uses ordinary forward strokes even when hunger prevents sprinting.
export function canStartSurveyedSwim(player) {
  return player?.inWorld && player.onGround && !player.inWater && !player.onFire && !player.dead
    && player.health >= 12 && player.food > 0 && player.air >= 270
    && !isBedtime(player) && !player.threats?.some(threat => threat.distance <= 12);
}

export async function leaveSearchedShore(action, player, acceptBank, toward, survey, { openSea = false } = {}) {
  // HXnLYp: look down the full hillside on land. A swimmer's view can miss the water entirely from a ridge.
  const shoreWidth = 35;
  const terrain = survey ?? await action('get_blocks', { center: feet(player), size: [shoreWidth, 39, shoreWidth], format: 'json' });
  if (!terrain?.cells || terrain.stats?.unloadedChunks) return false;
  const footing = pose => routeFeet(pose, terrain);
  const start = footing(player);
  const water = new Set(terrain.cells.filter(({ b }) => isWaterColumnBlock(b))
    .map(({ x, y, z }) => String([x, y, z])));
  const facesWater = ([x, y, z]) => [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
    .some(([nx, nz]) => water.has(String([nx, y - 1, nz])));
  // When the landing is already surveyed, only approach a shore connected to it.
  const departure = tile => facesWater(tile) && (!survey || waterExitWaypoint(terrain.cells, tile,
    tile[1] + 6, { fromShore: true, toward, acceptBank })?.waypoint);
  let approach = [];
  if (!departure(start)) {
    // MEvXM6: start a crossing from a shore in the direction of the known destination.
    // 1ljDWe: without a target, favor the nearest safe entry instead of exploring along the beach.
    const step = dryWaypoint(terrain.cells, start, [], toward ?? start, 'surface', undefined, undefined, undefined, {
      // p8hTO0: a safe descent can wind across the whole survey before it reaches the water.
      survey: terrain, searchSteps: shoreWidth, acceptEndpoint: departure, plannedRoute: route => { approach = route; },
      maxDrop: safeCompanionWait(player) ? 3 : 1, checkDropExit: true, longDryRoute: true,
    });
    if (!step) {
      if (survey) return false;
      // Tm1415: if no shore walk reaches water level, step down only when the water leads to a walkable bank.
      if (!player.onGround || player.inWater || player.air < 270 || player.health < 12) return false;
      const entries = shoreDropEntries(terrain.cells, start);
      if (!entries.length) return false;
      // Q4gwJf: check the same wider chart as an open-water swimmer before committing to the drop.
      const connected = cells => entries.find(tile => waterExitWaypoint(cells, tile, start[1] + 6,
        { acceptBank, toward, requireContinuation: true })?.waypoint);
      const entry = connected(terrain.cells) ?? connected(await surveyOpenWater(action, start));
      if (!entry) return false;
      const dx = entry[0] + 0.5 - player.position.x;
      const dz = entry[2] + 0.5 - player.position.z;
      await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true, ticks: 8 });
      return swimToDryGround(action, await action('observe'), false, toward, { acceptBank });
    }
  }
  if (approach.some((tile, i) => (approach[i - 1] ?? start)[1] - tile[1] > 1)) {
    if (await walkScoutingRoute(action, start, approach) !== approach.at(-1)) return false;
  } else {
    for (const step of approach) {
      const moved = await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 40 });
      if (terrainBlocked(moved) || !await settleOnDryStep(action, step, setTimeout, !moved?.arrived, 12, footing)) return false;
    }
  }
  const edge = approach.length ? await action('observe') : player;
  if (!edge?.onGround || edge.inWater || edge.air < 270 || edge.health < 12) return false;
  // uaX77u: after circling a treeless coast, hold a clear surface bearing past the bank we just searched.
  if (openSea && safeCompanionWait(edge) && edge.food > 6 && edge.timeOfDay < CAMP_DEPARTURE_CUTOFF) {
    const [x, y, z] = feet(edge);
    const radius = 31;
    const sea = await action('get_blocks', { center: [x, y, z], size: [63, 5, 63], format: 'json' });
    if (sea?.cells && !sea.stats?.unloadedChunks) {
      const blocks = new Map(sea.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const at = (step, height) => blocks.get(String([x + step * dx, height, z + step * dz]));
        if (!Array.from({ length: radius }, (_, i) => i + 1).every(step =>
          isWaterColumnBlock(at(step, y - 1)) && gap(at(step, y)) && gap(at(step, y + 1)))) continue;
        const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
        await action('move', { yaw, forward: true, ticks: SWIM_STROKE_TICKS });
        return swimToDryGround(action, await action('observe'), false, undefined, {
          openWaterYaw: yaw, maxOpenWater: 128,
          // Znjyqd, c0LR71: a bank ahead can still be on the shore the scout already searched.
          acceptBank: bank => (bank[0] - x) * dx + (bank[2] - z) * dz > radius
            && (!acceptBank || acceptBank(bank)),
        });
      }
    }
  }
  // A9tnqS: the nearest water can be a dead end. Use the wider chart once to find a connected shore.
  const tryOtherShore = survey ? undefined : async (here, cells) => {
    // jOf2Rx: the wider chart can reveal a dry walk to fresh pasture across the ice.
    if (!toward && acceptBank) {
      const pasture = cells.filter(c => c.b === 'minecraft:grass_block')
        .map(c => [c.x, c.y + 1, c.z]).filter(tile => acceptBank(tile));
      if (pasture.length) {
        // The player may have slid a block while surveying.
        here = await action('observe');
        if (!safeCompanionWait(here)) return false;
        const origin = feet(here);
        let route;
        dryWaypoint(cells, origin, [], undefined, 'surface', undefined, undefined, pasture,
          { longDryRoute: true, plannedRoute: steps => { route = steps; } });
        if (route) {
          const reached = await walkScoutingRoute(action, origin, route);
          return reached !== origin && acceptBank(reached);
        }
      }
    }
    return leaveSearchedShore(action, here, acceptBank, toward, { cells });
  };
  if (await swimToDryGround(action, edge, true, toward, { acceptBank, tryOtherShore })) return true;
  // bnT4FC: a scout that chopped the only tree on a one-log islet had water on every side and no bank on the
  // chart, and gave up in 3 seconds with a sheep 55 blocks away. A player marooned like that swims toward the
  // land they can see rather than waiting for a bank to show up on the chart.
  const [x, y, z] = start;
  const here = await action('observe');
  if (!toward || survey || !here?.position || !safeCompanionWait(here) || here.food <= 6 || here.air < 270
      || Math.hypot(here.position.x - player.position.x, here.position.z - player.position.z) > 3
      || ![[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].every(([nx, nz]) => water.has(String([nx, y - 1, nz])))
      || Math.hypot(toward[0] - here.position.x, toward[2] - here.position.z) < 12) return false;
  const yaw = Math.atan2(-(toward[0] + 0.5 - here.position.x), toward[2] + 0.5 - here.position.z) * 180 / Math.PI;
  await action('move', { yaw, forward: true, ticks: SWIM_STROKE_TICKS });
  return swimToDryGround(action, await action('observe'), false, undefined, { openWaterYaw: yaw, maxOpenWater: 128, acceptBank });
}

async function enterBedShelter(action, player, site) {
  if (site.door) return enterShelter(action, site);
  if (!safeCompanionWait(player)) return false;
  for (const pos of site.snow) {
    if (!(await breakVisible(action, pos, undefined, { expectedBlock: 'minecraft:snow_block' }))?.broken) return false;
  }
  // W4i97X: follow a tunnel turn by turn; a straight line to the bedside clips its frame.
  for (const pos of site.route ?? [site.inside]) {
    await action('go_to', { pos, stopDistance: 0.3, maxTicks: 40 }, { nativeWalkOnly: Boolean(site.route) });
  }
  if (!await settleOnDryStep(action, site.inside)) return false;
  const hit = await aimAtBlock(action, { at: site.bed });
  return String(hit?.pos) === String(site.bed) && VANILLA_BED.test(hit.block);
}

export async function gatherWool(playerAction, descendFromCanopy, chooseRoute, craft, reportScouting, observedTrail = [],
    { tendShelter, tendSupplies, prepareStoneKit = false } = {}) {
  // 4ZA72r: keep the wheel while dry steps close on a live target. A stalled or abandoned approach can take fresh advice.
  let pursuit;
  let lastClimb;
  let lastStonePickup;
  let checkingFreshGround = false;
  let grassInView = false;
  const action = Object.assign((...args) => {
    const run = () => playerAction(...args);
    const result = pursuit?.advancing || checkingFreshGround
      ? withControllerWheel(checkingFreshGround ? 'checking fresh scouting ground' : 'closing on a live target for the wool search', run)
      : run();
    if (args[0] !== 'get_blocks' || !(args[1]?.size?.[0] >= 17)) return result;
    return Promise.resolve(result).then(view => {
      if (view?.countsByBlock?.['minecraft:grass_block'] >= PASTURE_GRASS_BLOCKS) grassInView = true;
      return view;
    });
  }, playerAction);
  let pasture;
  let leash = PASTURE_LEASH;
  const visited = [];
  const nearScoutedGround = ([x, , z], range) => visited.some(([tx, , tz]) => Math.hypot(x - tx, z - tz) < range);
  const rejectedSteps = new Set();
  const rejectedClimbs = new Set();
  const triedAnimals = new Map();
  const triedDrops = new Set();
  const triedDyeSources = new Set();
  const triedNearbyFood = new Set();
  const blockedShelters = new Set();
  const surveyedLedges = new Set();
  const scoutingTrail = [...observedTrail];
  const attemptedShoreDepartures = [];
  const deferredAnimals = new Map();
  let landing;
  let detour;
  let shelter;
  let dyeTarget;
  const checkedVillages = [];
  const seenBeds = new Map();
  let bedGoal;
  let sighting;
  let otherFlock;
  let shelterSteps = 0;
  let stalls = 0;
  const tridentRetreats = [];
  const bearRetreats = [];
  let threatWaits = 0; // SGeRfu: bounded waits for mobs outside the hole
  let previousThreats = [];
  let walksWithoutTarget = 0;
  let recoveredFromWater = false;
  let escapedThreat;
  // wvOG8e: keep the next scouting walk clear of any threat we fled, even if it leaves scan range.
  const rememberEscape = { onEscape: threat => { escapedThreat = threat; } };
  // qCMpff: a skeleton shot the scout, left the threat list when it lost sight, and 30 seconds later the walk
  // toward a sheep went straight back at it from 23 blocks to 11 (16 -> 12 HP, then 1). An archer that has had a
  // clear shot stays something to walk around for as long as the scan still shows it.
  const shooters = new Set();
  let nextDugoutSurvey = 0;
  let roundLimit = MAX_WOOL_SCOUT_ROUNDS;
  let shelterExtended = false;
  let mostWool = 0;
  let finishingFlock;
  const scanShelter = (player, round, center) => findShelteredBed(action, player, blockedShelters, {
    allowOpen: true, center,
    onSighted: ({ entrance }) => {
      // An observed bed stays the destination while dry walking gains ground toward its entrance.
      const key = String(entrance);
      if (!seenBeds.has(key)) {
        seenBeds.set(key, { bed: true, pos: entrance,
          best: Math.hypot(...feet(player).map((value, axis) => value - entrance[axis])),
          expires: round + WOOL_SCOUT_FINISH_FLOCK_ROUNDS });
      }
      if (!(bedGoal?.expires >= round)) bedGoal = seenBeds.get(key);
    },
  });
  const leaveCanopy = async player => {
    if (!await descendFromCanopy(player)) return false;
    detour = undefined;
    scoutingTrail.length = 0;
    return true;
  };
  const trackPursuit = (target, origin, landing) => {
    // y9ReYI: compare earlier footing and the landing against the same sighting when the target moves.
    const distance = ([x, y, z]) => Math.hypot(x - target.pos[0], y - target.pos[1], z - target.pos[2]);
    const start = [origin.x, origin.y, origin.z];
    const earlier = pursuit?.footing ?? start;
    const best = distance(earlier) < distance(start) ? earlier : start;
    const closest = distance(best);
    const remaining = landing ? distance(landing) : Infinity;
    pursuit = {
      id: target.id,
      footing: remaining < closest ? landing : best,
      blocksAway: Math.floor(remaining),
      advancing: remaining <= closest - 0.5,
    };
    return remaining < closest;
  };
  const crossScoutingShore = async (player, toward, acceptBank) => {
    const tile = feet(player);
    if (!canStartSurveyedSwim(player)
        || attemptedShoreDepartures.some(([x, , z]) => Math.hypot(tile[0] - x, tile[2] - z) < 8)) return false;
    attemptedShoreDepartures.push(tile);
    // xA0Fgn: favor a shore entry in the direction of the known scouting target.
    if (!await leaveSearchedShore(action, player, acceptBank, toward)) return false;
    await reportScouting?.('Crossed to a new dry shore. Continuing the wool search.');
    detour = undefined;
    scoutingTrail.length = 0;
    stalls = 0;
    recoveredFromWater = false;
    return true;
  };
  // The first flock can come into range after several minutes of safe scouting.
  for (let round = 0; round <= roundLimit; round++) {
    const lastRetreat = escapedThreat;
    escapedThreat = undefined;
    const inventory = await action('get_inventory');
    const color = woolColor(inventory);
    if (color) return color;
    // 8AqFxu: count the last pickup before going home.
    // QZr6EL: a brown block joined the black one 10 seconds before the cap, with another brown sheep 19 blocks
    // off. Any new wool is progress (dye can match it), so it buys time to finish, including the next approach.
    const wool = woolCount(inventory);
    if (wool > mostWool) {
      mostWool = wool;
      finishingFlock = undefined;
      // fRHlez: two white blocks and a black one (killed at 11:31:29) bought 32 rounds, about a minute of 1-2 s rounds,
      // and the search ended with one white sheep still to find. A player one sheep short keeps looking.
      // yQte6G: the only sheep within 96 blocks gave one white wool six minutes before the dawn window ran out, and the
      // 32-round finish ended the search with two blocks to go and open country untried. Any new wool is a real search
      // window (a player with a block in hand keeps walking for the next flock), same as one short.
      roundLimit = Math.max(roundLimit, round + WOOL_SCOUT_ROUNDS_AFTER_SHELTER);
    }
    if (round === roundLimit) break;
    const missing = 3 - count(inventory, WHITE_WOOL);
    if (craft && count(inventory, STRING) >= 4 * missing) {
      await craft(WHITE_WOOL, missing);
      if (count(await action('get_inventory'), WHITE_WOOL) >= 3) return 'white';
    }
    const dyed = craft && await matchWoolWithDye(action, craft, inventory);
    if (dyed) return dyed;

    const player = await action('observe');
    checkingFreshGround = false;
    if (!player?.inWorld || !player.position) throw new Error('The world closed during the wool search');
    assert.ok(!player.dead && hasScoutingHealth(player), 'Sheep search ran out of safe health');
    for (const threat of player.threats ?? []) {
      if (threat.lineOfSight && ARCHER.test(threat.type)) shooters.add(threat.id);
    }
    if (!player.onGround || player.inWater || player.onFire) pursuit = undefined;
    if (await tendSupplies?.(player, inventory)) {
      pursuit = undefined;
      continue;
    }
    if (player.inWater) {
      // A safe retreat can put the scout back on the same exhausted shore.
      // On the next immersion nearby, look for an unsearched bank before going back again.
      const seekNewBank = recoveredFromWater && player.health >= 12 && player.food > 6
        && nearScoutedGround(feet(player), 16);
      let reachedNewBank = false;
      if (seekNewBank) {
        await reportScouting?.('Already searched this shore. Looking for a dry landing on new ground.');
        reachedNewBank = await swimToDryGround(action, player, false, undefined,
          { acceptBank: landing => !nearScoutedGround(landing, 8) });
      }
      if (!reachedNewBank) {
        await reportScouting?.('In water. Swim up for air and find a dry bank before scouting again.');
        const current = seekNewBank ? await action('observe') : player;
        assert.ok(await swimToDryGround(action, current), 'Could not swim to a verified dry bank while looking for sheep');
      }
      recoveredFromWater = !reachedNewBank;
      stalls = 0;
      detour = undefined;
      scoutingTrail.length = 0;
      continue;
    }
    if (await retreatFromNearbyMob(action, player, visited, rejectedSteps,
      undefined, undefined, undefined, rememberEscape)) {
      pursuit = undefined;
      continue;
    }
    const safeToEat = player.onGround && !player.threats?.some(threat => threat.distance <= 12);
    const emergencyFood = 'minecraft:rotten_flesh';
    // ewQ7hf: use the emergency ration when its four food points let a wounded scout regenerate.
    const canStartHealing = player.health <= 14 && player.food >= 14 && player.food < 18;
    // Qi7svg, b7o04S: save the last meal for Mushroom while the scout can still sprint.
    const reserveMeal = player.health >= (player.maxHealth ?? 20) && player.food > 6 && dogMealCount(inventory) === 1;
    const meal = reserveMeal ? undefined : [...PREPARED_FOOD, GOLDEN_CARROT, ...BACKUP_FOOD].find(item => count(inventory, item) > 0)
      ?? (count(inventory, MUTTON) > (player.food <= 8 ? 0 : 1) ? MUTTON : undefined)
      ?? ((player.food <= 8 || canStartHealing) && safeToEat && count(inventory, emergencyFood) > 0 ? emergencyFood : undefined);
    if ((player.food <= 16 || canStartHealing) && meal && safeToEat && await eatExpeditionMeal(action, player, meal)) {
      // xaUFFa: eating in place preserves approach progress until the next scan reassesses the target.
      await reportScouting?.('Ate a meal before scouting for wool.');
      continue;
    }
    if (detour) {
      const tile = feet(player);
      const [x, y, z] = tile;
      const footing = String(tile);
      if (player.onGround && !surveyedLedges.has(footing)) {
        surveyedLedges.add(footing);
        // K1JYcG: a walk back into the searched ravine does not count as an exit from the loop.
        if (await escapeScoutingLedge(action, player, detour.rejectedClimbs, { searched: visited, followExit: true })) {
          await reportScouting?.('Took a route off the ledge. Continuing the wool search.');
          detour = undefined;
          scoutingTrail.length = 0;
          stalls = 0;
          continue;
        }
      }
      const anchorDistance = detour.anchor ? Math.hypot(...tile.map((value, axis) => value - detour.anchor[axis])) : Infinity;
      // ESLAhj: a backtrack that circles the same footing should return to open scouting.
      // Keep its visits so the next route favors new ground.
      detour.walked.push(tile);
      if (scoutingDetour(detour.walked)
          && (!detour.anchor || scoutApproachStalled(detour.walked.slice(-8), detour.anchor, player.position))) {
        visited.push(...detour.walked);
        await reportScouting?.('The backtrack keeps returning to the same ground. Looking for a different approach.');
      } else if (anchorDistance > 2 && Math.hypot(x - detour.origin[0], z - detour.origin[2]) < 9
          && detour.steps++ < 28) {
        const goingUp = detour.anchor?.[1] > y + 1;
        if (detour.anchor) {
          if (anchorDistance < detour.best - 0.75) {
            detour.best = anchorDistance;
            detour.stalled = 0;
          } else if (++detour.stalled >= 3 && goingUp
              && await cutScoutingFoothold(action, player, detour)) {
            await reportScouting?.('Cut a dry foothold to climb back out of the ledge.');
            continue;
          }
        }
        // bR8PmR: after returning to the same footing, try a side route before reversing again.
        const avoidReversal = player.onGround ? recentScoutingReversal(detour.walked) : undefined;
        // KxIfr4: give nearby mobs the same room when backtracking as when scouting ahead.
        const moved = await stepOut(action, player, scoutingDetourVisits(detour, visited), detour.anchor,
          goingUp ? 'uphill' : detour.anchor ? 'elevation' : 'grass', rejectedSteps, undefined, undefined, 90,
          { leaveCanopy, avoidReversal, avoidNearbyMobs: true });
        if (moved || await leaveCanopy(player)) continue;
        if (goingUp && await cutScoutingFoothold(action, player, detour)) {
          await reportScouting?.('Cut a dry foothold to climb back out of the ledge.');
          continue;
        }
      }
      detour = undefined;
    }
    const nearVillage = (sighting?.village || sighting?.bed)
      && Math.hypot(...feet(player).map((value, i) => value - sighting.pos[i])) <= 16;
    if (craft && !shelter && (nearVillage || round % 8 === 0)) {
      if (nearVillage) {
        if (sighting.village) checkedVillages.push({ pos: sighting.pos });
        sighting = undefined;
      }
      shelter = await scanShelter(player, round);
      shelterSteps = 0;
    }
    // VKGxPg: even hungry, take a reachable sheltered bed before spending more food scouting for wool.
    if (shelter) {
      pursuit = undefined;
      await reportScouting?.('Found a sheltered bed. Looking for a dry way inside.');
      const here = feet(player);
      const [entranceX, entranceY, entranceZ] = shelter.entrance;
      // A village dirt path is one sixteenth of a block below the standing block coordinate.
      if (player.onGround && here[0] === entranceX && here[2] === entranceZ
          && Math.abs(player.position.y - entranceY) <= 0.125) {
        if (await enterBedShelter(action, player, shelter)) return shelter;
      } else if (shelterSteps++ < (shelter.approach ? 96 : 20)) {
        visited.push(here);
        const approach = shelter.approach && {
          volume: shelter.approach, exactTargets: [shelter.entrance], longDryRoute: true,
        };
        if (await stepOut(action, player, visited, shelter.entrance, approach && 'surface', rejectedSteps,
          undefined, undefined, 90, approach)) {
          // 423uXm: the search ran out 10 seconds after finding a bed, 16 blocks short of it. A found bed
          // is no longer being searched for, so its walk (capped by shelterSteps) costs no search rounds.
          roundLimit++;
          continue;
        }
      }
      blockedShelters.add(String(shelter.bed));
      shelter = undefined;
    }
    const horizontalDistance = ([x, , z]) => Math.hypot(x - player.position.x, z - player.position.z);
    const canPursue = (entity, maxHeightDifference) => {
      if (!canYieldDrops(entity)) return false;
      const heightGap = Math.abs(entity.pos[1] - player.position.y);
      // VFu9Yr: the hill can get steeper as we close in. Let the dry route
      // planner find a climb. Keep the drop limit for animals below a cliff.
      if (player.position.y - entity.pos[1] > Math.max(maxHeightDifference, horizontalDistance(entity.pos))) return false;
      // OCEhid, 82i1VU: a much closer approach earns a retry, even right after a missed chase.
      const closer = distance => distance - entity.distance >= Math.min(LIVESTOCK_REAPPROACH_GAIN, distance / 3);
      const tried = triedAnimals.get(entity.id);
      if (tried && tried.round >= round - 3 && !closer(tried.distance)) return false;
      const deferred = deferredAnimals.get(entity.id);
      return !deferred || closer(deferred.distance)
        // pp95NN: coming closer from beyond the old survey gives us a different approach around the obstacle.
        || (deferred.from && entity.distance < deferred.distance
          && Math.hypot(player.position.x - deferred.from.x, player.position.z - deferred.from.z) >= LIVESTOCK_REAPPROACH_GAIN)
        || (deferred.heightGap !== undefined && heightGap <= deferred.heightGap - 2)
        || Math.hypot(...entity.pos.map((value, axis) => value - deferred.pos[axis])) >= LIVESTOCK_REAPPROACH_MOVEMENT;
    };
    let nearby;
    let sheep;
    const reachableSheep = async () => {
      nearby ??= await action('get_entities', { type: 'sheep', radius: 96, max: 16 });
      // mQTUiU: between equally useful sheep, weigh the climb or drop just as we do when hunting for food.
      return nearby.entities.filter(entity => canPursue(entity, 8))
        .sort((a, b) => compareLivestockApproach(a, b, player.position.y));
    };
    if (player.dimension === 'minecraft:overworld' && player.onGround
        && player.timeOfDay >= WOOL_SCOUT_DIG_IN && player.timeOfDay < 23_460 && player.gameTime >= nextDugoutSurvey) {
      // Distant mobs behind terrain leave a chance to dig.
      const threats = Array.isArray(player.threats)
        ? player.threats.filter(isImmediateShelterThreat)
        : (await action('get_entities', { radius: 24, max: 96 }))?.entities?.filter(entity => entity.hostile);
      // m4UuLL, jSTByl: finish a bed from the nearby flock if there is still time
      // for each missing wool. Leave time to dig in if the sheep get away.
      const timeForWool = missing => player.timeOfDay + 200 * missing < EARLIEST_NATIVE_BEDTIME;
      if (threats?.length === 0 && safeCompanionWait(player) && player.food > 8 && timeForWool(1)
          && count(inventory, 'minecraft:crafting_table') && carriedWoodInPlanks(inventory) >= 3) {
        const flock = (await reachableSheep())
          .filter(e => e.color && !e.sheared && e.distance <= NEARBY_FLOCK_RANGE);
        sheep = pickWoolSheep(inventory, flock.filter(({ color }) => {
          const missing = 3 - count(inventory, `minecraft:${color}_wool`);
          return timeForWool(missing) && flock.filter(e => e.color === color).length >= missing;
        }));
      }
      if (!sheep) nextDugoutSurvey = player.gameTime + 200;
      // xQUs6X: if the ground underfoot cannot shelter us, check the nearby dry footing before scouting on.
      if (!sheep && threats && !threats.length
          && await shelterUnderRangedFire(action, player, {
            report: reportScouting, waitThroughNight: true, allowNearbySite: true, tendShelter,
          })) {
        // A safe emergence can earn one extension. Repeated nights cannot renew it.
        // m41o2g: a finish-the-flock bump had already moved roundLimit off 400, so the night's dugout earned no
        // extension and the search ended one round after daylight. Track the extension itself, not the limit's value.
        if (!shelterExtended) {
          shelterExtended = true;
          roundLimit = Math.max(roundLimit, round + 1 + WOOL_SCOUT_ROUNDS_AFTER_SHELTER);
        }
        await reportScouting?.('Reached daylight in the shelter. Resuming the wool search.');
        detour = undefined;
        pursuit = undefined;
        sighting = undefined;
        scoutingTrail.length = 0;
        stalls = 0;
        continue;
      }
    }
    sheep ??= pickWoolSheep(inventory, await reachableSheep());
    // D4hnVa: take the last wool here if dye in reach can finish the bed without chasing a distant color match.
    if (craft && sheep?.distance > NEARBY_FLOCK_RANGE && woolCount(inventory) === 2) {
      const local = nearby.entities.find(entity => entity.distance <= LIVESTOCK_HUNT_RANGE && !entity.sheared && canPursue(entity, 8));
      if (local && await canMatchLastWool(action, player, inventory, local.color, triedDyeSources)) sheep = local;
    }
    // ch3JL4: a blocked walk to visible sheep can still guide a crossing to fresh ground.
    const visibleSheep = sheep ?? pickWoolSheep(inventory, nearby.entities);
    if (sheep) sighting = sheep.distance > LIVESTOCK_HUNT_RANGE
      ? { pos: sheep.pos, best: sheep.distance, expires: round + SCOUT_SIGHTING_ROUNDS } : undefined;
    // jh5wzC: while hunting one sheep, three more showed 73 blocks off. They left
    // client range six seconds later. Remember one flock apart from this one.
    if (sheep) {
      const apart = entity => Math.hypot(...entity.pos.map((value, axis) => value - sheep.pos[axis])) >= NEARBY_FLOCK_RANGE;
      if (otherFlock && !apart({ pos: otherFlock })) otherFlock = undefined;
      otherFlock = nearby.entities.find(entity => apart(entity) && canPursue(entity, 8))?.pos ?? otherFlock;
    }
    // DT0ZSO: a skeleton and a zombie broke off the walk to the only sheep seen. The stalled
    // sighting was dropped and the scout walked the other way. Keep a sheep a mob kept us from.
    const mobNearby = player.threats?.some(isImmediateShelterThreat);
    if (mobNearby && sighting && !sighting.village && !sighting.bed && !sighting.grass && !sighting.remembered) {
      otherFlock ??= sighting.pos;
    }
    let target = sheep;
    // xpiLgk: cows stood 10 blocks off with no meat packed and no flock to walk to. The scout passed
    // them at 18 food and was down to 6, too hungry to sprint, by dusk. Stock a meal while it is in reach.
    const lookForFood = !meal && (player.food <= 15 || !sheep && !dogMealCount(inventory));
    const scoutRadius = 24;
    const entities = (await action('get_entities', { radius: scoutRadius, max: 64 }))?.entities ?? [];
    // KX2B5y: tridents landing beside us put their thrower in range even outside the short threat list.
    if (entities.some(entity => entity.type === 'minecraft:trident' && entity.distance <= EXTENDED_RETREAT_DISTANCE)) {
      const threats = entities.filter(entity => entity.type === 'minecraft:drowned' && entity.hostile);
      // zaMkLo: three minutes of "moving away" paced one block at 6 HP. After repeated retreats that
      // never leave the spot, stop retreating and let the normal scout pick a different way.
      if (threats.length && !tridentRetreatStalled(tridentRetreats, player.position)
          && await retreatFromNearbyMob(action, { ...player, threats }, visited, rejectedSteps,
            scoutRadius, undefined, undefined, rememberEscape)) {
        pursuit = undefined;
        await reportScouting?.('Moving away from the tridents before looking for sheep.');
        continue;
      }
    }
    // Ettzk3: ten minutes of "giving the bears space" paced one block on an ice shore at 20 HP. Like the
    // trident retreat, three retreats that never leave the spot hand the next move to the normal scout.
    if (entities.some(entity => entity.type === POLAR_BEAR && entity.distance <= POLAR_BEAR_CLEARANCE)
        && !tridentRetreatStalled(bearRetreats, player.position)
        && await giveBearsSpace(action, player, visited, rejectedSteps, rememberEscape, entities)) {
      pursuit = undefined;
      await reportScouting?.('Giving the polar bears space before resuming the wool search.');
      continue;
    }
    // OmbL2l: a wolf can leave the missing wool on the ground. Take it before hunting again.
    const needMeal = !dogMealCount(inventory) && player.timeOfDay < FIELD_CAMP_WORK_END;
    const loose = entities.filter(e => e.type === 'minecraft:item' && e.pos && !triedDrops.has(e.id)
      && (WOOL.test(e.item?.id) && e.distance <= 24
        || needMeal && e.distance <= 6 && DOG_FOOD.includes(e.item?.id)))
      .sort((a, b) => count(inventory, b.item.id) - count(inventory, a.item.id) || a.distance - b.distance)[0];
    if (loose && safeCompanionWait(player)) {
      triedDrops.add(loose.id);
      await collectItemOnFoot(action, loose, undefined, 65, { safeToCollect: safeCompanionWait, solo: true,
        radius: Math.max(8, Math.ceil(loose.distance)) });
      continue;
    }
    if (lookForFood) {
      // gjUrAO: weigh the climb or descent before leaving the wool route for food.
      const urgent = player.food <= 8;
      const food = entities.filter(entity => BACKUP_MEAT[entity.type] && canPursue(entity, 20))
        // eKICcJ, h2sQ9W, JfF9C8: retry an escaped meal once, only if hungry and back in hunting range.
        .filter(entity => !triedAnimals.has(entity.id)
          || (urgent && entity.distance <= LIVESTOCK_HUNT_RANGE && triedAnimals.get(entity.id).attempts === 1))
        // YbGnpA, YJDwWy: unless hunger is urgent, at least half the food trip must close the gap to the flock.
        .filter(entity => !sheep || urgent
          || Math.hypot(...entity.pos.map((value, axis) => value - sheep.pos[axis])) <= sheep.distance - entity.distance / 2)
        .sort((a, b) => compareLivestockApproach(a, b, player.position.y))[0];
      if (food && (!sheep || food.distance + (urgent ? 0 : 5) < sheep.distance)) target = food;
    }
    if (target?.id !== pursuit?.id) pursuit = undefined;
    // oO7LaK: if the rise exceeds one step per block, keep climbing on surveyed
    // footing until the flock is within reach instead of walking underneath it.
    if (target?.distance <= LIVESTOCK_HUNT_RANGE
        && target.pos[1] - player.position.y <= Math.max(2, horizontalDistance(target.pos))) {
      const attempts = (triedAnimals.get(target.id)?.attempts ?? 0) + 1;
      triedAnimals.set(target.id, { round, distance: target.distance, attempts });
      const earns = target === sheep ? item => WOOL.test(item) || item === MUTTON : item => item === BACKUP_MEAT[target.type];
      let current = target;
      const earned = await hunt(action, target, earns, undefined, undefined, {
        onSighting: animal => { current = animal; },
      });
      pursuit = undefined;
      if (earned || target !== sheep) continue;
      const heightGap = player.position.y - target.pos[1];
      // ofhhdz: after a failed descent, wait for a better approach even if this is the only sheep in sight.
      if (heightGap > 2) {
        const afterHunt = await action('observe');
        if (afterHunt?.onGround && afterHunt.position.y > player.position.y - 2) {
          deferredAnimals.set(sheep.id, { pos: sheep.pos, distance: sheep.distance, heightGap });
          sighting = undefined;
          await reportScouting?.('Could not reach the sheep below the ledge. Looking for another flock.');
          continue;
        }
      }
      // Y8y50r: after a chase, steer toward the animal's current position, not where the hunt began.
      sheep = current;
      target = current;
    }
    const mixed = craft && woolCount(inventory) >= 3;
    // RLCOu8: take a nearby dye source that can finish the bed before chasing a distant flock.
    if (mixed && !dyeTarget && (!target || target.distance > LIVESTOCK_HUNT_RANGE)
        && count(inventory, 'minecraft:black_wool') + availableDye(inventory, 'black') === 2
        && player.dimension === 'minecraft:overworld' && player.timeOfDay < 10_500 && player.onGround
        && !player.onFire && player.health >= 12 && player.food > 6 && player.air >= 240 && safeToEat) {
      const squid = (await action('get_entities', { type: 'minecraft:squid', radius: LIVESTOCK_HUNT_RANGE, max: 8 }))
        ?.entities.find(entity => entity.distance <= LIVESTOCK_HUNT_RANGE && !triedAnimals.has(entity.id)
          && Math.abs(entity.pos[1] - player.position.y) <= 2);
      if (squid) {
        triedAnimals.set(squid.id, { round, distance: squid.distance });
        pursuit = undefined;
        const safeToHunt = async () => {
          const owner = await action('observe');
          return owner?.inWorld && !owner.dead && !owner.onFire && owner.health >= 12 && owner.air >= 240
            && Math.hypot(owner.position.x - player.position.x, owner.position.z - player.position.z) <= LIVESTOCK_HUNT_RANGE
            && !owner.threats?.some(threat => threat.distance <= 12);
        };
        await reportScouting?.('A nearby squid can provide the last dye for the bed.');
        await hunt(action, squid, item => item === INK_SAC, safeToHunt);
        const owner = await action('observe');
        if (owner?.inWater) {
          assert.ok(await swimToDryGround(action, owner), 'Could not return to a dry bank after gathering dye');
        }
        continue;
      }
    }
    const dyeSource = mixed && (meal || player.food > 12) && target === sheep
      ? await findDyeSource(action, player, inventory, triedDyeSources, dyeTarget) : null;
    if (dyeSource && (dyeTarget || !target || dyeSource.distance < target.distance)) {
      pursuit = undefined;
      const [fx, fy, fz] = dyeSource.pos;
      const { x, y, z } = player.position;
      const distance = Math.hypot(fx + 0.5 - x, fy + 0.5 - y, fz + 0.5 - z);
      if (distance < DYE_HARVEST_REACH) {
        dyeTarget = undefined;
        triedDyeSources.add(String(dyeSource.pos));
        // Jay5GL: check the remaining dye sources before walking away after a missed harvest.
        await collectDyeSource(action, dyeSource);
        continue;
      } else {
        // Measure progress against the best distance to this flower only.
        const improved = dyeSource !== dyeTarget || distance < dyeTarget.best - 0.75;
        const stalled = improved ? 0 : (dyeTarget?.stalled ?? 0) + 1;
        if (stalled >= 6) {
          // pGkQja: when a dry approach stalls, cross surveyed water to gain ground on the target.
          if (await crossScoutingShore(player, dyeSource.pos, ([bx, by, bz]) =>
            Math.hypot(fx - bx, fy + 0.5 - by, fz - bz) <= distance - 0.75)) {
            dyeTarget = { ...dyeSource, best: Infinity, stalled: 0 };
            continue;
          }
          triedDyeSources.add(String(dyeSource.pos));
          dyeTarget = undefined;
        } else {
          dyeTarget = { ...dyeSource, best: improved ? distance : dyeTarget.best, stalled };
          target = dyeSource;
        }
      }
    }
    // 7HcYml: pick up reachable food before walking farther on an empty pack.
    // B97cvt: a meal already in the pack, even when reserved, is not a new forage find.
    if (!meal && player.food <= 15 && !expeditionPlayerMeal(inventory) && canRecoverDaylightFood(player)
        && await gatherDaylightFood(action, triedNearbyFood)) {
      pursuit = undefined;
      continue;
    }
    const here = await action('observe');
    if (!here?.inWorld || !here.position) throw new Error('The world closed during the wool search');
    const tile = feet(here);
    if (here.onGround && !here.inWater) {
      scoutingTrail.push(tile);
      if (!target || (target.distance > LIVESTOCK_HUNT_RANGE && (target === sheep || BACKUP_MEAT[target.type]))) {
        detour = scoutingDetour(scoutingTrail);
        // SMI6pb: keep following short steps that still close on the target.
        if (detour && target && !scoutApproachStalled(scoutingTrail.slice(-8), target.pos, here.position)) {
          detour = undefined;
        }
        // Ezmvml, LST70E, ADcZ9O: once a climb breaks a loop, keep cutting closer steps while gaining height.
        const climbing = lastClimb?.round === round - 1 && lastClimb.id === target?.id && tile[1] > lastClimb.y;
        if ((detour || climbing) && target?.pos[1] > tile[1] + 1
            && await cutScoutingFoothold(action, here, {
              anchor: target.pos, rejectedClimbs, maxAnchorDistance: target.distance,
            })) {
          lastClimb = { round, id: target.id, y: tile[1] };
          pursuit = undefined;
          detour = undefined;
          scoutingTrail.length = 0;
          stalls = 0;
          await reportScouting?.('Cut a supported step toward the animal above the ledge.');
          continue;
        }
        if (detour) {
          pursuit = undefined;
          // 2tVu3B: lower the edge of a surveyed drop before giving up on the flock.
          if (target && target.pos[1] < tile[1] - 1
              && await descendScoutingLedge(action, here, target.pos, rejectedClimbs)) {
            detour = undefined;
            scoutingTrail.length = 0;
            stalls = 0;
            await reportScouting?.('Dug a safe step down toward the animal below.');
            continue;
          }
          const flock = target === sheep ? sheep : undefined;
          // P3tmBP: when a dry pursuit loops, take a surveyed crossing that gains ground on the flock.
          // a4DwBy: with no flock in sight, try a surveyed crossing to fresh ground before retracing the loop.
          // liyw2e: the same goes for a place we can see. A house 54 blocks across a lake was walked
          // at from the near shore for 84s. A player swims to what they are after.
          if (flock || !target) {
            const searched = [...visited, ...scoutingTrail];
            const seen = !flock && sighting?.expires >= round ? sighting.pos : undefined;
            const goal = flock?.pos ?? seen;
            const from = flock?.distance ?? (seen && Math.hypot(...tile.map((value, axis) => value - seen[axis])));
            // FNj3F8: when following sheep, even a narrow stream can lead to new ground.
            // Require a wider gap from the trail only when exploring without a goal.
            const clearance = goal ? 1 : 8;
            // fHPYeJ: the walk to the water may already have beaten the proposed landing.
            if (await crossScoutingShore(here, visibleSheep?.pos ?? seen, ([x, y, z], departureDistance = Infinity) =>
              (!goal || Math.hypot(x - goal[0], y - goal[1], z - goal[2]) < Math.min(from, departureDistance))
              && searched.every(([sx, , sz]) => Math.hypot(x - sx, z - sz) >= clearance))) {
              // hsxCok: a dry landing closer to the flock counts as progress through a crossing.
              const landed = flock && await action('observe');
              if (landed?.onGround && !landed.inWater && landed.position) {
                const { x, y, z } = landed.position;
                trackPursuit(flock, here.position, [x, y, z]);
              }
              continue;
            }
          }
          // XJrGFT, xCRnrj: follow neighbor links so the far end of the same flock shares the stalled approach.
          if (flock) {
            const connected = new Set([flock]);
            for (const member of connected) {
              deferredAnimals.set(member.id, { pos: member.pos, distance: member.distance, from: here.position });
              for (const animal of nearby.entities) {
                if (!connected.has(animal) && animal.distance > LIVESTOCK_HUNT_RANGE && canPursue(animal, 8)
                    && Math.hypot(...animal.pos.map((value, axis) => value - member.pos[axis])) < LIVESTOCK_REAPPROACH_MOVEMENT) {
                  connected.add(animal);
                }
              }
            }
          } else if (target) {
            deferredAnimals.set(target.id, { pos: target.pos, distance: target.distance, from: here.position });
          }
          sighting = undefined;
          scoutingTrail.length = 0;
          await reportScouting?.('The route keeps returning to the same ground. Retracing a dry way out before resuming the search.');
          continue;
        }
      }
    }
    // A flock can leave the next scan while the player crosses a ridge. Its
    // last position can guide dry walking, but only a fresh entity can be hunted.
    // jh5wzC: with no sheep in view or left to follow, go back to the other flock once.
    if (otherFlock && !target && !lastRetreat && !mobNearby && !(sighting?.expires >= round
        && Math.hypot(...tile.map((axis, index) => axis - sighting.pos[index])) > LIVESTOCK_HUNT_RANGE)) {
      sighting = { remembered: true, pos: otherFlock, expires: round + SCOUT_SIGHTING_ROUNDS,
        best: Math.hypot(...tile.map((axis, index) => axis - otherFlock[index])) };
      otherFlock = undefined;
    }
    // HirNWY: only a new closest block keeps the bed goal and the search alive, so pacing cannot renew it.
    if (bedGoal?.expires >= round) {
      const distance = Math.hypot(...tile.map((value, axis) => value - bedGoal.pos[axis]));
      if (distance <= bedGoal.best - 1) {
        bedGoal.best = distance;
        bedGoal.expires = round + WOOL_SCOUT_FINISH_FLOCK_ROUNDS;
        roundLimit = Math.max(roundLimit, round + 1 + WOOL_SCOUT_FINISH_FLOCK_ROUNDS);
      }
      if (!target && !lastRetreat) sighting = bedGoal;
    }
    // kaPVbP, x8urJE: a blocked approach rules out only that starting area.
    // Once close enough to check for beds, retire the whole neighborhood.
    if (craft && !target && !lastRetreat && !(sighting?.expires >= round)) {
      const villagers = await action('get_entities', { type: 'minecraft:villager', radius: 96, max: 16 });
      const village = villagers?.entities?.find(({ type, distance, pos }) =>
        type === 'minecraft:villager' && distance > 16
        && !checkedVillages.some(({ pos: [x, , z], from }) => Math.hypot(x - pos[0], z - pos[2]) <= 32
          && (!from || Math.hypot(tile[0] - from[0], tile[2] - from[2]) < SHELTER_SCOUT_RADIUS)));
      if (village) {
        checkedVillages.push({ pos: village.pos, from: tile });
        const center = village.pos.map(Math.floor);
        // A live villager can point to a furnished shelter outside the player-centered block scan.
        if (center.some((value, axis) => Math.abs(value - tile[axis]) > SHELTER_BED_SCAN_RADIUS)) {
          shelter = await scanShelter(here, round, center);
          if (shelter) {
            shelterSteps = 0;
            continue;
          }
        }
        sighting = bedGoal?.expires >= round ? bedGoal
          : { village: true, pos: village.pos, best: village.distance, expires: round + SCOUT_SIGHTING_ROUNDS };
      }
    }
    // EORNip: sheep graze on grass. The scout crossed 360 blocks of frozen ocean for nine minutes with
    // no grass in any survey. A player turns back once the grass is well behind them.
    // WJF8Qx: the walk back broke off at a cliff and the scout drifted 300 blocks into frozen coast. Turn back
    // again each time the grass falls another leash farther behind.
    if (grassInView) {
      grassInView = false;
      pasture = tile;
      leash = PASTURE_LEASH;
    } else if (pasture && !target && !lastRetreat && !(sighting?.expires >= round)) {
      const behind = Math.hypot(tile[0] - pasture[0], tile[2] - pasture[2]);
      if (behind > leash) {
        leash = behind + PASTURE_LEASH;
        sighting = { grass: true, pos: pasture, best: Math.hypot(...tile.map((axis, index) => axis - pasture[index])),
          expires: round + SCOUT_SIGHTING_ROUNDS };
      }
    }
    const lastSeen = !target && sighting?.expires >= round
      && Math.hypot(...tile.map((axis, index) => axis - sighting.pos[index])) > LIVESTOCK_HUNT_RANGE
      ? sighting.pos : undefined;
    // Fy3XZN: take exposed stone on a quiet scouting step before digging a quarry at camp.
    const facingStone = here.crosshair?.block === 'minecraft:stone' && safeToLightShelter(here);
    // 17EaKv: after a pickup, check for another exposed stone on the same footing even if the aim fell on dirt.
    const inPlace = !facingStone && lastStonePickup?.round === round - 1 && lastStonePickup.footing === String(tile);
    if (prepareStoneKit && !target && !lastSeen && !lastRetreat && (facingStone || inPlace)
        && here.timeOfDay < FIELD_CAMP_WORK_END && campMiningPick(inventory)
        && count(inventory, COBBLESTONE) < stoneForKit(inventory, !usableQuarryPickaxe(inventory))
        && await mineVisible(action, tile, new Set(), new Set(['minecraft:stone']), new Set([COBBLESTONE]),
          new Set(), { guardExposures: true, inPlace })) {
      lastStonePickup = { round, footing: String(tile) };
      await reportScouting?.('Picked up exposed stone for camp.');
      continue;
    }
    const next = lastSeen && sighting.bed ? 'I can see a bed. Making a way up to the house.'
      : lastSeen && sighting.village ? 'Spotted a villager. Looking for a bed near the houses.'
      : lastSeen && sighting.grass ? 'No grass out this way. Heading back toward the last grassland.'
      : lastSeen && sighting.remembered ? 'Heading back toward the other sheep I saw.'
      : lastSeen ? 'Lost sight of the sheep. Following dry ground toward the last sighting.'
      : !target && visibleSheep ? 'The sheep are still in sight. Looking for another way to reach them.'
      : target === sheep ? 'No sheep nearby. Looking for open grassland.'
      : dyeSource === target ? 'Looking for dye to make the wool match.'
        : 'Looking for food before continuing the wool search.';
    await reportScouting?.(sheep && target === sheep
      ? `Saw a sheep about ${Math.round(sheep.distance)} blocks away. Following dry ground toward it.` : next);
    // fTYU45: count a confirmed landing once even if the avatar moved before the next scout observation.
    if (landing) {
      const reached = landing.map(Math.floor);
      if (String(reached) !== String(tile)) visited.push(reached);
      landing = undefined;
    }
    visited.push(tile);
    let terrain = here.position.y >= 96 ? 'downhill' : 'grass';
    if (target) {
      const heightGap = Math.abs(target.pos[1] - here.position.y);
      terrain = undefined;
      if (target === dyeSource) terrain = 'elevation';
      // yi7Yhq: favor the climb when it dominates the approach and the short survey cannot see the target's headroom.
      else if (heightGap * 3 >= target.distance && (heightGap > 8 || target.pos[1] >= tile[1] + 4)) terrain = 'elevation';
      // GkN4BO, D8Xfyh: keep the wider survey. Value height on an uphill approach without climbing away from the flock.
      else if (heightGap > 8) terrain = target.pos[1] > tile[1] ? 'grass' : 'surface';
    }
    if (lastSeen) terrain = 'surface';
    const routeChoice = chooseRoute && (sheep && target === sheep
      || !target && !lastSeen && walksWithoutTarget >= SCOUT_WALKS_BEFORE_ROUTE_CHOICE);
    const canWalk = here.onGround && !here.inWater && !here.onFire;
    const liveTarget = canWalk && target !== dyeSource ? target : undefined;
    // 8mXjBa: follow a sighting down the same checked terraces as a visible animal.
    const goal = canWalk && (liveTarget?.pos ?? lastSeen);
    const downhillPursuit = Boolean(goal && here.health >= 8 && goal[1] < tile[1] - 1);
    const beyondSurvey = goal && Math.max(Math.abs(goal[0] - tile[0]), Math.abs(goal[2] - tile[2])) > 11;
    // erjJAl: when the ordinary walk stalls, check a short descent and the dry path beyond it.
    // EdWRa2: circling back without a sighting is a stall even when every walk succeeded.
    const revisiting = canWalk && !target && !lastSeen && visited.slice(-8, -1).some(step => String(step) === String(tile));
    const checkedDescent = here.health >= 8 && (downhillPursuit || beyondSurvey || stalls > 0 || revisiting);
    // bD2qGQ: after returning from a one-step excursion, try another surveyed exit.
    const avoidReversal = here.onGround && !here.inWater ? recentScoutingReversal(scoutingTrail) : undefined;
    // 7jQkWy, wQXaBO: keep clear of the threat we just fled even when a target comes into view.
    const avoid = lastRetreat;
    // cBEdeY: before leaving exposed coal, pack a second torch batch for the road after lighting the shelter.
    const needsTravelCoal = !count(inventory, 'minecraft:torch')
      && count(inventory, COAL) + count(inventory, CHARCOAL) === 1;
    const moved = await stepOut(action, here, visited, target?.pos ?? lastSeen, terrain, rejectedSteps,
      routeChoice ? chooseRoute : undefined, avoid, 90, {
        // 09EZBf: when walking keeps leaving us on the same ledge, cut a surveyed step to a dry route.
        leaveCanopy, avoidReversal, rejectedClimbs, avoidNearbyMobs: true,
        // OOgxqt, 6mPyC3: steer around bears and creepers before the next walk triggers another retreat.
        scoutHazardPositions: entities.filter(entity => entity.type === POLAR_BEAR
          || entity.type === 'minecraft:creeper' || shooters.has(entity.id)).map(entity => entity.pos),
        firstMeal: needMeal && !target && !lastSeen && !lastRetreat && !avoid && triedNearbyFood,
        bedDye: craft && !mixed && !target && !lastSeen && !lastRetreat && !avoid
          && here.timeOfDay < FIELD_CAMP_WORK_END && (meal || here.food > 12)
          && { stock: inventory, tried: triedDyeSources },
        webSword: craft && !target && !lastSeen && !lastRetreat && !avoid && here.timeOfDay < FIELD_CAMP_WORK_END
          && SWORDS.find(id => inventory.slots.some(stack => stack.id === id && durability(stack) > 2)),
        needTorchCoal: (!target || (target === sheep && sheep.distance > NEARBY_FLOCK_RANGE))
          && !lastSeen && !lastRetreat && safeToLightShelter(here)
          && here.timeOfDay < FIELD_CAMP_WORK_END && (needsTravelCoal || !hasShelterLightingSupplies(inventory))
          && inventory.slots.some(stack => stack.id.endsWith('_pickaxe') && durability(stack) > 1)
          && (count(inventory, 'minecraft:stick') > 0 || carriedWoodInPlanks(inventory) >= 5),
        // 2k5TDT: favor reachable open grass when scouting without a sighting, at any elevation.
        preferPasture: !target && !lastSeen,
        // YI071W: scout outdoors unless following a sighting or escaping a threat.
        avoidOverheadCover: !target && !lastSeen && !avoid,
        maxDrop: checkedDescent ? 3 : undefined, checkDropExit: checkedDescent,
        longDryRoute: downhillPursuit,
        onDryArrival: position => { landing = position; },
      });
    const gainedGround = liveTarget && trackPursuit(liveTarget, here.position, landing);
    if (!liveTarget) pursuit = undefined;
    // G6DD7W, YGXUiM: finish a closing approach. Only a new closest block to the same sheep earns another step.
    if (gainedGround && liveTarget === sheep) {
      // pFQCBQ: leave room for the last few steps to go sideways around a bank.
      const finishBy = round + 1 + WOOL_SCOUT_FINISH_FLOCK_ROUNDS;
      if (!finishingFlock && finishBy > roundLimit) {
        finishingFlock = { id: sheep.id, closest: pursuit.blocksAway };
        roundLimit = finishBy;
        await reportScouting?.('Getting closer to the sheep. Finishing the approach before ending the search.');
      } else if (finishingFlock && finishingFlock.id === sheep.id && pursuit.blocksAway < finishingFlock.closest) {
        finishingFlock.closest = pursuit.blocksAway;
        roundLimit++;
      }
    }
    // bxXWGo: check a new dry landing before a pending handoff can turn us back down the trail.
    checkingFreshGround = !target && !lastSeen && landing && !nearScoutedGround(landing.map(Math.floor), SCOUT_GROUND_RANGE);
    if (target || lastSeen || routeChoice) walksWithoutTarget = 0;
    else if (moved) walksWithoutTarget++;
    if (lastSeen && !moved) sighting = undefined;
    else if (lastSeen && landing && !sighting.bed) {
      // ZQ8OI1: keep the flock bearing while short dry steps gain new ground. Pacing cannot renew it.
      const distance = Math.hypot(...landing.map((value, axis) => value - lastSeen[axis]));
      if (distance <= sighting.best - 1) {
        sighting.best = distance;
        sighting.expires = round + SCOUT_SIGHTING_ROUNDS;
      }
    }
    // u0UDEA: sheep 4 blocks up and 5 away on a stone hillside stalled the walk five times in a row.
    // A player with a pickaxe keeps cutting steps toward an animal above (from the second stalled walk) instead of giving up.
    const climbGoal = target ? target !== dyeSource && target.pos
      : lastSeen && bedGoal?.pos === lastSeen && lastSeen;
    const climbedToward = !moved && stalls >= 1 && climbGoal && climbGoal[1] > tile[1] + 1
      && await cutScoutingFoothold(action, here, {
        anchor: climbGoal, rejectedClimbs,
        maxAnchorDistance: target ? target.distance : Math.hypot(...tile.map((value, axis) => value - climbGoal[axis])),
      });
    if (climbedToward && target) lastClimb = { round, id: target.id, y: tile[1] };
    // 5pwYD6, TEuVna: a nearby threat losing health is progress even while the scout is blocked.
    const threatProgress = here.threats?.some(threat => threat.distance <= EXTENDED_RETREAT_DISTANCE && threat.id != null
      && previousThreats.some(before => before.id === threat.id && before.health > threat.health));
    previousThreats = here.threats ?? [];
    if (moved || climbedToward || threatProgress || await leaveCanopy(here)
        || stalls >= 1 && await breakOutOfPocket(action, here)) {
      stalls = 0;
    } else {
      stalls++;
      if (stalls === 2 && here.onGround && await leaveSearchedShore(action, here)) {
        await reportScouting?.('Swam around the cliff to a bank with a dry walking route.');
        stalls = 0;
        scoutingTrail.length = 0;
        continue;
      }
      // SGeRfu: at dawn, a spider and skeleton milling outside the dugout blocked every step for five quick rounds
      // and ended the run. A player waits in the hole for a mob outside to wander off; only a quiet stall is a dead end.
      // A mob within a few blocks is a fight, not something to wait out.
      // SwkBE2: a skeleton and spider pressed against a dirt pillar 2.5 blocks away, both with no line of sight, ended the
      // run in 7 seconds. A mob that cannot see or reach us is walled out, so the player waits it out like a distant one.
      if (here.threats?.length && here.threats.every(threat => threat.distance <= EXTENDED_RETREAT_DISTANCE
          && (threat.distance >= 4 || threat.lineOfSight === false)) && stalls >= 3 && threatWaits < 6) {
        threatWaits++;
        stalls = 2;
        await setTimeout(2_000);
      }
      assert.ok(stalls < 5, 'Could not find a dry way out while looking for sheep');
    }
  }
  throw new Error('Sheep search ended before earning three matching wool blocks');
}

export async function placeBeside(action, item, { avoidColumns = [], required = true, placementAllowed, canContinue, replaceTable, relocatedForBed = false } = {}) {
  const table = item === 'minecraft:crafting_table';
  const gravel = item === 'minecraft:gravel';
  let defensePolls = 20;
  const equipForPlacement = async () => {
    let state = await action('observe');
    // z3eaox: cover can disappear between choosing a torch and switching hands.
    if (canContinue && !canContinue(state)) return false;
    // dRTMO1: lingering meal input placed the workbench as soon as it entered the player's hand.
    if (state?.agent?.useTicksLeft > 0) await action('stop');
    // 2Iahrm: give native defense time to finish a close fight before switching away from the sword.
    while (defensePolls > 0 && state?.threats?.some(t => t.lineOfSight && t.distance <= 4)) {
      defensePolls--;
      await setTimeout(250);
      state = await action('observe');
    }
    await hold(action, item);
    return true;
  };
  if (!await equipForPlacement()) return;
  const before = gravel ? count(await action('get_inventory'), item) : 0;
  let player = await action('observe');
  if (canContinue && !canContinue(player)) return;
  if (table && player.inWater) {
    // Drops can take the player off a bank just before setting up the table.
    await swimToDryGround(action, player);
    player = await action('observe');
  }
  const bed = item.endsWith('_bed');
  // 7vqX3q: keep the step beside a door clear so we can walk out at floor level.
  let doors = [];
  const allowed = ({ pos }) => !doors.some(({ x, y, z }) =>
    y === pos[1] && Math.abs(x - pos[0]) + Math.abs(z - pos[2]) === 1)
    && !avoidColumns.some(([x, , z]) => x === pos[0] && z === pos[2])
    && (!placementAllowed || placementAllowed(pos, view.cells));
  const spotsAt = (cells, position, allowAdjacent = false) => {
    const spots = nearbyBuildingSpots(cells, position, bed, allowAdjacent).map(pos => ({ pos, clear: [] }));
    if (bed || table) spots.push(...buildingSpotsWithGroundCover(cells, position, bed, allowAdjacent));
    return spots.filter(allowed);
  };
  let view;
  const inspect = async () => {
    view = await action('get_blocks', { center: feet(player), size: [11, 5, 11], format: 'json' });
    if (table || item === FURNACE) doors = view.cells.filter(({ b }) => b.endsWith('_door'));
    // WtGZcT, kIVtl8: the next block can take a torch or the foot of the bed if it clears the player.
    let spots = spotsAt(view.cells, player.position, bed || item === 'minecraft:torch');
    if (table) {
      // QfFAIt, 7USm8o: put the table where we can stand to pick it back up.
      const blocks = new Map(view.cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
      const walkable = ({ pos: [x, y, z] }) => gap(blocks.get(String([x, y + 1, z])))
        && !blocks.get(String([x, y - 1, z]))?.endsWith('_leaves');
      // pmTk72: a narrow perch may only have solid footing just beside us.
      if (!spots.some(walkable)) spots = spotsAt(view.cells, player.position, true);
      spots.sort((a, b) => Number(walkable(b)) - Number(walkable(a)));
      if (required) spots.push(...workbenchNotches(view.cells, player.position).filter(allowed));
    }
    return spots;
  };
  let spots = await inspect();
  // ad7868: climb out of the dip to a dry stance with room for both halves.
  // 0SlJb3: after every surveyed spot fails (a notch in a mountain face the player cannot reach), walk to
  // the nearest flat ground that fits the bed, as a player would, instead of ending the run.
  // y4vezF: a table perched on a branch stub four blocks above the forest floor climbs down
  // (one heart of fall damage) instead of ending the run; ground cover below the old survey was never seen.
  const relocate = async (radius, searchSteps, flatOnly, tallDrop = table && !flatOnly) => {
    const start = feet(player);
    const terrain = await action('get_blocks', { center: start, size: [radius * 2 + 1, tallDrop ? 15 : 9, radius * 2 + 1], format: 'json' });
    if (!terrain?.cells || terrain.stats?.unloadedChunks) return false;
    const fitsAt = (x, y, z) => flatOnly
      ? nearbyBuildingSpots(terrain.cells, { x: x + 0.5, y, z: z + 0.5 }, true).some(([sx, , sz]) =>
        !avoidColumns.some(([ax, , az]) => ax === sx && az === sz))
      : spotsAt(terrain.cells, { x: x + 0.5, y, z: z + 0.5 }).length;
    const targets = terrain.cells.filter(({ x, y, z, b }) => hasDrySupport(b)
      && Math.max(Math.abs(x - start[0]), Math.abs(z - start[2])) <= radius && Math.abs(y + 1 - start[1]) <= (flatOnly || tallDrop ? 6 : 3))
      .map(({ x, y, z }) => [x, y + 1, z])
      // Skip the stretch where the surveyed spots just failed: the target must be somewhere new.
      .filter(([x, y, z]) => (!flatOnly || Math.hypot(x - start[0], z - start[2]) > 4) && fitsAt(x, y, z))
      .sort((a, b) => Math.hypot(a[0] - start[0], a[2] - start[2]) - Math.hypot(b[0] - start[0], b[2] - start[2]));
    let route;
    if (!targets.length || !dryWaypoint(terrain.cells, start, [], undefined, 'surface', undefined, undefined,
      flatOnly ? targets.slice(0, 40) : targets, { survey: terrain, searchSteps, maxDrop: tallDrop ? 4 : 3, plannedRoute: path => { route = path; } })) return false;
    for (const step of route) {
      const moved = await action('go_to', { pos: step, stopDistance: 0.3, maxTicks: 40 });
      if (terrainBlocked(moved) || !await settleOnDryStep(action, step, setTimeout, true, 14)) break;
      player = await action('observe');
      if (!safeCompanionWait(player)) break;
      spots = await inspect();
      // A flat-ground walk goes all the way to the planned target; the nearer spots are the ones that just failed.
      if (spots.length && !flatOnly) break;
    }
    return true;
  };
  if (!spots.length && bed && required && safeCompanionWait(player)) await relocate(3, 4, false);
  // BvMSXb: an isolated stump can support the player but leave no room for camp.
  if (!spots.length && required && (table || bed) && safeCompanionWait(player)
      && view.cells.some(cell => isWaterColumnBlock(cell.b)) && await swimToDryGround(action, player, true)) {
    if (!await equipForPlacement()) return;
    player = await action('observe');
    spots = await inspect();
  }
  // 8e8izj: stranded on a log in open water, set the table against the log's side.
  if (!spots.length && table && required) spots = waterSideSpots(view.cells, player.position).filter(allowed);
  const dug = new Set();
  const click = async (name, args, options) => {
    let result = await action(name, args, options);
    // WzSNzE, mM27lA: clear each plant in the way once, keeping both bed supports intact.
    const minY = bed ? Math.max(feet(player)[1], args.pos[1] + 1) : feet(player)[1];
    while ((table || bed) && !dug.has(String(result?.blockedAt))
        && await clearBlockingPlant(action, result, args.pos, view, minY)) {
      dug.add(String(result.blockedAt));
      result = await action(name, args, options);
    }
    return result;
  };
  for (const { pos, clear, maxTicks = 25, stayPut = table } of spots) {
    // 2uVMLo: don't clear ground or leave shelter for a spare table we can't reach.
    const stayInside = table && !required && doors.length > 0;
    if (stayInside && !(await askReach(action, { pos: clear[0] ?? pos,
      operation: clear.length ? 'block' : 'place' })).ok) continue;
    // Rpqsv1: a bed notch in a hillside needs the same sight and tools as a quarry cut.
    let blocked = false;
    let mining = false;
    for (const cover of clear) {
      if (dug.has(String(cover))) continue;
      const block = bed && view.cells.find(c => c.x === cover[0] && c.y === cover[1] && c.z === cover[2])?.b;
      if (quarryBlock(block)) {
        mining = true;
        if (!(await breakVisible(action, cover, undefined, { expectedBlock: block }))?.broken) {
          blocked = true;
          break;
        }
        dug.add(String(cover));
      } else await click('break_block', { pos: cover, maxTicks });
    }
    if (mining) await equipForPlacement();
    if (blocked) continue;
    if (bed) {
      // j3mi6r: keep the placement on the surveyed floor even after a reach retry.
      const support = [pos[0], pos[1] - 1, pos[2]];
      await action('look', { at: support });
      await setTimeout(175);
      await click('interact_block', { pos: support, face: 'up' }, { allowPillar: false });
    } else {
      // KvX9y4: try all the table spots within reach before walking around an obstruction.
      const result = await click('place_block', { pos }, { stayPut });
      if (stayPut && !stayInside && needsClearance(result)) {
        spots.push({ pos, clear: [], stayPut: false });
        continue;
      }
      const wallTorch = item === 'minecraft:torch' && result?.blockAtPos === 'minecraft:wall_torch';
      if (!gravel && (!result?.placed || (result.blockAtPos !== item && !wallTorch))) continue;
      if (!table && !gravel) return pos;
    }
    // CWJxLX: check for both bed halves before retrying, even if the click reported failure.
    // The server can remove a predicted placement or start a falling block on the next tick.
    await setTimeout(300);
    const placed = await action('get_blocks', { center: pos, size: bed ? [3, 1, 3] : [1, 1, 1], format: 'json' });
    const cells = placed?.cells ?? [];
    if (bed ? hasPlacedBed(cells, pos, item) : cells.some(block => block.b === item)) return pos;

    const { entities } = await action('get_entities', { type: 'item', radius: 8 });
    const dropped = entities.find(entity => entity.item?.id === item && (!gravel
      || entity.pos?.every((value, axis) => Math.abs(value - pos[axis] - 0.5) <= 1.5)));
    if (dropped) await action('go_to', { entityId: dropped.id, stopDistance: 0.3, maxTicks: 45 });
    let remaining = count(await action('get_inventory'), item);
    if ((table || bed) && !remaining) {
      // 2Iahrm: a predicted placement can return to inventory after the first empty scan.
      for (let retry = 0; retry < 4 && !remaining; retry++) {
        await setTimeout(300);
        // rCkiHW: look for both bed halves, even if the bed landed facing another way.
        const observed = await action('get_blocks', { center: pos, size: bed ? [5, 3, 5] : [1, 1, 1], format: 'json' });
        const found = observed?.cells?.find(({ x, y, z, b }) => b === item
          && (!bed || hasPlacedBed(observed.cells, [x, y, z], item)));
        if (found) return bed ? [found.x, found.y, found.z] : pos;
        remaining = count(await action('get_inventory'), item);
      }
      if (table && !remaining && replaceTable && await replaceTable()) {
        return placeBeside(action, item, { avoidColumns: [...avoidColumns, pos], required, placementAllowed });
      }
    }
    if (!remaining || (gravel && remaining < before)) {
      // Optional placements (a field bed, a spare table) never end the run.
      if (!required) return undefined;
      throw new Error(`Native placement consumed the ${item} without leaving a confirmed block at ${pos}`);
    }
    await equipForPlacement();
  }
  // CEbwvX: a bot left standing on a felled trunk with no ground beside it walks down to open ground, as a
  // player would, before giving up on the workbench. Tables accept ground cover (snow), so they search non-flat.
  if ((bed || table) && required && !relocatedForBed && safeCompanionWait(await action('observe'))) {
    player = await action('observe');
    const failed = spots.map(({ pos }) => pos);
    if (await (bed ? relocate(10, 14, true) : relocate(8, 14, false))) {
      return placeBeside(action, item, { avoidColumns: [...avoidColumns, ...failed], required, placementAllowed, replaceTable,
        relocatedForBed: true });
    }
    // yGrH41: a lone trunk in the sea under a canopy lets the table click only graze the log underfoot.
    // A player slips into the water and swims to the bank to set the table down there.
    if (table && view?.cells.some(cell => isWaterColumnBlock(cell.b)) && await swimToDryGround(action, player, true)) {
      return placeBeside(action, item, { avoidColumns: [...avoidColumns, ...failed], required, placementAllowed, replaceTable,
        relocatedForBed: true });
    }
  }
  if (required) throw new Error(`No nearby supported position for ${item}`);
}

export async function clearPickupLeaves(action, result, triedLeaves, drop) {
  // xxyQ5B: a pickup walk can stop on the canopy just above the item. Step down to it on verified dry ground.
  if (drop?.pos && result?.position?.[1] > drop.pos[1] + 0.5) {
    const player = await action('observe');
    if (safeCompanionWait(player)) {
      const [x, y, z] = feet(player);
      // DQItq6: take a safe drop toward the item, never past its level.
      const maxDrop = y - Math.floor(drop.pos[1]);
      if (maxDrop >= 1 && maxDrop <= 3 && Math.abs(drop.pos[0] - x - 0.5) <= 1.3
          && Math.abs(drop.pos[2] - z - 0.5) <= 1.3
          && await descendExpeditionCanopy(action, player, { maxDrop })) return true;
    }
  }
  const obstruction = result?.reason?.match(/^blocked by minecraft:\w+_leaves at (-?\d+),(-?\d+),(-?\d+)/);
  if (!Number.isFinite(result?.position?.[1])) return false;
  const named = obstruction?.slice(1).map(Number);
  // Clear leaf obstructions at feet or head height in front of us, never support below our feet.
  const pos = named && named[1] >= Math.floor(result.position[1]) && !triedLeaves.has(String(named))
    ? named : await headroomLeaf(action, result, triedLeaves, drop);
  if (!pos) return false;
  triedLeaves.add(String(pos));
  return Boolean((await action('break_block', { pos, maxTicks: 30 }))?.broken);
}

// bq7shh: one head leaf was cut but its neighbour still held the shoulders back, and the walk
// jumped and blamed the canopy overhead. To reach a drop, cut every leaf at head height on the way.
async function headroomLeaf(action, result, triedLeaves, drop) {
  if (!drop?.pos || !/blocked by minecraft:\w+_leaves/.test(result.reason ?? '')) return null;
  const [x, y, z] = result.position;
  const [dx, dy, dz] = drop.pos;
  const head = Math.floor(dy) + 1;
  if (Math.floor(y) > head) return null;
  const volume = await action('get_blocks', {
    center: [Math.floor(dx), head, Math.floor(dz)], size: [7, 1, 7], format: 'json',
  });
  // Walk the player's 0.6-wide body from here to the drop.
  for (let step = 0; step <= 10; step++) {
    for (const side of [-0.3, 0.3]) {
      for (const end of [-0.3, 0.3]) {
        const pos = [Math.floor(x + (dx - x) * step / 10 + side), head, Math.floor(z + (dz - z) * step / 10 + end)];
        if (!triedLeaves.has(String(pos)) && volume?.cells?.some(cell => cell.x === pos[0] && cell.y === head
            && cell.z === pos[2] && /_leaves$/.test(cell.b))) return pos;
      }
    }
  }
  return null;
}

export async function collectLooseLogs(action) {
  const loose = await action('get_entities', { type: 'item', radius: 6 });
  for (const entity of loose?.entities.filter(item => WOOD_LOGS.includes(item.item?.id.replace(/^minecraft:/, ''))) ?? []) {
    // wHXK4d: a dropped log can be on a different tree across a canopy gap.
    const player = await action('observe');
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater) return;
    const [x, y, z] = feet(player);
    const floor = await action('get_blocks', { center: [x, y - 1, z], size: [1, 1, 1], format: 'json' });
    if (!floor?.cells || floor.stats?.unloadedChunks) return;
    if (!floor.cells.length || floor.cells.some(cell => canopyBlock(cell.b))) {
      await collectItemOnFoot(action, entity, undefined, 40, { solo: true });
    } else {
      await collectDroppedLog(action, entity, 40);
    }
  }
}

export async function collectDroppedLog(action, log, maxTicks = 55) {
  const approach = { entityId: log.id, stopDistance: 0.3, maxTicks };
  const triedLeaves = new Set();
  const walkToDrop = async () => {
    const result = await action('go_to', approach);
    return await clearPickupLeaves(action, result, triedLeaves, log) ? action('go_to', approach) : result;
  };
  let result = await walkToDrop();
  if (result?.arrived) return true;
  const canDetour = /no block directly ahead|drop of more than \d+ blocks|blocked by minecraft:\w+_leaves at .+ \(feet\)/;
  const visited = [];
  const rejected = new Set();
  let stayNear;
  let previousObstruction;
  let bestDistance = Infinity;
  for (let step = 0; step < 3 && canDetour.test(result?.reason ?? ''); step++) {
    const player = await action('observe');
    if (!safeCompanionWait(player)) return false;
    const item = (await action('get_entities', { type: 'item', radius: 6 }))?.entities.find(candidate => candidate.id === log.id);
    const { x, y, z } = player.position;
    if (!item?.pos || Math.abs(item.pos[1] - y) > 2 || Math.hypot(item.pos[0] - x, item.pos[2] - z) > 4) return false;
    const dist = Math.hypot(item.pos[0] - x, item.pos[2] - z);
    const obstruction = result?.reason?.match(/blocked by (minecraft:\w+ at -?\d+,-?\d+,-?\d+)/)?.[1] ?? result?.reason;
    if (step > 0 && obstruction === previousObstruction && dist >= bestDistance - 0.35) return false;
    previousObstruction = obstruction;
    bestDistance = Math.min(bestDistance, dist);
    stayNear ??= { pos: [x, y, z], distance: 4 };
    visited.push(feet(player));
    if (!await stepOut(action, player, visited, item.pos, 'elevation', rejected, undefined, undefined,
      Math.min(maxTicks, 30), { stayNear })) return false;
    result = await walkToDrop();
    if (result?.arrived) return true;
  }
  return Boolean(result?.arrived);
}

// Dojo (#301) drill 2 anneals these; the defaults are the production values.
// DTyOmK: a player walks back to trees they remember, even a hundred blocks off.
// w5CAsQ: wool chasing carried the bot 196 blocks from the only grove it had seen; the bed then
// needed 3 planks in treeless stone and the run died. Remember the grove across a whole sheep chase.
const REMEMBERED_TIMBER_RANGE = 256;
export const rememberedTimber = (timberSite, { x, y, z }) => timberSite
  && Math.hypot(timberSite[0] - x, timberSite[2] - z) <= REMEMBERED_TIMBER_RANGE
  && Math.abs(timberSite[1] - y) <= 10 ? timberSite : undefined;
export const LOG_HARVEST_DEFAULTS = Object.freeze({
  scanRadius: 12, wideRadius: 32, eyeWindow: 4, maxScouting: 32, searchLimit: 8,
  approachStop: 2.1, approachTicks: 65, detours: 6, attempts: 8, logApproach: 'direct',
});

/** Make the production log approach, cutting a reported leaf obstruction once. */
export async function approachHarvestLog(action, { pos, approachStop, approachTicks }) {
  const args = { pos, stopDistance: approachStop, maxTicks: approachTicks };
  const approached = await action('go_to', args);
  const leaves = approached?.reason?.match(/blocked by minecraft:\w+_leaves at (-?\d+),(-?\d+),(-?\d+)/);
  if (leaves && (await action('break_block', { pos: leaves.slice(1).map(Number), maxTicks: 30 }))?.broken) {
    return action('go_to', args);
  }
  return approached;
}

export async function harvestReachableLog(action, camp, timberSite, options = {}) {
  const knobs = { ...LOG_HARVEST_DEFAULTS, ...options };
  const visited = [];
  const rejected = new Set();
  const attempted = new Set();
  const attemptedDrops = new Set();
  // IBgLJG: extra timber is only worth a dry walk, including the pickup after chopping.
  const collect = async (drop, ticks = 55) => {
    if (options.optional) {
      await collectItemOnFoot(action, drop, undefined, ticks, { safeToCollect: safeCompanionWait });
    } else if (await collectDroppedLog(action, drop, ticks)) return;
    attemptedDrops.add(drop.id);
  };
  const detoured = new Set();
  const scan = { blocks: WOOD_LOGS, radius: knobs.scanRadius, max: 40 };
  const withinCamp = pos => !camp || Math.hypot(...pos.map((axis, index) => axis - camp[index])) <= CAMP_SUPPLY_RADIUS;
  const candidatesFrom = (view, { x, y, z }) => view.matches
    .flatMap(({ name, positions }) => positions.map(pos => ({ name, pos })))
    .filter(({ pos }) => !attempted.has(String(pos)))
    .filter(({ pos }) => Math.abs(pos[1] + 0.5 - y - 1.62) < knobs.eyeWindow)
    .filter(({ pos }) => withinCamp(pos))
    .sort((a, b) => Math.hypot(a.pos[0] + 0.5 - x, a.pos[1] + 0.5 - y - 1.62, a.pos[2] + 0.5 - z)
      - Math.hypot(b.pos[0] + 0.5 - x, b.pos[1] + 0.5 - y - 1.62, b.pos[2] + 0.5 - z));
  // TpuVVE: a capped scan lists logs in chunk order, so a far tree can crowd out the
  // trunk underfoot. When the scan is cut short, look within reach first.
  const scanCandidates = async position => {
    const view = await action('scan_blocks', scan);
    if (view.matches.some(match => match.truncated)) {
      const near = candidatesFrom(await action('scan_blocks', { ...scan, radius: 6, max: 192 }), position);
      if (near.length) return near;
    }
    return candidatesFrom(view, position);
  };
  // WCnzwB: hand an exposed camp back to the caller before starting an optional wood run.
  const start = await action('observe');
  if (camp && start.threats?.some(isImmediateShelterThreat)) return;
  const initial = start.position;
  const remembered = rememberedTimber(timberSite, initial);
  const maxScouting = knobs.maxScouting;
  const searchLimit = timberSite ? maxScouting : knobs.searchLimit;
  let candidates = await scanCandidates(initial);
  let scouting = 0;
  let distantTree;
  for (let attempt = 0; attempt < knobs.attempts; attempt++) {
    while (!candidates.length) {
      let player = await action('observe');
      candidates = await scanCandidates(player.position);
      if (candidates.length) break;
      if (player.inWorld && player.onGround && !player.dead && !player.inWater && player.health >= 8
          && !player.threats?.some(threat => threat.distance <= 6)) {
        const { x, y, z } = player.position;
        const drops = await action('get_entities', { type: 'item', radius: 6 });
        const nearby = drops?.entities?.filter(drop => drop.pos && !attemptedDrops.has(drop.id)
          && WOOD_LOGS.includes(drop.item?.id.replace(/^minecraft:/, '')) && Math.abs(drop.pos[1] - y) <= 1.5
          && withinCamp(drop.pos)) ?? [];
        const distance = ({ pos }) => Math.hypot(pos[0] - x, pos[1] - y, pos[2] - z);
        for (const drop of nearby.sort((a, b) => distance(a) - distance(b))) {
          attemptedDrops.add(drop.id);
          const item = drop.item.id;
          const before = count(await action('get_inventory'), item);
          await collect(drop, 40);
          await setTimeout(350);
          if (count(await action('get_inventory'), item) > before) return item;
        }
        if (nearby.length) player = await action('observe');
      }
      if (camp || scouting++ >= maxScouting || !player.inWorld || player.dead || player.health < 8) return;
      if (await retreatFromNearbyMob(action, player, visited, rejected)) {
        if (scouting >= searchLimit) return;
        continue;
      }
      const wider = await action('scan_blocks', { ...scan, radius: knobs.wideRadius });
      const { x, y, z } = player.position;
      const tree = candidatesFrom(wider, player.position)[0]?.pos;
      if (tree) {
        const distance = Math.hypot(tree[0] + 0.5 - x, tree[1] + 0.5 - y - 1.62, tree[2] + 0.5 - z);
        if (String(distantTree?.pos) !== String(tree) || distance < distantTree.best - 0.75) {
          distantTree = { pos: tree, best: distance, stalled: 0 };
        } else distantTree.stalled++;
      }
      if (scouting > searchLimit && (!tree || distantTree.stalled >= 3)) return;
      const target = tree ?? (remembered && Math.hypot(remembered[0] - x, remembered[2] - z) > 8 ? remembered : undefined);
      visited.push(feet(player));
      const terrain = !target && timberSite && y >= 88 ? 'downhill' : 'surface';
      if (!await stepOut(action, player, visited, target, terrain, rejected)) return;
    }
    const tree = candidates.shift();
    attempted.add(String(tree.pos));
    const column = `${tree.pos[0]},${tree.pos[2]}`;
    if (knobs.logApproach === 'survey' && !camp) {
      const player = await action('observe');
      if (player?.inWorld && player.onGround && !player.dead && player.health >= 8) {
        visited.push(feet(player));
        await stepOut(action, player, visited, tree.pos, 'surface', rejected);
      }
    }
    if (options.optional) {
      const player = await observeAfterLanding(action);
      if (!safeCompanionWait(player)) return;
      visited.push(feet(player));
      const approach = await approachStarterTrunk(action, player, [tree.pos], visited, rejected);
      if (approach === 'unreachable') return;
      if (approach === 'routed') {
        candidates.unshift(tree);
        continue;
      }
    } else if (!(await approachHarvestLog(action, { ...knobs, pos: tree.pos }))?.arrived) {
      if (detoured.has(column)) continue;
      detoured.add(column);
      for (let detour = 0; detour < knobs.detours; detour++) {
        const player = await action('observe');
        if (!player?.inWorld || player.dead || player.health < 8) return;
        const { x, y, z } = player.position;
        if (Math.hypot(tree.pos[0] + 0.5 - x, tree.pos[1] + 0.5 - y - 1.62, tree.pos[2] + 0.5 - z) <= 4) break;
        visited.push(feet(player));
        if (!await stepOut(action, player, visited, tree.pos, 'surface', rejected)) break;
      }
    }
    let visibleLog;
    for (let look = 0; look < 3; look++) {
      await action('look', { at: tree.pos });
      await setTimeout(80);
      const pose = await action('observe');
      const target = pose?.crosshair;
      if (target?.pos?.join(',') === tree.pos.join(',')
          || (target?.block === tree.name && target.pos?.[0] === tree.pos[0] && target.pos?.[2] === tree.pos[2]
            && target.pos[1] >= Math.floor(pose.position.y))) {
        visibleLog = target.pos;
        break;
      }
      // Qx41Ql: take the boards covering the log before walking off to look for more wood.
      if (options.planksNeeded && target?.block?.endsWith('_planks')
          && await finishWithNearbyPlanks(action, options.planksNeeded)) return;
      // X7OFtt: Clear soft vegetation from the line to a log and aim again.
      if (!target?.pos || !SOFT_VEGETATION.test(target.block)
          || !(await action('break_block', { pos: target.pos, maxTicks: 30 }))?.broken) break;
    }
    if (!visibleLog || !await selectBreakingTool(action, tree.name)) continue;
    const stock = count(await action('get_inventory'), tree.name);
    if (!(await chopLog(action, visibleLog))?.broken) continue;
    // A canopy drop can start outside the player's pickup area and fall into it.
    for (let check = 0; check < 4; check++) {
      const drops = await action('get_entities', { type: 'item', radius: 7 });
      const matching = drops.entities.filter(candidate => candidate.item?.id === tree.name);
      const log = matching.find(candidate => !attemptedDrops.has(candidate.id));
      if (log) await collect(log);
      await setTimeout(350);
      if (count(await action('get_inventory'), tree.name) > stock) return tree.name;
      if (matching.length && !matching.some(candidate => !attemptedDrops.has(candidate.id))) break;
    }
  }
}

async function ensureLog(action, slots, camp, timberSite, planksNeeded) {
  const carried = items => items.find(stack => stack.id.endsWith('_log') && stack.count > 0)?.id;
  // swfjbj: even an unsuccessful walk to the next tree can pick up logs from the last one.
  return carried(slots) ?? await harvestReachableLog(action, camp, timberSite, { planksNeeded })
    ?? carried((await action('get_inventory')).slots);
}

const plankCount = slots => slots.reduce((total, stack) =>
  total + (stack.id.endsWith('_planks') ? stack.count : 0), 0);

// cw1YPw: a beam in reach can supply the missing boards even when the log below it is buried.
export async function finishWithNearbyPlanks(action, needed) {
  const rejected = new Set();
  let stock = plankCount((await action('get_inventory')).slots);
  while (stock < needed) {
    let player = await action('observe');
    // 8igvEH: the hop after a dropped board left the player mid-air for one observe, and that read as unsafe and
    // abandoned a mineshaft salvage that was working (5 of 9 boards). Let the player land before judging.
    for (let settle = 0; settle < 4 && player?.inWorld && !player.onGround && !player.inWater; settle++) {
      await setTimeout(250);
      player = await action('observe');
    }
    if (!safeCompanionWait(player)) return false;
    const here = feet(player);
    const volume = await action('get_blocks', { center: here, size: [11, 13, 11], format: 'json' });
    if (!volume?.cells || !await salvageNearbyMaterial(action, player, here, volume, [], rejected, false)) return false;
    const after = plankCount((await action('get_inventory')).slots);
    if (after <= stock) return false;
    stock = after;
  }
  return true;
}

export async function ensurePlanks(action, craft, needed, timberSite, { camp } = {}) {
  for (let batch = 0; batch <= Math.ceil(needed / 4); batch++) {
    const { slots } = await action('get_inventory');
    if (plankCount(slots) >= needed) return true;
    if (batch === Math.ceil(needed / 4)) break;
    const log = await ensureLog(action, slots, camp, timberSite, camp ? undefined : needed);
    if (!log && camp) return false;
    if (!log && await finishWithNearbyPlanks(action, needed)) return true;
    assert.ok(log, 'Could not collect a reachable log for more planks');
    await craft(planksFromWood(log), 4);
  }
  throw new Error('The crafted planks did not arrive in the inventory');
}

// diKHu7: the stone phase reached the camp with 3 planks and no table, then died on "Missing crafting_table".
// A player who wants a workbench makes one first: top up to four planks and craft it.
export async function ensureCarriedWorkbench(action, craft) {
  const { slots } = await action('get_inventory');
  if (slots.some(stack => stack.id === 'minecraft:crafting_table')) return;
  await ensurePlanks(action, craft, 4);
  await craft('minecraft:crafting_table', 1);
}

export function carriedWoodInPlanks(inventory) {
  return inventory.slots.reduce((planks, item) => {
    if (item.id.endsWith('_planks')) return planks + item.count;
    if (item.id.endsWith('_log')) return planks + 4 * item.count;
    return planks;
  }, 0);
}

export function starterWoodCounter(reportProgress) {
  let startingWood;
  let bestCollected = 0;
  return inventory => {
    const wood = carriedWoodInPlanks(inventory);
    startingWood ??= wood;
    const collected = wood - startingWood;
    if (collected > bestCollected) {
      bestCollected = collected;
      reportProgress?.('starter-wood', collected);
    }
    return wood;
  };
}

export function stickRecipe() {
  return { planks: 2, yields: 4 };
}

export function quarryCraftingSupplies(inventory, placedTable = false) {
  const needsTable = !placedTable && !count(inventory, 'minecraft:crafting_table');
  const needsSticks = count(inventory, 'minecraft:stick') < 2;
  const planksNeeded = 4 * Number(needsTable) + 2 * Number(needsSticks);
  return { needsTable, needsSticks, planksNeeded, wood: carriedWoodInPlanks(inventory) };
}

// HgGWMO: use a cooking wait for one inventory recipe at a time, keeping a log's worth of wood for camp.
export function spareQuarryRecipe(stock) {
  if (!stock?.slots?.some(stack => stack.id.endsWith('_pickaxe'))) return;
  const { needsTable, planksNeeded, wood } = quarryCraftingSupplies(stock);
  if (!planksNeeded || wood < planksNeeded + 4) return;
  if (plankCount(stock.slots) < planksNeeded) {
    const item = stock.slots.map(stack => planksFromWood(stack.id)).find(Boolean);
    return item && { item, count: 4 };
  }
  return needsTable ? { item: 'minecraft:crafting_table', count: 1 } : { item: 'minecraft:stick', count: 4 };
}

export async function packQuarryCraftingKit(action, craft, { camp, carriedOnly = false, placedTable = false } = {}) {
  const { needsTable, needsSticks, planksNeeded, wood } = quarryCraftingSupplies(await action('get_inventory'), placedTable);
  if (!planksNeeded) return true;
  if (carriedOnly && wood < planksNeeded) return false;
  if (camp) {
    const player = await action('observe');
    if (!player?.onGround || player.inWater || player.health < 14
        || player.threats?.some(threat => threat.distance <= 8)
        || Math.hypot(...feet(player).map((value, index) => value - camp[index])) > CAMP_SUPPLY_RADIUS) return false;
  }
  if (!await ensurePlanks(action, craft, planksNeeded, undefined, { camp })) return false;
  if (needsTable) await craft('minecraft:crafting_table', 1);
  if (needsSticks) await craft('minecraft:stick', 4);
  return true;
}

export async function prepareQuarryCraftingAtCamp(action, craft, { bed, table }, restockWood,
    { preferPortable = false, packWorkbench } = {}) {
  const workbench = table && await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' });
  const hasWorkbench = Boolean(workbench?.cells?.some(block => block.b === 'minecraft:crafting_table'));
  if (await packQuarryCraftingKit(action, craft, { camp: bed, carriedOnly: hasWorkbench })) return 'portable';
  if (!hasWorkbench) return;
  if (preferPortable && restockWood) {
    const { planksNeeded } = quarryCraftingSupplies(await action('get_inventory'));
    if (await restockWood(planksNeeded) && await packQuarryCraftingKit(action, craft, { camp: bed, carriedOnly: true })) {
      return 'portable';
    }
  }
  const campKit = { camp: bed, placedTable: true };
  const stocked = await packQuarryCraftingKit(action, craft, campKit)
    || await restockWood?.(2) && await packQuarryCraftingKit(action, craft, campKit);
  if (!stocked) return;
  if (packWorkbench && await reachQuarryWorkbench(action, bed, table)) {
    await packWorkbench(table);
    if (count(await action('get_inventory'), 'minecraft:crafting_table')) return 'portable';
  }
  return 'camp';
}

async function reachQuarryWorkbench(action, bed, table, maxCampDistance = CAMP_SUPPLY_RADIUS) {
  const [x, y, z] = table;
  const rejected = new Set();
  // 1tVYAM: survey and walk the full supply radius on the way back to the workbench.
  const width = 2 * maxCampDistance + 1;
  const maxWalks = Math.ceil(maxCampDistance / 4);
  for (let walk = 0; walk <= maxWalks; walk++) {
    const player = await action('observe');
    if (!player?.onGround || player.dead || player.inWater || player.health < 14
        || player.threats?.some(threat => threat.distance <= 8)) return false;
    const here = feet(player);
    if (Math.hypot(...here.map((axis, index) => axis - bed[index])) > maxCampDistance) return false;
    if (Math.hypot(player.position.x - x - 0.5, player.position.y - y, player.position.z - z - 0.5) <= 2.5) return true;
    if (walk === maxWalks) return false;
    const volume = await action('get_blocks', { center: here, size: [width, 11, width], format: 'json' });
    if (!volume?.cells || volume.stats?.unloadedChunks) return false;
    const landings = volume.cells.filter(block => Math.abs(block.y + 1 - y) <= 1
      // 8pTlch: the player must stay inside camp, even when the table is just beyond it.
      && Math.hypot(block.x - bed[0], block.y + 1 - bed[1], block.z - bed[2]) <= maxCampDistance
      && Math.hypot(block.x - x, block.z - z) <= 2 && hasDrySupport(block.b))
      .map(block => [block.x, block.y + 1, block.z]);
    if (!await stepOut(action, player, [here], table, 'surface', rejected, undefined, undefined, 24,
      { volume, exactTargets: landings })) return false;
  }
  return false;
}

// 8oDWcg: craft the missing furnace at camp even when the pickaxe still needs more stone.
async function craftCampFurnace(action, craft, table, inventory) {
  if (count(inventory, FURNACE) || count(inventory, COBBLESTONE) < 8 || !await openWorkbench(action, table)) return false;
  try {
    await craft(FURNACE, 1);
    return true;
  } finally {
    await action('stop', { closeScreen: true });
  }
}

// 8GmanN: aim only at blocks with a face the player can see. The camp pit had 136 stone
// cells in reach and 5 visible faces, and sweeping them all took 40 standing seconds.
const BLOCKS_SIGHT = /:(?:stone|dirt|grass_block|cobblestone|deepslate|granite|diorite|andesite|gravel|sand|\w+_ore|\w+_log|\w+_planks)$/;
function faceInSight(blocks, pos, eye) {
  return pos.some((low, axis) => [-1, 1].some(side => (eye[axis] - low - (side > 0 ? 1 : 0)) * side > 0
    && !BLOCKS_SIGHT.test(blocks.get(String(pos.map((value, i) => i === axis ? value + side : value))) ?? '')));
}

export async function prepareCamp(action, craft, table, bed, prepareStoneKit) {
  const checked = new Set();
  const wanted = /:(?:stone|coal_ore|\w+_log)$/;
  let madeFurnace = false;
  for (let job = 0; job < 30; job++) {
    const player = await action('observe') ?? await action('observe');
    if (!player) return;
    if (player.timeOfDay >= CAMP_WORK_END || player.timeOfDay < 0 || player.health < 12) break;
    const inventory = await action('get_inventory');
    const pickaxe = inventory.slots.find(stack => stack.id === PICKAXE);
    // xml42S: once the next kit is covered, leave the remaining daylight for stone work.
    const { wood, planksNeeded } = quarryCraftingSupplies(inventory);
    // 65t5M3: look away from camp fixtures to eat and continue only after a verified bite.
    if (player.food < 18 && count(inventory, MUTTON) > 1 && await eatExpeditionMeal(action, player, MUTTON)) {
      continue;
    }
    if (!prepareStoneKit) break;
    if (!madeFurnace && await craftCampFurnace(action, craft, table, inventory)) {
      madeFurnace = true;
      continue;
    }
    const origin = feet(player);
    const { cells } = await action('get_blocks', { center: origin, size: [9, 7, 9], format: 'json' });
    const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
    const eye = [player.position.x, player.position.y + 1.62, player.position.z];
    const nearby = cells.map(({ x, y, z, b }) => ({
      b, pos: [x, y, z],
      reach: Math.hypot(x + 0.5 - player.position.x, y + 0.5 - player.position.y - 1.62, z + 0.5 - player.position.z),
    })).filter(({ b, pos, reach }) => wanted.test(b) && reach <= 4.25 && !checked.has(pos.join(','))
      && faceInSight(blocks, pos, eye)
      // The bed head and foot need their supporting blocks at night.
      && (pos[1] >= bed[1] || Math.max(Math.abs(pos[0] - bed[0]), Math.abs(pos[2] - bed[2])) > 2)
      && (b.endsWith('_log') ? wood < planksNeeded
        : pickaxe && pickaxe.maxDamage - (pickaxe.damage ?? 0) > 4 && !madeFurnace))
      .sort((a, b) => a.reach - b.reach);
    let gathered = false;
    for (const target of nearby.slice(0, 8)) {
      checked.add(target.pos.join(','));
      await action('look', { at: target.pos });
      await setTimeout(70);
      if ((await action('observe')).crosshair?.pos?.join(',') !== target.pos.join(',')) continue;
      if (target.b.endsWith('_log')) await equipCarriedTool(action, inventory, 'axe');
      else await hold(action, PICKAXE);
      const broken = await action('break_block', { pos: target.pos, maxTicks: 95 });
      if (!broken?.broken) continue;
      const { entities } = await action('get_entities', { type: 'item', radius: 5 });
      for (const item of entities.filter(drop => /:(?:cobblestone|coal|\w+_log)$/.test(drop.item?.id)
          && Math.hypot(drop.pos[0] - bed[0] - 0.5, drop.pos[2] - bed[2] - 0.5) < 3.2
          && Math.abs(drop.pos[1] - bed[1]) <= 1)) {
        await action('go_to', { entityId: item.id, stopDistance: 0.3, maxTicks: 40 });
      }
      gathered = true;
      break;
    }
    if (!gathered && nearby.length <= 8) break;
  }
  await action('go_to', { pos: bed, stopDistance: 1.6, maxTicks: 55 });
}

export async function observeAfterLanding(action, player) {
  player ??= await action('observe');
  // eykIeY: allow a full landing before skipping camp work. A bed bounce took 20 ticks.
  for (let check = 0; check < 10 && player?.inWorld && !player.dead && !player.inWater && !player.onGround; check++) {
    await setTimeout(125);
    player = await action('observe');
  }
  return player;
}

function campCookingPlan(supplies, timeOfDay) {
  // DmaFZQ: keep one raw portion for Mushroom and size the fuel to the spare portions.
  const batch = Math.min(2, count(supplies, MUTTON) - 1);
  const fuel = campCookingFuel(supplies.slots, batch);
  const log = supplies.slots.find(stack => stack.id.endsWith('_log'));
  // QocMey: Cook if the batch, furnace setup and pack-up fit before dusk.
  const cookingTicks = FIELD_CAMP_WORK_END - timeOfDay - CAMP_FURNACE_HANDLING_TICKS;
  const daylightMeals = Math.floor(cookingTicks / FURNACE_COOK_TICKS);
  return { batch, fuel, log, daylightMeals, shortOnFuel: (fuel?.meals ?? 0) < batch };
}

// ZSfwtp: while dinner cooks, turn a spare log into fuel if the next batch would come up short.
export function spareCookingFuel(stock, readyAt) {
  if (!stock?.slots || !count(stock, STONE_PICKAXE) || carriedWoodInPlanks(stock) < 8) return;
  const { batch, log, daylightMeals, shortOnFuel } = campCookingPlan(stock, readyAt);
  if (shortOnFuel && log && batch <= daylightMeals) return { item: planksFromWood(log.id), count: 4 };
}

async function cookAtCamp(action, craft, { morningBed, readyFuelOnly = false } = {}) {
  const player = await observeAfterLanding(action);
  // 7wheaF: a furnace menu can keep the player exposed to a nearby pursuer.
  if (!safeCampCooking(player)) return;
  const supplies = await action('get_inventory');
  const { batch, fuel, log, daylightMeals, shortOnFuel } = campCookingPlan(supplies, player.timeOfDay);
  if (batch < 1 || !count(supplies, STONE_PICKAXE) || !count(supplies, FURNACE)) return;
  // f9WaGq: short on fuel with daylight to spare, take one nearby log before setting out the furnace.
  if (morningBed && !log && shortOnFuel && player.timeOfDay < CAMP_DEPARTURE_CUTOFF
      && !player.raining && safeCompanionWait(player) && withinBedReach(player, morningBed)) {
    await harvestReachableLog(action, morningBed, undefined, { attempts: 1, detours: 0 });
    const here = await observeAfterLanding(action);
    if (!safeCompanionWait(here)) return;
    if (!withinBedReach(here, morningBed)) {
      await action('go_to', { pos: morningBed, stopDistance: 1.6, maxTicks: 55 });
      const back = await observeAfterLanding(action);
      if (!safeCompanionWait(back) || !withinBedReach(back, morningBed)) return;
    }
    return cookAtCamp(action, craft);
  }
  const makePlanks = !readyFuelOnly && shortOnFuel && log;
  const meals = makePlanks ? batch : (fuel?.meals ?? 0);
  if (!meals || !(meals <= daylightMeals)) return;
  if (makePlanks) {
    await craft(planksFromWood(log.id), 4);
  }
  const furnace = await placeBeside(action, FURNACE, { required: false });
  if (!furnace) {
    // GLjByp: keep the furnace packed and finish setting up camp when dinner has no usable spot.
    assert.ok(count(await action('get_inventory'), FURNACE), 'Could not retain the camp furnace after attempting placement');
    return;
  }
  // ICKf4A: finish the placement hop before deciding whether it's safe to use or pack the furnace.
  const canContinue = async () => safeCampCooking(await observeAfterLanding(action));
  try {
    if (await canContinue() && await openFurnace(action, furnace, canContinue)) {
      await cookExpeditionMutton(action, furnace, daylightMeals);
    }
  } finally {
    await action('stop', { closeScreen: true });
    if (await canContinue()) {
      await hold(action, STONE_PICKAXE);
      // 9kz1xy: a furnace walled into a pit (blocked sightline) costs 8 cobblestone. Leave it
      // behind and carry on with camp instead of ending the run; the stone kit can craft another.
      await recoverPlacedFurnace(action, furnace);
    }
  }
  return true;
}

function canMakeCampKitchen(stock) {
  // Leave the five durability the quarry keeps in reserve.
  if (!stock.slots.some(stack => stack.id === PICKAXE && durability(stack) > 8 + 3 + 5)) return false;
  // F63KDn: two planks make four sticks. Two go into the pick and two can cook a meal.
  const sticks = 'minecraft:stick';
  if (count(stock, sticks) < 2) return carriedWoodInPlanks(stock) >= 2;
  const fuel = stock.slots.map(stack => stack.id === sticks ? { ...stack, count: stack.count - 2 } : stack);
  return Boolean(campCookingFuel(fuel)) || stock.slots.some(stack => stack.id.endsWith('_log'));
}

async function provisionCampBeforeSleep(action, craft, camp, prepareStoneKit, housePlanks) {
  const { bed, table } = camp;
  const triedAnimals = new Set();
  const dogMeals = 5;
  let stocked = false;
  for (let job = 0; job < 24; job++) {
    const player = await observeAfterLanding(action);
    if (!player?.inWorld || player.dead || player.inWater || !player.onGround
        || player.timeOfDay >= 10_300 || player.health < 14) break;
    const inventory = await action('get_inventory');
    if (count(inventory, FIELD_GUIDE)) return;
    const rawMeals = count(inventory, MUTTON);
    // GqAzXB: use the same daylight departure cutoff for cooking as for other camp errands
    // before adoption. Keep Mushroom's first portion and stay close to the bed.
    if (!prepareStoneKit && dogMealCount(inventory) >= 2) {
      if (rawMeals > 1 && !count(inventory, 'minecraft:cooked_mutton') && safeCompanionWait(player)
          && !player.raining && player.timeOfDay < CAMP_DEPARTURE_CUTOFF) {
        if (table && canMakeCampKitchen(inventory)) await earnStoneKit(action, craft, camp, { beforeNight: true });
        await cookAtCamp(action, craft, { morningBed: bed });
      }
      return;
    }
    stocked = rawMeals >= dogMeals && count(inventory, 'minecraft:cooked_mutton') >= 2
      && count(inventory, STONE_PICKAXE) > 0 && count(inventory, FURNACE) > 0;
    // dfQkuw: use safe daylight to gather the planned house's timber beyond the ordinary camp reserve.
    const timber = carriedWoodInPlanks(inventory);
    const needsHouseWood = prepareStoneKit && timber < housePlanks && safeCompanionWait(player);
    if (stocked && !needsHouseWood) break;
    if (rawMeals < dogMeals) {
      const { entities } = await action('get_entities', { type: 'sheep', radius: 8, max: 12 });
      const sheep = entities.find(entity => canYieldDrops(entity) && entity.distance <= 6 && !triedAnimals.has(entity.id)
        && Math.hypot(...entity.pos.map((coordinate, axis) => coordinate - bed[axis])) <= 8);
      if (sheep) {
        triedAnimals.add(sheep.id);
        await hunt(action, sheep, item => item === MUTTON);
        continue;
      }
    }
    if (!prepareStoneKit) break;
    if (timber >= 32 && !needsHouseWood) break;
    // KzdSPL: once the stone kit is paid for, make an affordable axe before cutting more camp timber.
    const axe = craft && count(inventory, STONE_PICKAXE) && count(inventory, FURNACE)
      && safeCompanionWait(player) && campAxe(inventory);
    if (axe && await openNearbyExpeditionTable(action)) {
      await finishCampUpgrade(action, craft, axe);
    }
    if (!await harvestReachableLog(action, bed, undefined, { optional: true })) break;
  }
  if (prepareStoneKit && !stocked) await cookAtCamp(action, craft);
}

async function clearFeedingObstruction(action, pos, owner, dog) {
  const [x, y, z] = feet(owner);
  if (y > pos[1] || y + 1 < pos[1] || pos[1] < Math.floor(dog.pos[1])
      || (x === pos[0] && z === pos[2]) || owner.threats?.some(threat => threat.distance < 6)) return false;
  const surroundings = await action('get_blocks', { center: pos, size: [3, 5, 3], format: 'json' });
  return Boolean(surroundings && !surroundings.stats?.unloadedChunks
    && !surroundings.cells.some(cell => /:(?:water|lava|gravel|sand|powder_snow|fire)$/.test(cell.b))
    && (await breakVisible(action, pos))?.broken);
}

async function tryDownhillFeedingStep(action, player, dog, rejectedSteps) {
  const canDescend = owner => owner?.inWorld && owner.onGround && !owner.dead && !owner.inWater && !owner.onFire
    && owner.health >= 12 && !owner.threats?.some(threat => threat.distance <= 9);
  const drop = player ? player.position.y - dog.pos[1] : 0;
  if (!canDescend(player) || drop < 0.75) return false;

  const start = feet(player);
  const [x, y, z] = start;
  const survey = await action('get_blocks', { center: start, size: [5, 9, 5], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks || !survey.cells.some(cell =>
    cell.x === x && cell.y === y - 1 && cell.z === z && hasDrySupport(cell.b))) return false;

  const drops = drop >= 1.75 ? [2, 1] : [1];
  const landings = drops.flatMap(stepDrop => [
    [x - 1, y - stepDrop, z], [x + 1, y - stepDrop, z],
    [x, y - stepDrop, z - 1], [x, y - stepDrop, z + 1],
  ]);
  const landing = landings.find(spot => {
    const [tx, ty, tz] = spot;
    // Foot distance can be within range while the ray from the player's eyes still misses.
    const reach = Math.hypot(tx + 0.5 - dog.pos[0], ty + 1.62 - (dog.pos[1] + 0.45), tz + 0.5 - dog.pos[2]);
    return reach < 2.8 && String(dryWaypoint(survey.cells, start, [], undefined,
      'elevation', rejectedSteps, undefined, [spot], { allowTwoBlockDrop: y - ty >= 2, survey })) === String(spot);
  });
  if (!landing) return false;

  rejectedSteps.add(dryStepKey(start, landing));
  await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 28 });
  if (await settleOnDryStep(action, landing, setTimeout, true, 12)) return true;

  const current = await action('observe');
  if (canDescend(current) && String(feet(current)) === String(start)) {
    const dx = landing[0] + 0.5 - current.position.x;
    const dz = landing[2] + 0.5 - current.position.z;
    if (Math.hypot(dx, dz) <= 1.05) {
      await action('move', { forward: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 5 });
      await settleOnDryStep(action, landing, setTimeout, true, 12);
    }
  }
  return true; // Feeding must re-observe after attempting to move, even if the step stalled.
}

async function readFeedingInventory(action) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const inventory = await action('get_inventory');
    if (Array.isArray(inventory?.slots)) return inventory;
    if (attempt < 2) await setTimeout(250);
  }
  throw new Error('Could not verify inventory during the feeding attempt');
}

export async function feedAdoptedDog(action, uuid, bed, attempts = 120,
    { inPlace = false, firstMeal = false, regroupTrail } = {}) {
  let startingStock = await readFeedingInventory(action);
  // lqN2Jl: if we woke without breakfast, look for it together once outside the shelter.
  if (firstMeal && !inPlace && !dogMealCount(startingStock)) {
    if (!await forageExpeditionMeal(action, { companionUuid: uuid })) return false;
    startingStock = await readFeedingInventory(action);
  }
  let offered = DOG_FOOD.find(item => count(startingStock, item));
  if (!offered) return false;
  if (regroupTrail && !inPlace) {
    const player = await action('observe');
    if (!player?.onGround || player.inWater || player.health < 8) return false;
    const nearby = await action('get_entities', { type: DOG, radius: 32 });
    const dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
    if (!dog || (dog.distance <= 6 && Math.abs(dog.pos[1] - player.position.y) <= 3)) return false;
    await regroupExpeditionCompanion(action, uuid, dog.pos, regroupTrail);
    const arrived = await action('observe');
    if (!arrived?.inWorld || arrived.dead) return false;
    bed = feet(arrived);
    startingStock = await readFeedingInventory(action);
    offered = DOG_FOOD.find(item => count(startingStock, item));
    if (!offered) return false;
  }
  let offering = startingStock.mainHand?.id === offered;
  const visited = [];
  const rejectedSteps = new Set();
  const approachVisits = new Map();
  let clearedObstacles = 0;
  let closeIns = 0;
  let closeMisses = 0;
  let previousDistance = Infinity;
  // z8kHnD: keep the same driver while rechecking a close offer after a miss.
  const mealReason = 'finish and verify Mushroom’s meal';
  const recheck = (...args) => withControllerWheel(mealReason, () => action(...args));
  let retryingMeal = false;
  let climbedToDog = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const check = retryingMeal ? recheck : action;
    retryingMeal = false;
    let player = await check('observe');
    if (!player || player.dead) return false;
    if (inPlace && (!player.onGround || player.inWater || player.threats?.some(threat => threat.distance < 7))) return false;
    if (!inPlace && await retreatFromNearbyMob(action, player, visited, rejectedSteps)) continue;
    if (player.health < 8 || player.threats?.some(threat => threat.distance <= 3)) return false;
    // Keep the shield or sword ready through the danger check and any retreat.
    if (!offering) {
      await hold(action, offered);
      offering = true;
    }
    const observed = await check('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
    const dog = observed?.entities.find(entity => entity.uuid === uuid && entity.health !== 0);
    if (dog?.distance <= 4.4) {
      // Finish and confirm a meal before giving up the controls (lUCyo8: the watcher spent a second mutton).
      const { meal, aimed, fed } = await withControllerWheel(mealReason, async () => {
        const inventory = await readFeedingInventory(action);
        const meal = DOG_FOOD.find(item => count(inventory, item));
        if (!meal) return { fed: false };
        const mealCount = count(inventory, meal);
        if (inventory.mainHand?.id !== meal) await hold(action, meal);
        const aimed = await aimAtEntity(action, dog.id);
        if (aimed?.crosshair?.id !== dog.id) {
          // oz4ed2: Mushroom trotted up to 0.9 blocks, the ray went past him, and he wandered off again before the
          // owner chased him across the camp. A player with a dog at their feet steps back so he is in view.
          if (!inPlace && dog.distance < 1.5 && aimed?.crosshair?.id !== dog.id) {
            // oYZsdo: a crafting table sat between owner and dog; stepping back 0.4 blocks and walking to the same
            // tile repeated for 2.5 minutes. After one miss a player steps around the block, alternating sides.
            closeMisses++;
            if (closeMisses % 2 === 1) await action('move', { back: true, yaw: aimed.yaw, ticks: 4 });
            else await action('move', { forward: true, yaw: aimed.yaw + (closeMisses % 4 === 2 ? 90 : -90), ticks: 6 });
          }
          return { meal, aimed };
        }
        const interaction = await action('interact_entity', { entityId: dog.id });
        await setTimeout(350);
        const remaining = count(await readFeedingInventory(action), meal);
        if (remaining !== mealCount - 1) {
          assert.equal(remaining, mealCount, 'A single feeding changed the raw meal count unexpectedly');
          return { meal, aimed };
        }
        if (interaction?.success) return { fed: true };
        // A missing bridge reply can arrive after the interaction took effect.
        // Check the original dog before spending another meal.
        const updated = await action('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
        const original = updated?.entities.find(entity => entity.uuid === uuid);
        return { fed: Number.isFinite(dog.health) && original?.health > dog.health };
      });
      if (fed !== undefined) return fed;
      retryingMeal = true;
      const hit = aimed?.crosshair;
      if (!inPlace && (hit?.type === 'miss' || (hit?.type === 'block' && aimed.position.y - dog.pos[1] >= 0.75))
          && attempt + 1 < attempts && await tryDownhillFeedingStep(action, aimed, dog, rejectedSteps)) {
        continue;
      }
      const canClear = !inPlace && clearedObstacles < 6 && possibleCompanionObstruction(aimed, dog.pos);
      if (canClear && SOFT_VEGETATION.test(hit.block)
          && !aimed.threats?.some(threat => threat.distance < 6)) {
        const [x, y, z] = hit.pos;
        const supports = ([px, py, pz]) => x === Math.floor(px) && y === Math.floor(py) - 1 && z === Math.floor(pz);
        if (!supports(dog.pos) && !supports(feet(aimed)) && (await breakVisible(action, hit.pos))?.broken) {
          clearedObstacles++;
          await hold(action, meal);
          continue;
        }
      }
      if (canClear && FEEDING_OBSTRUCTION.test(hit.block) && aimed.onGround && !aimed.inWater
          && await clearFeedingObstruction(action, hit.pos, aimed, dog)) {
        clearedObstacles++;
        await hold(action, meal);
        continue;
      }
    }
    // CkUzG2: the player dug down a shaft after a rabbit while Mushroom waited four blocks above on the surface, and
    // paced the bottom for two minutes (the dog stood just outside the camp radius, so no approach ran). A player whose
    // dog is well above them climbs back out to him; regrouping already knows how to leave a pit.
    if (!inPlace && !climbedToDog && attempt >= 3 && dog && dog.pos[1] - player.position.y >= 2.5 && dog.distance <= 12) {
      climbedToDog = true;
      await regroupExpeditionCompanion(action, uuid, dog.pos, visited.slice(-8)).catch(() => undefined);
      continue;
    }
    if (inPlace) {
      // GPbxiS: give a visible dog time to turn back toward the food.
      if (!dog) return false;
      if (attempt + 1 < attempts) await setTimeout(350);
      continue;
    }
    // Holding meat can interrupt barking at a peaceful mob. Let the dog
    // return on his own while the offer is fresh or he is coming closer.
    const returning = dog && (RECALL_FOOD.includes(offered) || offered === 'minecraft:rotten_flesh')
      && (attempt < 6 || dog.distance < previousDistance - 0.25);
    previousDistance = dog?.distance ?? Infinity;
    if (player && !returning && attempt % 2 === 1) {
      const tile = feet(player);
      const fromCamp = Math.hypot(tile[0] - bed[0], tile[1] - bed[1], tile[2] - bed[2]);
      visited.push(tile);
      const nearCamp = dog && Math.hypot(...dog.pos.map((axis, index) => axis - bed[index])) <= FEEDING_SEARCH_RADIUS;
      if (nearCamp && fromCamp < FEEDING_SEARCH_RADIUS) {
        const vertical = Math.abs(dog.pos[1] - player.position.y);
        const feedingDistance = 2.2;
        const tileKey = tile.join(',');
        const tileCount = (approachVisits.get(tileKey) ?? 0) + 1;
        approachVisits.set(tileKey, tileCount);
        // An approach that is already within its stopping distance or repeating the same
        // zero-interaction rim cells cannot change the sightline (#358).
        if (dog.distance > feedingDistance && dog.distance <= 12 && vertical <= 1.25 && tileCount <= 2) {
          const approach = await action('go_to', { entityId: dog.id, stopDistance: feedingDistance, maxTicks: 45 });
          const after = await action('observe');
          if (!after?.inWorld || after.dead) return false;
          const afterTile = feet(after);
          const afterKey = afterTile.join(',');
          const cycled = (approachVisits.get(afterKey) ?? 0) >= 2;
          if (!cycled && approach?.arrived && approach.ticks !== 0) {
            approachVisits.set(afterKey, (approachVisits.get(afterKey) ?? 0) + 1);
            continue;
          }
          // A timeout can still move the player several blocks. Plan any
          // detour from there and let the next observation check for a meal.
          if (!cycled && afterKey !== tileKey) {
            approachVisits.set(afterKey, (approachVisits.get(afterKey) ?? 0) + 1);
            continue;
          }
          if (cycled) rejectedSteps.add(dryStepKey(tile, afterTile));
          player = after;
          const obstruction = approach?.reason?.match(/blocked by (minecraft:\w+) at (-?\d+),(-?\d+),(-?\d+)/);
          if (obstruction && FEEDING_OBSTRUCTION.test(obstruction[1]) && clearedObstacles < 6) {
            const pos = obstruction.slice(2).map(Number);
            const distanceFromDog = Math.hypot(...pos.map((coordinate, axis) => coordinate + 0.5 - dog.pos[axis]));
            if (distanceFromDog > 2 && await clearFeedingObstruction(action, pos, player, dog)) {
              clearedObstacles++;
              await hold(action, offered);
              continue;
            }
          }
        }
        // AJgsfv: Mushroom stood three blocks away behind a hut wall; go_to stopped at 2.2 blocks of straight-line
        // distance with zero ticks and the ray hit the wall for three minutes. A player walks up to the dog, so
        // close in to arm's length and let the route go round the wall (door) instead of pacing the near side.
        if (attempt >= 8 && dog.distance <= 3.5 && vertical <= 1.25 && closeIns < 3 && !(player.position.y - dog.pos[1] >= 1.75)) {
          closeIns++;
          await action('go_to', { entityId: dog.id, stopDistance: 1, maxTicks: 90 });
          const near = await action('observe');
          if (!near?.inWorld || near.dead) return false;
          continue;
        }
        // AIL60F: walk down to Mushroom instead of pacing the rim above him.
        const downhill = player.position.y - dog.pos[1] >= 1.75 && safeCompanionWait(player);
        await stepOut(action, player, visited, dog.pos, vertical >= 0.75 ? 'elevation' : undefined, rejectedSteps,
          undefined, undefined, 90, { allowTwoBlockDrop: downhill, checkDropExit: downhill, longDryRoute: downhill });
      } else if (fromCamp > 3) {
        await stepOut(action, player, visited, bed, false, rejectedSteps);
      }
    }
    await setTimeout(550);
  }
  return false;
}

function forageAttempts() {
  return { drops: new Set(), leaves: new Set(), blocks: new Set(), hunts: new Map(), swims: [], fenceUsed: false };
}

async function openForageFence(action, player, target, reason, attempts) {
  if (attempts.fenceUsed || player.inWater) return false;
  const blocked = reason?.match(/blocked by (minecraft:\w+_fence) at (-?\d+),(-?\d+),(-?\d+)/);
  const hit = blocked ? { block: blocked[1], pos: blocked.slice(2).map(Number) } : player.crosshair;
  if (!target.item && (!hit?.pos || !WOODEN_FENCE.test(hit.block ?? ''))) return false;
  // The native walker can report the collision before its jump has landed.
  for (let wait = 0; !player.onGround && wait < 6; wait++) {
    await setTimeout(125);
    player = await action('observe');
    if (!player?.inWorld || player.dead || player.health < 8 || player.inWater) return false;
  }
  if (!player.onGround) return false;
  const here = feet(player);
  // 7v9wmN: a jump can time out looking over the post while the player's feet are against it.
  const [x, y, z] = target.item && !blocked ? here : hit.pos;
  if (Math.abs(x - here[0]) + Math.abs(z - here[2]) > 1 || y < here[1] || y > here[1] + 1) return false;
  const landing = [x, here[1], z];
  if (target.item && Math.hypot(x + 0.5 - target.pos[0], z + 0.5 - target.pos[2])
      >= Math.hypot(player.position.x - target.pos[0], player.position.z - target.pos[2])) return false;
  const volume = await action('get_blocks', { center: landing, size: [5, 5, 5], format: 'json' });
  if (!volume || volume.stats?.unloadedChunks) return false;
  const fence = volume.cells.filter(cell => cell.x === x && cell.z === z
    && (cell.y === here[1] || cell.y === here[1] + 1) && WOODEN_FENCE.test(cell.b));
  if (!fence.some(cell => cell.y === y)) return false;
  const opened = volume.cells.filter(cell => !fence.includes(cell));
  if (!quarryLandingIsClear(opened, landing)) return false;
  if (String(here) !== String(landing)
      && String(dryWaypoint(opened, here, [], target.pos, 'surface', new Set(), undefined, [landing])) !== String(landing)) return false;
  const next = dryWaypoint(opened, landing, [], target.pos, 'surface');
  const distanceToTarget = point => Math.hypot(...point.map((axis, i) => axis + 0.5 - target.pos[i]));
  if (!next || distanceToTarget(next) >= distanceToTarget(landing)) return false;

  attempts.fenceUsed = true;
  for (const post of fence.sort((first, second) => second.y - first.y)) {
    if (!(await breakVisible(action, [post.x, post.y, post.z], undefined, { expectedBlock: post.b }))?.broken) return false;
  }
  return true;
}

/** Permit close food recovery while injured, with time and room to retreat. */
export function canRecoverDaylightFood(player) {
  return player?.inWorld && !player.dead && player.dimension === 'minecraft:overworld'
    && player.onGround && !player.inWater && !player.onFire && !player.screen
    // QPnnrX: if healthy enough to scout, take nearby food on safe ground before walking farther.
    && hasScoutingHealth(player) && player.food <= 16 && player.timeOfDay >= 0 && player.timeOfDay < 9_800
    && !player.threats?.some(threat => threat.distance <= 12);
}

async function gatherDaylightFood(action, attempted = new Set()) {
  const initial = await action('observe');
  if (!canRecoverDaylightFood(initial)) return false;
  const origin = feet(initial);
  const nearAndSafe = player => canRecoverDaylightFood(player)
    && Math.hypot(...feet(player).map((axis, index) => axis - origin[index])) <= 5;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (expeditionPlayerMeal(await action('get_inventory'))) return true;
    const player = await action('observe');
    if (!nearAndSafe(player)) return false;
    const drops = await action('get_entities', { type: 'item', radius: 5 });
    const item = drops?.entities?.find(entity => PLAYER_FOOD.includes(entity.item?.id)
      && !attempted.has(entity.id) && Math.abs(entity.pos[1] - player.position.y) <= 1
      && Math.hypot(...entity.pos.map((axis, index) => axis - origin[index])) <= 5);
    if (item) {
      attempted.add(item.id);
      await collectItemOnFoot(action, item, undefined, 22, { safeToCollect: nearAndSafe });
    } else if (!await forageBlocks(action, player, [], new Set(), attempted, {
      stayNearby: async () => nearAndSafe(await action('observe')), safeToHarvest: nearAndSafe,
    })) break;
  }
  return Boolean(expeditionPlayerMeal(await action('get_inventory')));
}

function atShelterEntrance(player, [x, y, z]) {
  const feetAt = feet(player);
  return feetAt[0] === x && feetAt[2] === z && Math.abs(player.position.y - y) <= 0.125;
}

const ROOT_CROPS = new Set(['minecraft:carrots', 'minecraft:potatoes']);

async function forageBlocks(action, player, visited, rejectedSteps, attempted,
  { stayNearby, keepCompanion, shelterEntrance, hayForFood, safeChest, safeToHarvest = safeCompanionWait, withinReach }) {
  if (player.dimension !== 'minecraft:overworld' || !safeToHarvest(player)) return false;
  const here = feet(player);
  const width = shelterEntrance ? 2 * SHELTER_PROVISION_RADIUS + 1 : 25;
  const volume = withinReach ?? await action('get_blocks', { center: here, size: [width, 11, width], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const targets = volume.cells.filter(({ b, x, y, z }) => b === 'minecraft:sweet_berry_bush'
    // Even a young carrot or potato plant drops an edible root. Young beets drop only seeds.
    || ROOT_CROPS.has(b)
    || b === 'minecraft:chest' && shelterEntrance && safeChest?.([x, y, z])
    || (b === 'minecraft:melon' || hayForFood && b === HAY_BALE) && (x !== here[0] || z !== here[2] || y !== here[1] - 1))
    .map(({ x, y, z, b }) => ({
      cell: { x, y, z, b },
      pos: [x, y, z], distance: Math.hypot(x + 0.5 - player.position.x, y - player.position.y, z + 0.5 - player.position.z),
    }))
    .filter(({ pos, distance }) => !attempted.has(String(pos)) && (shelterEntrance
      ? nearShelter(pos, shelterEntrance)
      : distance <= (stayNearby || withinReach ? 4 : 12)))
    .sort((a, b) => Number(a.cell.b === 'minecraft:chest') - Number(b.cell.b === 'minecraft:chest') || a.distance - b.distance);
  for (const target of targets) {
    // kX14Hq: check the next house for a meal before wandering away from the village.
    const chest = target.cell.b === 'minecraft:chest';
    const site = chest ? chestDoor(volume.cells, target.pos) : undefined;
    if (chest && (!site || String(site.entrance) === String(shelterEntrance)
        || ![site.entrance, site.inside].every(pos =>
      nearShelter(pos, shelterEntrance) && safeChest(pos)))) continue;
    if (site ? !atShelterEntrance(player, site.entrance) : target.distance > 4) {
      visited.push(here);
      const stayNear = shelterEntrance && { pos: shelterEntrance, distance: SHELTER_PROVISION_RADIUS };
      if (await stepOut(action, player, visited, site?.entrance ?? target.pos, 'surface', rejectedSteps,
        undefined, undefined, 22, { volume, stayNear })) return true;
      attempted.add(String(target.pos));
      return false;
    }
    attempted.add(String(target.pos));
    const canContinue = stayNearby ?? keepCompanion;
    if (canContinue && !await canContinue()) return false;
    if (site) return checkShelterChest(action, site, [target.cell]);
    await action('look', ROOT_CROPS.has(target.cell.b) ? lowBlockAim(player.position, target.pos) : { at: target.pos });
    const aimed = await action('observe');
    if (!safeToHarvest(aimed) || String(aimed.crosshair?.pos) !== String(target.pos)
        || aimed.crosshair.block !== target.cell.b) return false;
    if (target.cell.b === 'minecraft:sweet_berry_bush') return (await action('interact_block', { pos: target.pos }))?.success === true;
    return (await action('break_block', { pos: target.pos, maxTicks: 45 }))?.broken === true;
  }
  return false;
}

// DKPB4d: take a fish within sword reach from the bank. Leave the ice under both of us intact.
async function fishFromBank(action, fish) {
  let aimed = await aimAtEntity(action, fish.id);
  if (!safeCompanionWait(aimed)) return;
  const hit = aimed.crosshair;
  if (hit?.block === 'minecraft:ice' && hit.pos) {
    const [x, y, z] = hit.pos;
    if (y !== Math.floor(aimed.position.y) - 1 || touchesFeet(aimed.position, x, z)) return;
    const dogs = await action('get_entities', { type: DOG, radius: 8 });
    if (!dogs || dogs.entities.some(dog => touchesFeet({ x: dog.pos[0], z: dog.pos[2] }, x, z))) return;
    if (!(await action('break_block', { pos: hit.pos, maxTicks: 30 }))?.broken) return;
  } else if (hit?.id !== fish.id) return;
  const stock = await action('get_inventory');
  const sword = SWORDS.find(item => count(stock, item));
  if (sword) await hold(action, sword);
  aimed = await aimAtEntity(action, fish.id);
  if (safeCompanionWait(aimed) && aimed.crosshair?.id === fish.id) {
    await action('attack_entity', { entityId: fish.id });
  }
}

const FORAGE_WALK_TICKS = 90;

async function seekExpeditionFood(action, player, visited, rejectedSteps, attempts, toward, sighting,
  { stayNearby, keepCompanion, shelterEntrance, hayForFood, explorationSector } = {}) {
  const nearby = await action('get_entities', { radius: 32, max: 96 });
  const hostiles = (nearby?.entities ?? []).filter(entity => entity.hostile);
  const safeAround = position => !hostiles.some(threat => Math.hypot(...threat.pos.map((axis, index) =>
    axis - position[index])) < 8);
  const heightGap = entity => entity.pos[1] - player.position.y;
  // FqWpoJ: keep approaching visible food inside camp through a dip in the ground.
  const inForageRange = entity => !stayNearby || (shelterEntrance
    ? nearShelter(entity.pos, shelterEntrance) : entity.distance <= 6 && Math.abs(heightGap(entity)) < 3);
  const isMeal = entity => !attempts.drops.has(entity.id)
    && inForageRange(entity) && (!shelterEntrance || safeAround(entity.pos))
    && (DOG_FOOD.includes(entity.item?.id) || hayForFood && entity.item?.id === HAY_BALE);
  const mealDrops = nearby?.entities.filter(isMeal);
  const drop = mealDrops?.find(entity => entity.distance < (stayNearby ? 6 : 12) && Math.abs(heightGap(entity)) < 3);
  if (drop) {
    const walk = await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: keepCompanion ? 22 : 50 });
    // BQsJ9w: clear leaves blocking a meal pickup, then check for the drop again on the next scan.
    if (!walk?.arrived && /^blocked by minecraft:\w+_leaves /.test(walk?.reason)
        && safeCompanionWait(await action('observe'))
        && await clearPickupLeaves(action, walk, attempts.leaves)) return;
    const closer = walk?.position
      && Math.hypot(...walk.position.map((axis, index) => axis - drop.pos[index])) + 0.6 < drop.distance;
    if (!walk?.arrived && (stayNearby || !closer) && !attempts.fenceUsed
        && /^(?:timed out|blocked by minecraft:\w+_fence )/.test(walk?.reason)) {
      const landed = await observeAfterLanding(action);
      if (safeCompanionWait(landed) && (!stayNearby || await stayNearby())) {
        const items = await action('get_entities', { type: 'item', radius: 6 });
        const meal = items?.entities.find(item => item.id === drop.id && isMeal(item));
        if (meal && await openForageFence(action, landed, meal, walk.reason, attempts)) return;
      }
    }
    if (stayNearby || walk?.arrived || !closer) attempts.drops.add(drop.id);
    // Inspect inventory and footing again after the walk. The item can be
    // picked up before arrival is reported, and Mushroom may have fallen behind.
    return;
  }
  // MEZG73: either scan can show breakfast. Keep the full hostile clearance inside the observed radius.
  const daylightMeal = (drops, radius) => (!stayNearby || shelterEntrance) && player.timeOfDay < 10_500
    && drops?.find(entity => entity.distance <= radius - 8 && Math.abs(heightGap(entity)) <= 8 && safeAround(entity.pos));
  let looseMeal = daylightMeal(mealDrops, 32);
  const reachableAnimal = entities => entities?.filter(entity =>
    canYieldDrops(entity) && (BACKUP_MEAT[entity.type] || entity.type === 'minecraft:sheep')
    && heightGap(entity) >= -22 && heightGap(entity) <= 9
    && inForageRange(entity)
    && safeAround(entity.pos) && !(attempts.hunts.get(entity.id) ?? []).some(position =>
      Math.hypot(...position.map((axis, index) => axis - entity.pos[index])) < 5))
    .sort((a, b) => compareLivestockApproach(a, b, player.position.y))[0];
  let animal = reachableAnimal(nearby?.entities);
  const untriedFish = entity => RAW_FISH.includes(entity.type) && inForageRange(entity) && !attempts.hunts.has(entity.id);
  if (!looseMeal && !animal && safeCompanionWait(player)) {
    const fish = nearby?.entities.find(entity => untriedFish(entity) && entity.distance <= 3 && safeAround(entity.pos));
    if (fish) {
      attempts.hunts.set(fish.id, [fish.pos]);
      await fishFromBank(action, fish);
      return;
    }
  }
  // VHExB2: finish gathering nearby crops when we can turn hay into bread at camp.
  if (!looseMeal && (hayForFood || !animal) && await forageBlocks(action, player, visited, rejectedSteps, attempts.blocks,
    { stayNearby, keepCompanion, shelterEntrance, hayForFood, safeChest: animal ? undefined : safeAround })) return;
  if (!stayNearby && !looseMeal && !animal && (sighting || visited.length % 4 === 0)) {
    const scouting = await action('get_entities', { radius: 64, max: 128 });
    hostiles.push(...(scouting?.entities ?? []).filter(entity => entity.hostile));
    looseMeal = daylightMeal(scouting?.entities.filter(isMeal), 64);
    animal = reachableAnimal(scouting?.entities);
  }
  // yNw159: follow the moving animal once the walk to striking distance fits the hunting range.
  if (animal && animal.distance - HUNT_STOP_DISTANCE <= LIVESTOCK_HUNT_RANGE
      && Math.abs(animal.pos[1] - player.position.y) < 3) {
    const clearFence = stayNearby ? undefined : (owner, prey, reason) => openForageFence(action, owner, prey, reason, attempts);
    if (!await hunt(action, animal, item => item === (BACKUP_MEAT[animal.type] ?? MUTTON),
      stayNearby ?? keepCompanion, clearFence, { paired: Boolean(keepCompanion) })) {
      const blocked = attempts.hunts.get(animal.id) ?? [];
      blocked.push(animal.pos);
      attempts.hunts.set(animal.id, blocked);
    }
  } else {
    // Ou1fIq: a meal can be inside the safe camp area but still too far for a direct approach.
    if (stayNearby) return looseMeal || animal || false;
    // Keep steering toward a distant observation between scans. A stale sighting can
    // guide movement but cannot authorize an attack.
    const remembered = sighting?.stepsLeft > 0 && safeAround(sighting.pos) ? sighting : undefined;
    const visibleFood = looseMeal || animal;
    let destination = visibleFood?.pos ?? remembered?.pos ?? toward;
    const here = feet(player);
    visited.push(here);
    if (destination && player.onGround && player.health >= 14 && !isBedtime(player)
        && !hostiles.some(threat => threat.distance <= 18) && scoutingDetour(visited)
        && !attempts.swims.some(point => Math.hypot(point[0] - here[0], point[2] - here[2]) < 8)) {
      attempts.swims.push(here);
      if (await swimToDryGround(action, player, true, destination)) {
        return { pos: destination, stepsLeft: 5 };
      }
      // A failed crossing may still have moved the player. Re-observe before walking.
      return remembered;
    }
    // JTheb6: follow shallow fish only while dry steps bring us closer to a spot beside them.
    if (!destination && safeCompanionWait(player)) {
      const fish = daylightMeal(nearby?.entities.filter(entity =>
        untriedFish(entity) && Math.abs(heightGap(entity)) <= 2), 32);
      if (fish) {
        const [x, , z] = fish.pos.map(Math.floor);
        const range = ([tx, , tz], [px, , pz] = here) => Math.hypot(tx - px, tz - pz);
        const [bank] = pickupNeighbors([x, here[1], z], fish.pos).sort((a, b) => range(a) - range(b));
        if (visited.slice(0, -1).every(tile => range(bank, tile) > range(bank))) destination = bank;
      }
    }
    let ground = destination ? 'surface' : player.position.y >= 96 ? 'downhill' : 'grass';
    // EHQxSY: as with wool, follow the surface until height matters on the approach.
    if (destination) {
      const { x, y, z } = player.position;
      const rise = Math.abs(destination[1] - y);
      if (rise > 2 && rise * 3 >= Math.hypot(destination[0] - x, rise, destination[2] - z)) ground = 'elevation';
    }
    // vcqXFL: follow a meal down the same checked shelves as the wool scout.
    const downhill = Boolean((visibleFood || remembered) && destination[1] < here[1] - 1
      && player.onGround && !player.inWater && !player.onFire && player.health >= 8);
    // Check the dog again before a long bank walk takes the player up several levels.
    if (await stepOut(action, player, visited, destination, ground, rejectedSteps,
      undefined, undefined, keepCompanion ? 22 : FORAGE_WALK_TICKS, {
        maxDrop: downhill ? 3 : undefined, checkDropExit: downhill,
        preferPasture: ground === 'grass', explorationSector,
        // 3LvxFf: a ten-block food walk can put us back in range of the mob we just fled.
        scoutHazardPositions: (nearby?.entities ?? []).filter(mob => mob.hostile && !isDistantDaylightSpider(player, mob)
          && mob.distance <= EXTENDED_RETREAT_DISTANCE + 10).map(mob => mob.pos),
      })) {
      if (visibleFood) return { pos: visibleFood.pos, stepsLeft: 5, distance: visibleFood.distance };
      if (remembered?.stepsLeft > 1) return { ...remembered, stepsLeft: remembered.stepsLeft - 1 };
    } else if (looseMeal) attempts.drops.add(looseMeal.id);
  }
}

export async function forageExpeditionMeal(action, {
  camp, toward, minimum = 1, regroup, restUntilDaylight, companionUuid, nearbyCompanion, minimumCompanionHealth = 9,
  maxAttempts = Infinity, daylightRecovery = false, explorationSector, visited = [], dogWaiting = false,
} = {}) {
  if (daylightRecovery) return gatherDaylightFood(action);
  const rejectedSteps = new Set();
  const attempts = forageAttempts();
  let returning = Boolean(camp);
  let searchToward = toward;
  let sighting;
  let forageStart;
  let nighttimeRegroups = 0;
  let nearbyOrigin;
  const canForageNearby = async player => {
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.health < 14
        || player.timeOfDay >= 10_500 || player.threats?.some(threat => threat.distance <= 12)) return false;
    const here = feet(player);
    nearbyOrigin ??= here;
    if (Math.hypot(...here.map((axis, index) => axis - nearbyOrigin[index])) > 8) return false;
    // 2O9XDk: a wandering Mushroom 7.7 blocks away drifted past 8 a tick later and the player skipped a porkchop
    // four blocks off. A following dog within 12 (the keepCompanion range) is still with us.
    const dogs = await action('get_entities', { type: DOG, radius: 12 });
    return Boolean(dogs?.entities.some(dog => dog.uuid === nearbyCompanion && dog.health >= minimumCompanionHealth
      && dog.distance <= 12 && Math.abs(dog.pos[1] - player.position.y) <= 3));
  };
  let stalledDog;
  let walkedBack = false;
  const keepCompanion = companionUuid && (async (owner = undefined, betweenWalks = false) => {
    owner ??= await action('observe');
    if (!owner?.inWorld || owner.dead || owner.inWater || owner.health < 8) return false;
    // VlIOzc: between walks, give a trailing Mushroom time to catch up on safe ground.
    const canWait = betweenWalks && !isBedtime(owner) && safeCompanionWait(owner);
    const dogs = await action('get_entities', { type: DOG, radius: canWait ? 18 : 12 });
    const dog = dogs?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0);
    if (!dog) return false;
    // Rvu1fF: a hunt down a hillside leaves a following Mushroom five blocks below, still coming.
    // Only a dog stranded six or more blocks away vertically ends the search.
    if (dog.distance <= 10 && Math.abs(dog.pos[1] - owner.position.y) <= 5) return true;
    // Hr0zgE (S0-adopt): at dusk the meal walk dropped to y55 with Mushroom 11.6 blocks behind (the limit is 10),
    // and no wait applies at bedtime, so the search ended with the first meal unfound. A dog still in view and
    // awake is someone to walk back to, as in EKQv7y, so remember him for the single regroup.
    if (!canWait && dog.distance <= 24 && !dog.sitting && !dog.sleeping && dog.health >= 9) stalledDog = dog;
    return canWait && !dog.sitting && !dog.sleeping && await waitForForagingCompanion(action, owner, dog, 8, {
      onStall: original => { stalledDog = original; },
    });
  });
  // FhSsKa: allow a harvest and a separate pickup for each nearby meal we need to pack.
  const nearbyAttempts = Math.max(3, minimum * 2);
  // YgEXHA: with Mushroom in tow the walks are short, and 28 of them spent 45 s on a snowy ridge with no
  // animals in view before the first meal was found. A search with a dog beside us gets the directed-search budget.
  // WnhtIa: a hungry original Mushroom waiting at the quarry is a directed search too. The undirected 28-step
  // budget ran out in 22 s of one-block shuffles on a snowy ridge and failed the S1-stone run at food 5/20.
  let attemptsAllowed = Math.min(maxAttempts, nearbyCompanion ? nearbyAttempts
    : camp || toward || companionUuid ? 48 : dogWaiting ? 96 : 28);
  let closestMeal = Infinity;
  for (let attempt = 0; attempt < attemptsAllowed; attempt++) {
    const inventory = await action('get_inventory');
    if (dogMealCount(inventory) >= minimum) return true;
    // VC9KPQ: finish the step before deciding whether Mushroom can catch up.
    const player = keepCompanion && !regroup ? await observeAfterLanding(action) : await action('observe');
    if (!player?.inWorld || player.dead || player.health < 8) return false;
    if (nearbyCompanion) {
      if (!await canForageNearby(player)) return false;
      const found = await seekExpeditionFood(action, player, visited, rejectedSteps, attempts, undefined, undefined, {
        stayNearby: async () => canForageNearby(await action('observe')),
      });
      if (found === false) return dogMealCount(await action('get_inventory')) >= minimum;
      continue;
    }
    if (player.inWater) {
      if (!await swimToDryGround(action, player)) return false;
      continue;
    }
    if (await retreatFromNearbyMob(action, player, visited, rejectedSteps)) {
      forageStart = undefined;
      continue;
    }
    if (player.health < 12 && player.threats?.some(threat => threat.distance <= 3)) return false;
    if (await regroup?.(player)) {
      const separatedAt = feet(player);
      if (forageStart && (forageStart[0] !== separatedAt[0] || forageStart[2] !== separatedAt[2])) {
        rejectedSteps.add(dryStepKey(forageStart, separatedAt));
      }
      forageStart = undefined;
      sighting = undefined;
      if (restUntilDaylight && isBedtime(player) && ++nighttimeRegroups >= 2) {
        await restUntilDaylight();
        nighttimeRegroups = 0;
      }
      continue;
    }
    if (!regroup && keepCompanion && !await keepCompanion(player, true)) {
      // EKQv7y: if Mushroom is still stranded after a safe wait, meet him before resuming the search.
      if (!stalledDog || walkedBack) return false;
      walkedBack = true;
      // Hr0zgE: an unreachable dog ends the search as it did before, rather than stalling the run.
      if (!await regroupExpeditionCompanion(action, companionUuid, stalledDog.pos).then(() => true, () => false)) return false;
      sighting = undefined;
      continue;
    }
    // sKDx8I: a meal search walked among two polar bears three blocks away (neutral, so never in the threat list)
    // and lost 20 -> 2 HP in four seconds. Give bears space while foraging, as the wool and wood scouts do.
    if (await giveBearsSpace(action, player, visited, rejectedSteps)) {
      forageStart = undefined;
      continue;
    }
    if (returning) {
      const here = feet(player);
      returning = Math.hypot(...here.map((coordinate, axis) => coordinate - camp[axis])) > 6;
      if (returning) {
        visited.push(here);
        await stepOut(action, player, visited, camp, 'surface', rejectedSteps);
        continue;
      }
    }
    if (searchToward && Math.hypot(searchToward[0] - player.position.x, searchToward[2] - player.position.z) <= 8) {
      searchToward = undefined;
    }
    forageStart = feet(player);
    sighting = await seekExpeditionFood(action, player, visited, rejectedSteps, attempts, searchToward, sighting,
      { keepCompanion, explorationSector });
    // Short walks keep Mushroom close. Finish a promising approach while fresh
    // sightings get closer, within the same bound as a directed food search.
    // KgzVA8: one-block steps spent all 48 attempts in 35 s with a chicken in view; a closing
    // approach (with or without a dog) earns more steps, up to twice the base budget.
    if (sighting?.distance < closestMeal - 0.5) {
      closestMeal = sighting.distance;
      attemptsAllowed = Math.max(attemptsAllowed, Math.min(maxAttempts, 96, attempt + 1 + sighting.stepsLeft));
    }
  }
  return dogMealCount(await action('get_inventory')) >= minimum;
}

export async function withCompanionMealReserved(action, offerMeal) {
  const restoreAutoEat = (await action('set_reflexes'))?.autoEat;
  try {
    if (restoreAutoEat) await action('set_reflexes', { autoEat: false });
    // Grc9Vb: finish finding and offering the meal before following a structure scent.
    return await withScentTargets([], offerMeal);
  } finally {
    if (restoreAutoEat) await action('set_reflexes', { autoEat: true });
  }
}

export function feedFieldCompanion(action, { uuid, pos }) {
  return withCompanionMealReserved(action, async () => {
    if (!dogMealCount(await action('get_inventory'))) {
      const regroup = async player => {
        const nearby = await action('get_entities', { type: DOG, radius: 24 });
        const dog = nearby?.entities.find(entity => entity.uuid === uuid && entity.health > 0);
        if (dog) pos = dog.pos;
        if (dog?.distance <= 8 && Math.abs(pos[1] - player.position.y) <= 3) return false;
        await regroupExpeditionCompanion(action, uuid, pos);
        return true;
      };
      if (!await forageExpeditionMeal(action, { companionUuid: uuid, regroup })) return { outcome: 'meal-unavailable' };
    }
    const player = await action('observe');
    if (!player?.inWorld || player.dead || !await feedAdoptedDog(action, uuid, feet(player), 12)) {
      return { outcome: 'feeding-unconfirmed' };
    }
    return { outcome: 'fed', from: feet(player) };
  });
}

export async function packCampChestMeals(action, camp, { allowReentry = true } = {}) {
  if (!camp?.door) return false;
  const player = await action('observe');
  if (!safeCompanionWait(player) || player.screen) return false;
  const here = feet(player);
  if (Math.hypot(...here.map((axis, i) => axis - camp.bed[i])) > 6) return false;
  const survey = await action('get_blocks', { center: camp.bed, size: [11, 13, 11], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return false;
  const chests = survey.cells.filter(cell => cell.b === 'minecraft:chest');
  if (!chests.length) return false;
  if (await packVisibleCampChest(action, player, chests)) return true;
  if (!allowReentry) return false;

  // A post-adoption checkpoint can reopen just outside the furnished house.
  const site = shelteredBed(survey.cells, camp.bed);
  if (!site || String(site.door) !== String(camp.door)
      || Math.hypot(...here.map((axis, i) => axis - site.entrance[i])) > 2) return false;
  return checkShelterChest(action, site, chests);
}

async function checkShelterChest(action, site, chests) {
  if (!await enterShelter(action, site)) return false;
  try {
    const inside = await action('observe');
    return safeCompanionWait(inside) && await packVisibleCampChest(action, inside, chests);
  } finally {
    await leaveShelter(action, site);
  }
}

const isReserveTool = stack => /^minecraft:(?:wooden|stone|iron|golden|diamond|netherite)_pickaxe$/.test(stack.id);
const readyReserveTool = stack => isReserveTool(stack) && durability(stack) >= 5;

export function hasCampFallbackSupplies(inventory) {
  return inventory.slots.filter(readyReserveTool).length >= 2 && expeditionPlayerFoodCount(inventory) >= 3;
}

export function canStockCampFallback(player, camp) {
  if (!camp?.bed || player?.dimension !== 'minecraft:overworld' || player.screen
      || !safeCompanionWait(player)) return false;
  const [x, y, z] = camp.bed;
  return Math.hypot(player.position.x - x - 0.5, player.position.z - z - 0.5) <= 5
    && Math.abs(player.position.y - y) <= 3;
}

export async function inspectUsableCamp(action, player, camp) {
  if (!canStockCampFallback(player, camp)) return {};
  const area = await action('get_blocks', { center: camp.bed, size: [11, 13, 11], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return {};
  const [x, y, z] = camp.bed;
  const bedBlock = area.cells.find(cell => cell.x === x && cell.y === y && cell.z === z);
  const floor = area.cells.find(cell => cell.x === x && cell.y === y - 1 && cell.z === z);
  if (!/^minecraft:\w+_bed$/.test(bedBlock?.b ?? '')
      || !hasDrySupport(floor?.b) || !hasPlacedBed(area.cells, camp.bed, bedBlock.b)) return {};
  const bed = { position: camp.bed, dimension: player.dimension, usable: true };
  const shelter = shelteredBed(area.cells, camp.bed);
  if (shelter && (!camp.door || String(camp.door) === String(shelter.door))
      && Math.hypot(player.position.x - shelter.inside[0] - 0.5, player.position.y - shelter.inside[1],
        player.position.z - shelter.inside[2] - 0.5) <= 2) {
    return { bed, camp: { usable: true, facility: 'shelter', position: shelter.inside, door: shelter.door } };
  }
  const tables = area.cells.filter(cell => cell.b === 'minecraft:crafting_table'
    && Math.hypot(cell.x + 0.5 - player.position.x, cell.y + 0.5 - player.position.y - 1.62,
      cell.z + 0.5 - player.position.z) <= 4.25);
  for (const table of tables) {
    const position = [table.x, table.y, table.z];
    const hit = await aimAtBlock(action, { at: position });
    if (hit?.block === table.b && String(hit.pos) === String(position)) {
      return { bed, camp: { usable: true, facility: 'workbench', position } };
    }
  }
  return { bed };
}

export async function verifyAndStockCamp(action, camp) {
  // Finish the camp work before following a new scent. In 5bxrla a scent interrupted the chest aim and cost the bed.
  return withScentTargets([], async () => {
    const player = await action('observe');
    const usable = await inspectUsableCamp(action, player, camp);
    assert.equal(usable.camp?.facility, 'workbench', 'The camp workbench was not reachable from the bed');
    const { reserve } = await stockCampFallback(action, player, camp);
    assert.ok(reserve?.spareTools && reserve.foodUnits, 'The camp chest did not contain spare gear and food');
  });
}

function stockRecord(menu, chest) {
  if (!menu?.slots) return;
  const slots = menu.slots.filter(stack => stack.section === 'container');
  return { containerType: 'chest', atCamp: true, chest, spareTools: slots.filter(isReserveTool).length,
    foodUnits: expeditionPlayerFoodCount({ slots }) };
}

async function leaveSpareFood(action, menu) {
  const carried = menu.slots.filter(stack => stack.section === 'player' && PLAYER_FOOD.includes(stack.id));
  const foodUnits = expeditionPlayerFoodCount({ slots: carried });
  if (foodUnits <= 2) return;
  const wholeStack = carried.find(stack => foodUnits - stack.count >= 2);
  if (wholeStack) {
    await action('click_slot', { slot: wholeStack.slot, action: 'shift' });
    return;
  }
  const slot = menu.emptyContainerSlots?.[0];
  if (!Number.isInteger(slot) || menu.carried) return;
  const source = carried[0];
  const pickup = await action('click_slot', { slot: source.slot, action: 'left' });
  try {
    if (pickup?.carried?.id === source.id) await action('click_slot', { slot, action: 'right' });
  } finally {
    const current = await action('get_container');
    if (current?.carried?.id === source.id) await action('click_slot', { slot: source.slot, action: 'left' });
  }
}

async function placeCampCache(action, camp, survey, atCamp) {
  const stock = await action('get_inventory');
  if (!stock?.slots || !hasCampFallbackSupplies(stock)) return;
  if (!count(stock, CHEST)) {
    const planks = stock.slots.filter(stack => stack.id.endsWith('_planks'))
      .reduce((total, stack) => total + stack.count, 0);
    if (planks < 8) return;
    const table = survey.cells.find(cell => cell.b === 'minecraft:crafting_table'
      && atCamp([cell.x, cell.y, cell.z]));
    if (!table) return;
    const pos = [table.x, table.y, table.z];
    const hit = await aimAtBlock(action, { at: pos });
    if (hit?.block !== table.b || String(hit.pos) !== String(pos)
        || !await openWorkbench(action, pos)) return;
    try {
      if (!(await action('craft', { item: CHEST, count: 1 }))?.success) return;
    } finally {
      await action('stop', { closeScreen: true });
    }
  }
  if (!canStockCampFallback(await action('observe'), camp)) return;
  const pos = await placeBeside(action, CHEST, { required: false, placementAllowed: atCamp });
  if (!pos) return;
  const proof = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
  if (proof?.cells.some(block => block.b === CHEST)) return pos;
}

export async function stockCampFallback(action, player, camp) {
  if (!canStockCampFallback(player, camp)) return {};
  const survey = await action('get_blocks', { center: camp.bed, size: [11, 9, 11], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return {};
  const [bx, by, bz] = camp.bed;
  const actualBed = survey.cells.some(({ x, y, z, b }) =>
    x === bx && y === by && z === bz && /^minecraft:\w+_bed$/.test(b));
  if (!actualBed) return {};
  const bed = { position: camp.bed, dimension: player.dimension, usable: true };
  const atCamp = ([x, y, z]) => Math.hypot(x - bx, y - by, z - bz) <= 5;
  const chests = survey.cells.filter(({ x, y, z, b }) => b === CHEST && atCamp([x, y, z])
    && Math.hypot(x + 0.5 - player.position.x, y - player.position.y, z + 0.5 - player.position.z) < 3.8)
    .map(({ x, y, z }) => [x, y, z]);
  if (!chests.length) {
    const placed = await placeCampCache(action, camp, survey, atCamp);
    if (placed) chests.push(placed);
  }
  for (const chest of chests) {
    const hit = await aimAtBlock(action, { at: chest });
    if (hit?.block !== CHEST || String(hit.pos) !== String(chest)
        || (await action('interact_block', { pos: chest }))?.screenOpened !== 'ContainerScreen') continue;
    try {
      let menu = await action('get_container');
      const initial = stockRecord(menu, chest);
      if (!initial || menu.carried) return { bed };
      if (!initial.spareTools) {
        const stock = await action('get_inventory');
        const tools = stock?.slots?.filter(readyReserveTool)
          .sort((first, second) => durability(first) - durability(second)) ?? [];
        // Native menu slots report inventory indices but omit item durability.
        const spare = tools.length > 1 && tools[0];
        const menuSlot = spare && menu.slots.find(stack => stack.section === 'player'
          && stack.invSlot === spare.slot && stack.id === spare.id);
        if (menuSlot) {
          await action('click_slot', { slot: menuSlot.slot, action: 'shift' });
          menu = await action('get_container');
        }
      }
      if (menu?.slots && !initial.foodUnits) await leaveSpareFood(action, menu);
      // The bridge's click result can be client prediction. Read the chest
      // again after the server has had time to confirm the inventory.
      await setTimeout(150);
      return { bed, reserve: stockRecord(await action('get_container'), chest) };
    } finally {
      await action('stop', { closeScreen: true });
    }
  }
  return { bed };
}

async function collectVisibleChest(action, player, pos, block, useful) {
  if (Math.hypot(pos[0] + 0.5 - player.position.x, pos[1] - player.position.y, pos[2] + 0.5 - player.position.z) >= 3.8) {
    return null;
  }
  const hit = await aimAtBlock(action, { at: pos });
  if (hit?.block !== block || String(hit.pos) !== String(pos)) return null;
  if ((await action('interact_block', { pos }))?.screenOpened !== 'ContainerScreen') return null;
  const items = [];
  try {
    const slots = (await action('get_container'))?.slots ?? [];
    const carried = slots.filter(stack => stack.section === 'player');
    const wanted = new Set(slots.filter(stack => stack.section === 'container' && useful(stack, carried)).map(stack => stack.id));
    for (const item of wanted) {
      const count = (await action('transfer_items', { to: 'player', item }))?.moved;
      if (count > 0) items.push({ item, count });
    }
  } finally {
    await action('stop', { closeScreen: true });
  }
  return items;
}

async function packVisibleCampChest(action, player, chests) {
  for (const { x, y, z } of chests) {
    const items = await collectVisibleChest(action, player, [x, y, z], 'minecraft:chest', stack => DOG_FOOD.includes(stack.id));
    if (items?.length) return true;
  }
  return false;
}

const ROUTE_CHEST = /^minecraft:(?:chest|barrel)$/;
const CHEST_VALUABLE = /^minecraft:(?:ender_pearl|ender_eye|iron_ingot|gold_ingot|raw_iron|raw_gold|diamond|golden_apple|enchanted_golden_apple|turtle_helmet|(?:leather|chainmail|golden|iron|diamond|netherite)_(?:helmet|chestplate|leggings|boots))$/;
const CHEST_TOOL = /^minecraft:(wooden|golden|stone|iron|diamond|netherite)_(pickaxe|axe|shovel|sword|hoe)$/;
const CHEST_TOOL_TIER = ['wooden', 'golden', 'stone', 'iron', 'diamond', 'netherite'];

function usefulChestLoot(stack, carried) {
  if (DOG_FOOD.includes(stack.id) || CHEST_VALUABLE.test(stack.id)) return true;
  const tool = CHEST_TOOL.exec(stack.id);
  if (!tool) return false;
  const [, material, kind] = tool;
  return !carried.some(existing => {
    const current = CHEST_TOOL.exec(existing.id);
    return current?.[2] === kind && CHEST_TOOL_TIER.indexOf(current[1]) >= CHEST_TOOL_TIER.indexOf(material);
  });
}

const safeToLoot = player => player?.inWorld && player.onGround && !player.dead && !player.inWater
  && !player.onFire && !player.screen && player.health >= 10 && !player.threats?.some(threat => threat.distance <= 8);

export async function lootRouteChest(action, player, cells, checked, ground) {
  if (!safeToLoot(player)) return null;
  const from = ground === 'stronghold' ? strongholdFeet(player) : feet(player);
  const range = ([x, y, z], observed = player) =>
    Math.hypot(x + 0.5 - observed.position.x, y - observed.position.y, z + 0.5 - observed.position.z);
  const chests = cells.filter(({ x, y, z, b }) => ROUTE_CHEST.test(b) && !checked.has(String([x, y, z])))
    .map(({ x, y, z, b }) => ({ pos: [x, y, z], block: b })).filter(({ pos }) => range(pos) <= 6)
    .sort((a, b) => range(a.pos) - range(b.pos));
  for (const { pos, block } of chests) {
    const items = await collectVisibleChest(action, player, pos, block, usefulChestLoot);
    if (items) {
      checked.add(String(pos));
      return { chest: pos, items };
    }

    const [x, y, z] = pos;
    const approaches = [[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]]
      .flatMap(([ax, az]) => [y, y - 1, y + 1].map(ay => [ax, ay, az]))
      .filter(candidate => String(candidate) !== String(from));
    let length;
    const step = dryWaypoint(cells, from, [], undefined, ground, new Set(), undefined, approaches,
      { plannedRoute: route => { length = route.length; } });
    checked.add(String(pos));
    if (!step || length > 6) continue;
    await action('go_to', { pos: step, stopDistance: 0.4, maxTicks: 35 });
    const after = await action('observe');
    if (!after?.position || String(feet(after)) === String(feet(player))) return null;
    if (!safeToLoot(after)) return { moved: true };
    const acquired = await collectVisibleChest(action, after, pos, block, usefulChestLoot);
    if (acquired) return { chest: pos, items: acquired, moved: true };
    if (range(pos, after) < range(pos) - 0.5) checked.delete(String(pos));
    return { moved: true };
  }
  return null;
}

export async function stockQuarryProvisions(action, options, report) {
  if (await packCampChestMeals(action, options.shelter)
      && dogMealCount(await action('get_inventory')) >= (options.minimum ?? 1)) return true;
  const start = await action('observe');
  if (await forageExpeditionMeal(action, options)) return true;

  const player = await action('observe');
  if (player?.dimension !== 'minecraft:overworld' || !player.inWorld || player.dead || !player.onGround
      || player.inWater || player.onFire || player.health < 14 || player.food < 8 || player.timeOfDay >= 10_500
      || player.threats?.some(threat => threat.distance <= 12) || !start?.position
      || Math.hypot(player.position.x - start.position.x, player.position.z - start.position.z) < 8) return false;
  const dogs = await action('get_entities', { type: DOG, radius: 6 });
  const original = dogs?.entities.find(dog => dog.uuid === options.companionUuid);
  if (!original || original.health < 12 || original.recentlyHurt || original.distance > 6
      || Math.abs(original.pos[1] - player.position.y) > 3) return false;

  // The pair reached new ground. Replan once from here with fresh sightings
  // instead of ending the run and reopening the world in this same position.
  await report?.('Mushroom is nearby and it is still daylight. Trying a fresh route for provisions.');
  return forageExpeditionMeal(action, options);
}

async function safeRoutineMealDelay(action, player, companionUuid, { radius = 6, minimumHealth = 12 } = {}) {
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
      || player.threats?.some(threat => threat.distance <= 8)) return false;
  const dogs = await action('get_entities', { type: DOG, radius });
  return Boolean(dogs?.entities.some(dog => dog.uuid === companionUuid && dog.health >= minimumHealth && !dog.recentlyHurt
    && dog.distance <= radius && Math.abs(dog.pos[1] - player.position.y) <= 3));
}

export function quarryMealNeedsCamp(owner, dog, { fieldWork = false } = {}) {
  if (owner.health < 14 || !(dog?.health >= 9)) return true;
  const safeField = fieldWork && safeCompanionWait(owner) && dog.distance <= 6 && !dog.recentlyHurt;
  return owner.timeOfDay >= 10_500 && !safeField;
}

export function quarryMealRetryAllowed(player, dog, inventory, deferred) {
  if (!deferred || dog?.health < 12 || dog?.recentlyHurt || dogMealCount(inventory) > 0) return true;
  const { x, z } = player.position;
  return player.gameTime >= deferred.retryAt && Math.hypot(x - deferred.x, z - deferred.z) >= 12;
}

export async function prepareQuarryCareMeal(action, companionForage, alreadyFed, campBed) {
  if (dogMealCount(await action('get_inventory')) > 0) return;
  const { companionUuid } = companionForage;
  if (alreadyFed) {
    const player = await action('observe');
    if (player?.health >= 8 && player.health < 14 && isBedtime(player)
        && await safeRoutineMealDelay(action, player, companionUuid)) return 'camp';
  }
  if (await forageExpeditionMeal(action, companionForage)) return;
  if (alreadyFed) {
    let player = await action('observe');
    if (player?.onGround === false && !player.inWater && !player.onFire && player.health >= 14) {
      // The final dry-route step can report a player still in the air.
      await setTimeout(250);
      player = await action('observe');
    }
    if (player?.health >= 14 && Number.isInteger(player.gameTime)
        && await safeRoutineMealDelay(action, player, companionUuid)) return player.gameTime + 600;
    if (campBed && player?.health >= 14 && player.dimension === 'minecraft:overworld'
        && !player.threats?.some(threat => threat.distance <= 12)) {
      const distance = Math.hypot(...feet(player).map((coordinate, axis) => coordinate - campBed[axis]));
      const maxCampDistance = player.timeOfDay < 10_500 ? 64 : 32;
      if (distance > 7 && distance <= maxCampDistance
          && await safeRoutineMealDelay(action, player, companionUuid, { radius: 10, minimumHealth: 9 })) return 'camp';
    }
  }
  assert.fail('Could not gather a meal near the original dog');
}

export async function joinCompanionOnForagingFooting(action, player, dog, { maxDrop = 2 } = {}) {
  if (!player?.onGround || player.dead || player.inWater || player.onFire || !(player.health >= 10) || !(dog?.distance <= 6)
      || !(dog.health > 0) || player.threats?.some(threat => threat.distance <= 12)) return false;
  const here = feet(player);
  const [x, height, z] = dog.pos.map(Math.floor);
  // A dog wading at the foot of the bank can climb to the adjacent shelf.
  // The player can descend to that shelf without following into the water.
  const landingHeight = here[1] - 2;
  if (height > landingHeight || height < landingHeight - 1) return false;

  const volume = await action('get_blocks', { center: here, size: [9, 9, 9], format: 'json' });
  if (!volume || volume.stats?.unloadedChunks) return false;
  if (maxDrop === 3 && height === here[1] - 3 && player.health >= 14) {
    const distanceFromDog = ([lx, , lz]) => Math.hypot(lx + 0.5 - dog.pos[0], lz + 0.5 - dog.pos[2]);
    const ledges = [[-1, 0], [1, 0], [0, -1], [0, 1]]
      .map(([dx, dz]) => [here[0] + dx, height, here[2] + dz])
      .filter(landing => distanceFromDog(landing) <= 2.5)
      .sort((a, b) => distanceFromDog(a) - distanceFromDog(b));
    const open = ledges.find(landing => quarryLandingIsClear(volume.cells, landing)
      && !volume.cells.some(cell => cell.x === landing[0] && cell.z === landing[2]
        && cell.y >= height + 2 && cell.y <= here[1] + 1 && !/:(?:air|cave_air|void_air)$/.test(cell.b)));
    if (open) return reachQuarryLanding(action, open, 3);
  }
  const landings = volume.cells.filter(block => block.y === landingHeight - 1
    && Math.hypot(block.x - x, block.z - z) <= 2 && hasDrySupport(block.b))
    .map(block => [block.x, landingHeight, block.z]);
  if (!landings.length) return false;
  const landing = dryWaypoint(volume.cells, here, [], undefined, 'elevation', new Set(), undefined, landings,
    { allowTwoBlockDrop: true });
  if (landing?.[1] !== landingHeight || Math.abs(landing[0] - here[0]) + Math.abs(landing[2] - here[2]) !== 1) return false;
  return reachQuarryLanding(action, landing, 2);
}

function safeCompanionWait(owner, { inPlace = false, radius = 12 } = {}) {
  return owner?.inWorld && !owner.dead && owner.onGround && !owner.inWater && !owner.onFire
    && owner.health >= 14 && !owner.threats?.some(threat => threat.distance <= radius
      && (!inPlace || isImmediateShelterThreat(threat)));
}

export async function companionWaterAtFeet(action, position) {
  const center = position.map(Math.floor);
  const view = await action('get_blocks', { center, size: [1, 3, 1], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return;
  const footing = view.cells.filter(cell => cell.x === center[0] && cell.z === center[2] && cell.y <= center[1]);
  if (footing.some(cell => isWaterColumnBlock(cell.b))) return true;
  if (footing.some(cell => cell.y === center[1] - 1 && hasDrySupport(cell.b))) return false;
  // LAP25S: Mushroom's 0.42-block body can rest on the bank while his center is over air.
  if (!Number.isInteger(position[1])) return;
  const floor = [center[0], center[1] - 1, center[2]];
  const bank = await action('get_blocks', { center: floor, size: [3, 1, 3], format: 'json' });
  if (!bank?.cells || bank.stats?.unloadedChunks) return;
  if (bank.cells.some(cell => supportsPaws(position, cell))) return false;
}

export async function waitForForagingCompanion(action, player, dog, targetDistance = 8,
    { startingHeight = 4, arrivalHeight = 4, waitForBank = false, stableArrival = false, onStall } = {}) {
  // GpRGXe: while we stand still, cover still counts. Check it again on every poll.
  const canWait = owner => safeCompanionWait(owner, { inPlace: true });
  if (!dog || dog.health < 9 || dog.distance > 18 || !canWait(player)
      || Math.abs(dog.pos[1] - player.position.y) > startingHeight) return false;
  let { x, z } = player.position;
  const { y } = player.position;
  // A ten-block swim can take nine seconds even with a clear path.
  let lastCheck = waitForBank ? 18 : 6;
  let arrivalSamples = 0;
  const idleJobs = new Set();
  for (let check = 0; check <= lastCheck; check++) {
    const owner = await action('observe');
    // bWb2oA: a small nudge can cross a block boundary. Stop after a player width or a change of level.
    // 42RVRp: a walk that just ended coasts on (0.54, then 0.31 blocks on snow). Measure from the last
    // glance: the sum read as walking away and gave up Mushroom's first meal five seconds into the search.
    if (!canWait(owner) || owner.dimension !== player.dimension || owner.position.y !== y
        || Math.hypot(owner.position.x - x, owner.position.z - z) >= 0.6) return false;
    ({ x, z } = owner.position);
    const nearby = await action('get_entities', { type: DOG, radius: 24 });
    const original = nearby?.entities.find(entity => entity.uuid === dog.uuid);
    if (!original || original.health < 9 || original.distance > 18) return false;
    if (original.distance <= targetDistance && Math.abs(original.pos[1] - owner.position.y) <= arrivalHeight
        && (!waitForBank || await companionWaterAtFeet(action, original.pos) === false)) {
      // D5499F: a single tick inside camp or on a bank can be a passing jump.
      if (!stableArrival || ++arrivalSamples >= 3) return true;
    } else {
      arrivalSamples = 0;
    }
    if (!waitForBank && check === 6 && original.distance <= dog.distance - 1.5) lastCheck = 12;
    if (check < lastCheck) {
      action.reportStationary?.('companion');
      await action.idlePulse?.('companion', owner, { leash: 0, lookOnly: true, tried: idleJobs });
      await setTimeout(650);
    } else if (!isBedtime(owner) && !original.sitting && !original.sleeping && !original.recentlyHurt) {
      onStall?.(original);
    }
  }
  return false;
}

async function openTableForBed(action, craft, timberSite) {
  const item = 'minecraft:crafting_table';
  const makeTable = async () => {
    await ensurePlanks(action, craft, 7, timberSite); // Four for the table and three for the bed.
    await craft(item, 1);
    return Boolean(count(await action('get_inventory'), item));
  };
  if (!count(await action('get_inventory'), item)) {
    // l3oaAu: a table set down while gathering wool is still usable. Walk back and open it.
    const origin = feet(await action('observe'));
    const scan = await action('scan_blocks', { center: origin, radius: 16, blocks: [item], max: 4 });
    const positions = scan?.matches?.flatMap(match => match.positions) ?? [];
    const distance = pos => Math.hypot(...pos.map((n, i) => n - origin[i]));
    for (const pos of positions.sort((a, b) => distance(a) - distance(b))) {
      await action('go_to', { pos, stopDistance: 2.5, maxTicks: 100 });
      if (await openWorkbench(action, pos)) return pos;
    }
    await makeTable();
  }
  // 2fhCCM and YigNSJ: replace a lost workbench once, surveying the player's current footing again.
  const table = await placeBeside(action, item, { replaceTable: makeTable });
  assert.ok(await openWorkbench(action, table), 'Could not open the crafting table');
  return table;
}

export async function prepareAdoptionCamp(action, craft, descendFromCanopy,
  { chooseRoute, reportScouting, timberSite, observedTrail, tendShelter, tendSupplies, prepareStoneKit = true } = {}) {
  // nMqtTx: use a carried bed when it fits safely nearby before looking for another.
  const carriedBed = (await action('get_inventory'))?.slots.find(stack => /^minecraft:\w+_bed$/.test(stack.id));
  let bedPos;
  let bedToCraft;
  if (carriedBed && safeCompanionWait(await action('observe'))) {
    bedPos = await placeBeside(action, carriedBed.id, { required: false });
    if (bedPos) await reportScouting?.('Set up camp with the bed already in our pack.');
  }
  if (!bedPos) {
    // 3pNRxO: a wool chase ran ~330 blocks from the only grove and the bed then needed 3 planks in
    // treeless hills. A player pockets the bed's boards while still at the trees, before wandering off.
    if (!count(await action('get_inventory'), 'minecraft:white_wool')) {
      // Camp mode: only trees within reach of here; never start a timber scout before the wool search.
      // ZSsK5A: the wool chase also left 0 planks for the stone pickaxe's sticks (1 stick carried, 2 needed) 190 blocks
      // from any tree. Pocket the sticks' boards with the bed's and craft them now, while the boards are in hand.
      const stickPlanks = quarryCraftingSupplies(await action('get_inventory'), true).needsSticks ? stickRecipe().planks : 0;
      const stocked = await ensurePlanks(action, craft, 3 + stickPlanks, timberSite,
        { camp: feet(await action('observe')) }).catch(() => false);
      if (stocked && stickPlanks) await craft('minecraft:stick', stickRecipe().yields).catch(() => {});
    }
    const bedding = await gatherWool(action, descendFromCanopy, chooseRoute, craft, reportScouting, observedTrail,
      { tendShelter, tendSupplies, prepareStoneKit });
    if (typeof bedding !== 'string') {
      if (bedding.table) return { bed: bedding.bed, table: bedding.table };
      return { bed: bedding.bed, door: bedding.door, entrance: bedding.entrance };
    }
    await ensurePlanks(action, craft, 3, timberSite);
    bedToCraft = `minecraft:${bedding}_bed`;
  }
  const table = await openTableForBed(action, craft, timberSite);
  if (bedToCraft) await craft(bedToCraft, 1);
  await action('stop', { closeScreen: true });
  bedPos ??= await placeBeside(action, bedToCraft);
  await prepareCamp(action, craft, table, bedPos, prepareStoneKit);
  return { table, bed: bedPos };
}

async function bakeHayBale(craft) {
  await craft('minecraft:wheat', 9);
  await craft(BREAD, 3);
}

async function forageBesideShelter(action, craft, camp) {
  const { entrance } = camp;
  const visited = [];
  const rejected = new Set();
  const attempts = forageAttempts();
  const canForage = player => safeCompanionWait(player) && player.timeOfDay < 10_500
    && nearShelter(feet(player), entrance);
  let mayPlaceWorkbench = true;
  // jMMxCy: the search limit ends scouting, but we can still bake the last pickup.
  const searchLimit = SHELTER_PROVISION_RADIUS / 2;
  for (let step = 0; step <= searchLimit; step++) {
    const stock = await action('get_inventory');
    if (dogMealCount(stock) >= 2) return;
    const player = await observeAfterLanding(action);
    if (!canForage(player)) return;
    const packedWorkbench = count(stock, 'minecraft:crafting_table') > 0;
    if (count(stock, HAY_BALE) && (camp.table || mayPlaceWorkbench && packedWorkbench)) {
      // 1TUnTT: a packed workbench is enough to collect hay before setting it down.
      camp.table ??= await placeCampWorkbench(action, camp, false);
      if (camp.table) {
        // bgkhcr: the table goes where we gathered the hay, within the shelter's foraging radius.
        if (await reachQuarryWorkbench(action, entrance, camp.table, SHELTER_PROVISION_RADIUS)
            && await openWorkbench(action, camp.table)) {
          try {
            await bakeHayBale(craft);
          } finally {
            await action('stop', { closeScreen: true });
          }
        }
        return;
      }
      mayPlaceWorkbench = false;
    }
    if (step === searchLimit) return;
    const found = await seekExpeditionFood(action, player, visited, rejected, attempts, undefined, undefined,
      { stayNearby: async () => canForage(await action('observe')), shelterEntrance: entrance,
        hayForFood: Boolean(camp.table || mayPlaceWorkbench && packedWorkbench) });
    if (found === undefined) continue;
    // Approach visible food one short leg at a time. Scout fresh grass only after an empty scan.
    const scout = await observeAfterLanding(action);
    if (!canForage(scout)) return;
    visited.push(feet(scout));
    const stayNear = { pos: entrance, distance: found?.pos ? SHELTER_PROVISION_RADIUS : SHELTER_SCOUT_RADIUS };
    if (!await stepOut(action, scout, visited, found?.pos, found?.pos ? 'surface' : 'grass', rejected, undefined, undefined,
      22, { stayNear })) return;
  }
}

export async function placeCampWorkbench(action, { bed, door, entrance }, required = true) {
  if (!door) return placeBeside(action, 'minecraft:crafting_table', { required });
  const [x, y, z] = entrance;
  const inside = [2 * door[0] - x, door[1], 2 * door[2] - z];
  // 7vqX3q: porch stairs put the indoor destination two blocks in. Keep the step through the door clear too.
  const threshold = [door[0] + Math.sign(door[0] - x), door[1], door[2] + Math.sign(door[2] - z)];
  // Leave a full step in every direction at the porch, including its only
  // walkable exit when the natural house has planters or rails on both sides.
  const aroundEntrance = [[x - 1, y, z], [x + 1, y, z], [x, y, z - 1], [x, y, z + 1]];
  const options = {
    avoidColumns: [bed, door, entrance, threshold, inside, ...aroundEntrance], required,
    // 3KFJsw: leave room beside both bed halves to walk out of the house after waking.
    placementAllowed: ([tx, ty, tz], cells) => !cells.some(({ x, y, z, b }) =>
      y === ty && Math.abs(tx - x) + Math.abs(tz - z) === 1 && VANILLA_BED.test(b)),
  };
  if (!required) return placeBeside(action, 'minecraft:crafting_table', options);
  // 6iF7re: a one-room hut with the bed in it has no floor left for a table. A player walks out the door and
  // sets the table down in the yard instead of ending the run.
  try {
    return await placeBeside(action, 'minecraft:crafting_table', options);
  } catch (error) {
    if (!/No nearby supported position/.test(error?.message ?? '') || !await leaveShelter(action, { door, entrance })) throw error;
    return placeBeside(action, 'minecraft:crafting_table', { ...options, avoidColumns: options.avoidColumns.filter(c => c !== entrance) });
  }
}

export async function prepareShelteredCamp(action, craft, camp, options) {
  return withPlayerShelterGoal(() => prepareCampWithCover(action, craft, camp, options));
}

// 4rQjyM: nine minutes at a village window with a pickaxe, meals packed and a spruce 16 blocks away.
// Daylight at a sheltered bed is for the same camp work as at a field bed: step out, do it, come back.
export async function workOutsideShelter(action, [x, y, z]) {
  const leash = BED_REACH + 2;
  const tried = new Set();
  for (let job = 0; job < 8; job++) {
    let pose = await observeAfterLanding(action);
    if (!safeIdleWork(pose) || pose.timeOfDay >= CAMP_DEPARTURE_CUTOFF) return;
    // lD1tkx: a distant errand ends outside the work radius. Return to the entrance to choose the next job.
    const here = pose.position;
    if (Math.hypot(here.x - x - 0.5, here.y - y, here.z - z - 0.5) > leash) {
      await walkBackToShelterEntrance(action, [x, y, z]);
      pose = await observeAfterLanding(action);
      if (!safeIdleWork(pose) || pose.timeOfDay >= CAMP_DEPARTURE_CUTOFF) return;
    }
    const work = await doIdleWork(action, pose, { activity: 'before-bed', anchor: [x + 0.5, y, z + 0.5],
      leash, tried, due: pose.gameTime + CAMP_DEPARTURE_CUTOFF - pose.timeOfDay });
    if (!work || work.job === 'survey') return;
    await action.reportIdleWork?.('before-bed', work, pose.gameTime);
  }
}

export async function walkBackToShelterEntrance(action, entrance) {
  const visited = [];
  const rejected = new Set();
  let fewestSteps = Infinity;
  // XJBwnh: charge the stall budget only while we are no closer to the entrance.
  let closest = Infinity;
  const triedGates = new Set();
  for (let stalled = 0; stalled < 12; stalled++) {
    const current = await action('observe');
    if (atShelterEntrance(current, entrance)) break;
    // YpcUza: a timber trip can end in a pond. Reach the bank before planning the walk home.
    if (current.inWater) {
      if (!await swimToDryGround(action, current, false, entrance)) break;
      continue;
    }
    const center = feet(current);
    const remaining = Math.hypot(...center.map((n, axis) => n - entrance[axis]));
    if (remaining < closest) {
      closest = remaining;
      stalled = 0;
    }
    visited.push(center);
    // aJY3eQ: the way back up can start by walking away from the house. Aim for the actual doorway.
    // 2lqNYW: a supply trip can end 32 blocks from the door. Include it in the route search.
    // eYdvLK: include the ground below the entrance and the space above it, even from the quarry floor.
    const span = (axis, radius, margin = 0) =>
      2 * Math.min(32, Math.max(radius, Math.abs(center[axis] - entrance[axis]) + margin)) + 1;
    const size = [span(0, 16), span(1, 9, 1), span(2, 16)];
    const volume = await action('get_blocks', { center, size, format: 'json' });
    // fJxMAW: fenced in at a village pen, steps pace without getting closer. Open the nearest gate and walk out.
    const gate = stalled >= 2 ? nearestFenceGate(volume?.cells, [current.position.x, current.position.y, current.position.z], triedGates) : undefined;
    if (gate) {
      triedGates.add(String(gate));
      if (await openFenceGate(action, gate)) { stalled = 0; continue; }
    }
    // Going around a cliff can shorten the walk while the house gets farther away.
    const plannedRoute = path => {
      if (path.length < fewestSteps) {
        fewestSteps = path.length;
        stalled = 0;
      }
    };
    if (volume?.cells && !volume.stats?.unloadedChunks
        && await stepOut(action, current, visited, entrance, 'surface', rejected, undefined, undefined, 90,
          { volume, exactTargets: [entrance], longDryRoute: true, plannedRoute })) continue;
    if (await stepOut(action, await action('observe'), visited, entrance, 'surface', rejected)) continue;
    // 4AJgQ8: when the walk home starts in a pit, build a step up to a surveyed exit.
    if (center[1] + 1 < entrance[1]) await climbWithEarth(action, await action('observe'));
  }
}

async function prepareCampWithCover(action, craft, camp,
  { reportScouting, chooseCampSupplies, chooseMiningTarget, prepareStoneKit = true, stoneRange } = {}) {
  const player = await action('observe');
  if (!player?.onGround || player.inWater || player.dead || player.health < 14
      || player.timeOfDay >= CAMP_DEPARTURE_CUTOFF || shelterWorkThreatened(player)) return;
  let stock = await action('get_inventory');
  // 7a7A5Q: check the shelter's reachable chest for the first meal before foraging outdoors.
  if (dogMealCount(stock) < 2 && await packCampChestMeals(action, camp, { allowReentry: false })) {
    stock = await action('get_inventory');
  }
  const needFood = dogMealCount(stock) < 2;
  const wantsStoneKit = prepareStoneKit
    && (!count(stock, STONE_PICKAXE) || !count(stock, FURNACE)) && count(stock, PICKAXE);
  let canMakeStoneKit = wantsStoneKit && (camp.table || count(stock, 'minecraft:crafting_table'));
  const spareDaylight = !needFood && safeIdleWork(player);
  if (!needFood && !canMakeStoneKit && !spareDaylight) return;
  const { bed, door, entrance } = camp;
  const inside = [2 * door[0] - entrance[0], door[1], 2 * door[2] - entrance[2]];
  if (!await leaveShelter(action, camp)) return;
  let failure;
  try {
    await reportScouting?.(prepareStoneKit
      ? 'Use daylight to collect food and stone near the shelter.'
      : 'Use daylight to find food for Mushroom near the shelter.');
    if (spareDaylight) {
      await workOutsideShelter(action, entrance);
      // 4rQjyM: the workbench stayed at the first camp. Wood from this trip makes another.
      if (wantsStoneKit && !canMakeStoneKit) {
        canMakeStoneKit = await packQuarryCraftingKit(action, craft, { carriedOnly: true });
      }
    }
    if (canMakeStoneKit) {
      camp.table ??= await placeCampWorkbench(action, camp, false);
    }
    const forageFirst = chooseCampSupplies && needFood && canMakeStoneKit && camp.table && player.food > 6
      ? await chooseCampSupplies(player, { mealPortions: dogMealCount(stock) }, 'forage') === 'forage'
      : needFood;
    if (forageFirst) await forageBesideShelter(action, craft, camp);
    if (canMakeStoneKit && camp.table) {
      // u3reQR: secure meals first, then let the food actually packed decide whether to quarry.
      if (forageFirst) stock = await action('get_inventory');
      await earnStoneKit(action, craft, camp, {
        beforeNight: true, surfaceOnly: dogMealCount(stock) < 2, returnPoint: entrance, chooseMiningTarget, stoneRange,
      });
    }
    if (needFood && !forageFirst) await forageBesideShelter(action, craft, camp);
    // Ya9hjk: no dog food packed, a 30-second food trip found none, and the player watched the door for eight
    // minutes with two spruces and stone a short walk away. Leftover daylight is for camp work either way.
    if (needFood) {
      await walkBackToShelterEntrance(action, entrance);
      await workOutsideShelter(action, entrance);
    }
  } catch (error) {
    failure = { error };
  } finally {
    // V0zyno: the wool/food trip threw 350 blocks from the door and this assert replaced the real error.
    // Still try to get home, but report what actually went wrong first.
    await walkBackToShelterEntrance(action, entrance).catch(() => {});
    const home = await enterShelter(action, { door, inside }).catch(() => false);
    if (failure) throw failure.error;
    assert.ok(home, 'Could not return through the shelter door before bedtime');
  }
}

export async function findOwnedReplacement(action, fallen, confirmReplacement) {
  const dogs = await action('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
  return ownedReplacement(dogs, fallen, await confirmReplacement?.(fallen));
}

function ownedReplacement(dogs, fallen, verified) {
  const owned = dogs?.entities.filter(dog => dog.health > 0
    && (dog.tameable?.ownedByPlayer ?? (Boolean(verified) && dog.uuid === verified)));
  return owned?.length === 1 && owned[0].uuid && owned[0].uuid !== fallen ? owned[0] : undefined;
}

async function recoverMissingFieldBed(action, camp, player, triedDrops) {
  if (!safeCompanionWait(player)) return;
  let bedItem = (await action('get_inventory'))?.slots.find(stack => VANILLA_BED.test(stack.id));
  if (!bedItem) {
    const drops = await action('get_entities', { type: 'item', radius: 5 });
    const [x, y, z] = camp.bed;
    const drop = drops?.entities.find(entity => VANILLA_BED.test(entity.item?.id)
      && !triedDrops.has(entity.id) && Math.hypot(entity.pos[0] - x - 0.5, entity.pos[2] - z - 0.5) < 3.2
      && Math.abs(entity.pos[1] - y) <= 1);
    if (!drop) return;
    const [dx, dy, dz] = drop.pos.map(Math.floor);
    const footing = await action('get_blocks', { center: [dx, dy, dz], size: [1, 3, 1], format: 'json' });
    if (footing?.stats?.unloadedChunks || !footing?.cells.some(cell => cell.x === dx && cell.y === dy - 1
        && cell.z === dz && hasDrySupport(cell.b))
        || footing.cells.some(cell => cell.y >= dy && isWaterColumnBlock(cell.b))) return;
    triedDrops.add(drop.id);
    await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: 40 });
    bedItem = (await action('get_inventory'))?.slots.find(stack => VANILLA_BED.test(stack.id));
    // 026zEc: horizontal arrival can precede the last step down and the pickup.
    if (!bedItem && await settleOnDryStep(action, [dx, dy, dz])) {
      bedItem = (await action('get_inventory'))?.slots.find(stack => VANILLA_BED.test(stack.id));
    }
    if (!bedItem || !safeCompanionWait(await action('observe'))) return;
  }
  const replacement = await placeBeside(action, bedItem.id, { required: false });
  if (replacement) camp.bed = replacement;
}

async function useNativeBed(action, bed, onMissing) {
  // 18BaSe: a bed works from any visible face, including its side from lower ground.
  const use = await action('interact_block', { pos: bed });
  if (use?.screenOpened === 'InBedChatScreen') return true;

  // The Use packet can succeed while the player stays standing, or the sleep
  // screen can arrive after the reply. Only retry on the same observed bed.
  await setTimeout(350);
  const standing = await action('observe');
  if (standing?.screen === 'InBedChatScreen') return true;
  if (!standing?.inWorld || standing.dead || standing.screen || !isBedtime(standing)) return false;

  const [x, y, z] = bed;
  const nearby = await action('get_blocks', { center: bed, size: [3, 1, 3], format: 'json' });
  if (!nearby?.cells || nearby.stats?.unloadedChunks) return false;
  const block = nearby.cells.find(cell => cell.x === x && cell.y === y && cell.z === z)?.b;
  if (!VANILLA_BED.test(block)) {
    await onMissing?.(standing);
    return false;
  }
  const halves = nearby.cells.filter(cell => cell.b === block && cell.y === y
    && Math.abs(cell.x - x) + Math.abs(cell.z - z) === 1);
  if (halves.length !== 1) return false;
  const other = halves[0];
  const alternate = [other.x, y, other.z];
  // NWGb8i, p0xE54: try the other half if close enough, then clear the view to a half we can use.
  const tryOther = withinBedReach(standing, alternate);
  const pos = tryOther ? alternate : bed;
  let retry = tryOther ? await action('interact_block', { pos }) : use;
  if (use?.status === 'blocked' && retry?.status === 'blocked' && withinBedReach(standing, pos)
      && await clearBlockSightline(action, pos)) {
    retry = await action('interact_block', { pos });
  } else if (!tryOther) return false;
  if (retry?.screenOpened === 'InBedChatScreen') return true;
  await setTimeout(350);
  return (await action('observe'))?.screen === 'InBedChatScreen';
}

// EDdKLH: guessing one step at a time paced a terrace above the bed for 64 seconds while the same survey
// held a 13-step way down. Walk back to a placed block along a whole surveyed route into reach of it.
// Guess a step only when the survey shows no route.
async function stepBackTo(action, player, visited, block, reach, ground, rejectedSteps, { allowTwoBlockDrop, ...options } = {}) {
  const near = [-3, -2, -1, 0, 1, 2, 3];
  const stances = near.flatMap(dx => [-1, 0, 1].flatMap(dy => near
    .filter(dz => (dx || dz) && Math.hypot(dx, dy, dz) <= reach)
    .map(dz => [block[0] + dx, block[1] + dy, block[2] + dz])));
  const volume = await action('get_blocks', { center: feet(player), size: [23, 15, 23], format: 'json' });
  if (!volume) return false;
  return await stepOut(action, player, visited, block, 'surface', rejectedSteps, undefined, undefined, 90,
      // s5i2ax: the quarry stair ends two blocks above the path back to the table.
      { volume, exactTargets: stances, longDryRoute: true, checkDropExit: allowTwoBlockDrop,
        allowTwoBlockDrop: allowTwoBlockDrop && block[1] < feet(player)[1] })
    || stepOut(action, player, visited, block, ground, rejectedSteps, undefined, undefined, 90, options);
}

// Recheck the player after entering the room or reaching the bed.
export async function walkIntoBedReach(action, bed, { door, entrance } = {}, from) {
  // EdeMKX: if pushed back outside, cross the doorway again before walking to the bed.
  if (door && entrance && from) {
    const [x, , z] = feet(from);
    const dx = entrance[0] - door[0], dz = entrance[2] - door[2];
    if ((x - door[0]) * dx + (z - door[2]) * dz > 0) {
      return enterShelter(action, { door, inside: [door[0] - dx, door[1], door[2] - dz] });
    }
  }
  await action('go_to', { pos: [bed[0], bed[1], bed[2]], stopDistance: 1.8, maxTicks: 60 });
  const player = await action('observe');
  return Boolean(player?.inWorld && withinBedReach(player, bed));
}

function withinBedReach({ position }, bed) {
  const { x, y, z } = position ?? {};
  return Math.hypot(x - bed[0] - 0.5, y - bed[1], z - bed[2] - 0.5) <= BED_REACH;
}

// THJaIu: the bridge reports rain for both showers and thunderstorms. Let the bed decide
// once before leaving camp for daylight work. Only a native sleep screen defers the work.
export async function tryRainyCampBed(action, bed) {
  const player = await observeAfterLanding(action);
  if (!player?.raining || player.dimension !== 'minecraft:overworld' || player.screen
      || player.timeOfDay >= EARLIEST_NATIVE_BEDTIME || !safeCompanionWait(player)
      || !withinBedReach(player, bed)) return false;
  const stock = await action('get_inventory');
  if (!stock?.slots || !dogMealCount(stock)) return false;
  return useNativeBed(action, bed);
}

async function prepareForCampSleep(action, camp, craft, fallen, prepareStoneKit, housePlanks) {
  // FmGYBI: the bed approach below uses native reach, including from a lower terrace.
  if (!camp.door && !fallen) await provisionCampBeforeSleep(action, craft, camp, prepareStoneKit, housePlanks);
  // ZbX4Jp: if the camp bed is gone and we are carrying a bed, put it down before waiting for sleep.
  const carriedBed = (await action('get_inventory'))?.slots.find(stack => VANILLA_BED.test(stack.id));
  if (carriedBed) {
    const site = await action('get_blocks', { center: camp.bed, size: [1, 1, 1], format: 'json' });
    if (site?.cells && !site.stats?.unloadedChunks && !site.cells.some(cell => VANILLA_BED.test(cell.b))) {
      camp.bed = await placeBeside(action, carriedBed.id);
    }
  }
  await action('look', { pitch: 4 });
}

async function prepareCampTorches(action, player, bed, sheltered) {
  const torch = 'minecraft:torch';
  const stock = await action('get_inventory');
  if (!hasShelterLightingSupplies(stock) || count(stock, torch) === 1) return;
  // f0AnHA: make missing torches while there's time to smelt one log and pack the furnace before dusk.
  const smelt = FIELD_CAMP_WORK_END - player.timeOfDay >= FURNACE_COOK_TICKS + CAMP_FURNACE_HANDLING_TICKS
    && Boolean(usableQuarryPickaxe(stock));
  // uhm8s8: use spare daylight even in a lit shelter to pack a first batch of travel torches.
  if (sheltered) {
    if (count(stock, torch)) return;
    await lightPassage(action, { smelt, reserve: 1, placeTorch: async () => undefined });
    return count(await action('get_inventory'), torch) > 0;
  }
  const placeTorch = async (act, _here, cells) => {
    // B3gdHm: if the saved half has no usable torch site, try the other half.
    const anchor = cells.find(({ x, y, z, b }) => x === bed[0] && y === bed[1] && z === bed[2] && VANILLA_BED.test(b));
    const other = anchor && cells.find(({ x, y, z, b }) => b === anchor.b && y === anchor.y
      && Math.abs(x - anchor.x) + Math.abs(z - anchor.z) === 1);
    if (!other) return;
    const current = await act('observe');
    if (!safeToLightShelter(current)) return;
    // M7fs63: light the bed from here rather than stepping onto a blocked torch target.
    // VD7Bht: include adjacent torch sites that clear the player and pass native reach.
    const spots = nearbyBuildingSpots(cells, current.position, false, true);
    // dGYZTg: when neither bedside works, light the camp from one block farther out.
    const level = spots.filter(([, y]) => y === anchor.y);
    const steps = ([x, , z], half) => Math.abs(x - half.x) + Math.abs(z - half.z);
    const candidates = [
      ...level.filter(pos => steps(pos, anchor) === 1),
      ...level.filter(pos => steps(pos, other) === 1),
      ...level.filter(pos => Math.min(steps(pos, anchor), steps(pos, other)) === 2),
    ];
    for (const pos of candidates) {
      if (!(await askReach(act, { pos, operation: 'place' })).ok) continue;
      if (!await hold(act, torch, { allowConsumed: true })) return;
      const placement = await act('place_block', { pos });
      // lDaJAd: a click can activate the bed and leave air. Try the next reachable side.
      if (placement?.placed === false && placement.blockAtPos === 'minecraft:air') continue;
      return pos;
    }
  };
  return lightPassage(action, { smelt, placeTorch });
}

export async function adoptAtNight(action, camp, craft,
    { fallen, priorDog, confirmReplacement, prepareStoneKit = true, sleepStarted = false,
      shelterPolicy, offerShelterMeal, replaceFieldCamp, housePlanks = 0 } = {}) {
  if (!sleepStarted) await prepareForCampSleep(action, camp, craft, fallen, prepareStoneKit, housePlanks);

  const idleJobs = new Set();
  let starvingMeals = 0;
  let shelterWorkInterrupted = false;
  let mealTrips = 0;
  // ZZpzuB: a new bearing can still lead to the same hillside. Remember the first search.
  const pastureTrail = [];
  const bedApproach = [];
  const rejectedBedSteps = new Set();
  const triedBedDrops = new Set();
  // 2oVF9Y: a displaced field bed is still usable after a safe pickup and replacement.
  const onMissingBed = player => recoverMissingFieldBed(action, camp, player, triedBedDrops);
  let nextDaylightBedCheck = 0;
  let doorBedWalks = 0;
  let bedBlockerFights = 0;
  let attemptsRemaining = 180;
  let lastDaylight;
  let lastDusk;
  let finishingBed = false;
  const bedAction = (...args) => finishingBed
    ? withControllerWheel('finishing the dusk wait at the bed', () => action(...args)) : action(...args);
  let wakeBy;
  // s9LukS: Once sleep starts, give it its own bounded wait through waking.
  const sleepTimeoutMs = 90_000;
  while (attemptsRemaining > 0 || wakeBy !== undefined) {
    const { bed, door, entrance } = camp;
    const player = await bedAction('observe');
    finishingBed = false;
    const sleeping = player?.screen === 'InBedChatScreen';
    if (sleeping) wakeBy ??= performance.now() + sleepTimeoutMs;
    if (!player || sleeping) {
      lastDusk = undefined;
      if (wakeBy === undefined) attemptsRemaining--;
      else if (performance.now() >= wakeBy) break;
      await setTimeout(500);
      continue;
    }
    wakeBy = undefined;
    // JfF9C8: the native timer can close a healthy world between two camp checks.
    if (player.inWorld === false && !player.dead) throw new Error('The world closed while waiting beside the bed');
    assert.ok(player.inWorld && !player.dead && player.health > 4, 'Lost a safe position beside the bed');
    // The last crafting interaction can reopen its screen after a close (qgpO1c).
    // Leave sleeping alone above and clear any other screen before taking the next camp action.
    if (player.screen) {
      lastDusk = undefined;
      if (attemptsRemaining-- <= 0) break;
      await action('stop', { closeScreen: true });
      await setTimeout(500);
      continue;
    }
    // SrUc0z: get back on dry ground before waiting or walking toward the bed.
    if (player.inWater && attemptsRemaining > 0) {
      lastDaylight = lastDusk = undefined;
      attemptsRemaining--;
      assert.ok(await swimToDryGround(action, player, false, bed), 'Could not swim ashore to return to the bed');
      continue;
    }
    const bedtime = isBedtime(player);
    const inReach = withinBedReach(player, bed);
    // KuS17p: keep the advancing dusk wait and its first bed use together. A stalled clock
    // or lost footing leaves the watcher free to help, and native combat still runs.
    const dusk = inReach && player.onGround && !player.inWater && !player.onFire
      && player.dimension === 'minecraft:overworld' && player.timeOfDay >= FIELD_CAMP_WORK_END
      && (bedtime || player.timeOfDay < EARLIEST_NATIVE_BEDTIME) ? player.timeOfDay : undefined;
    finishingBed = dusk > lastDusk;
    lastDusk = bedtime ? undefined : dusk;
    const dogs = await bedAction('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
    const expected = priorDog ?? fallen;
    const original = priorDog && dogs?.entities.find(entity => entity.uuid === priorDog && entity.health > 0);
    const pup = original || (expected ? ownedReplacement(dogs, expected, await confirmReplacement?.(expected))
      : dogs?.entities.find(entity => entity.name === 'Mushroom'));
    const inventory = pup ? await action('get_inventory') : null;
    if (inventory && (priorDog || inventory.slots.some(stack => stack.id === FIELD_GUIDE))) {
      assert.ok(pup.uuid, 'Rebuild the expedition bridge with companion identity support');
      if (door) {
        // AI7b9A: give a passing villager time to clear the sightline before leaving the room.
        await offerShelterMeal?.(pup.uuid, bed, 6, { inPlace: true });
        assert.ok(await leaveShelter(action, { door, entrance }), 'Could not leave the sheltered bed through its door');
      }
      return pup.uuid;
    }
    if (attemptsRemaining === 0) break;
    // 4FPWlV, nh6HbW: use the same threat check at an exposed bed as on the walk to it.
    const exposed = !door && player.threats?.some(t =>
      isImmediateShelterThreat(t) && !isDistantDaylightSpider(player, t));
    // Gsi3MP: at bedtime the bed answered "monsters nearby" for eight minutes while a zombie stood four blocks
    // away; the player never drew the sword. A player clears the zombie that keeps them out of bed.
    const bedBlocker = bedtime && !door && bedBlockerFights < 6 && player.health >= 14
      ? closeBedtimeZombie(player) : undefined;
    if (bedBlocker) {
      bedBlockerFights++;
      attemptsRemaining--;
      if (await engageCloseThreat(action, player, bedBlocker)) continue;
    }
    if (exposed && (!bedtime || player.health <= 14)
        && await retreatFromNearbyMob(action, player, bedApproach, rejectedBedSteps, 7, IDLE_WORK_THREAT_RANGE)) {
      attemptsRemaining--;
      continue;
    }
    const safeWait = !bedtime && safeCompanionWait(player);
    // u6Xa5P: if daylight camp work is safe, so is walking back into range of the field bed.
    const canUseBed = bedtime || safeWait || (!door && !inReach && safeIdleWork(player));
    const nearBed = canUseBed && inReach;
    // A slow native server still needs to reach night. Count stalled waits and
    // failed attempts, while safe daylight at the bed is visibly advancing.
    const daylight = safeWait && nearBed && player.dimension === 'minecraft:overworld'
      && player.timeOfDay < EARLIEST_NATIVE_BEDTIME ? player.timeOfDay : undefined;
    if (daylight === undefined || daylight <= (lastDaylight ?? -1)) attemptsRemaining--;
    lastDaylight = daylight;
    // NzYf5U, inH5oE: resume camp work once each time it becomes safe to leave shelter again.
    if (door && !expected && !pup && inReach && player.timeOfDay < CAMP_DEPARTURE_CUTOFF) {
      if (!safeWait) {
        shelterWorkInterrupted = true;
      } else if (shelterWorkInterrupted) {
        shelterWorkInterrupted = false;
        await prepareShelteredCamp(action, craft, camp, shelterPolicy);
        continue;
      }
    }
    // kOI9D6, 9Ls1tv, lGvuCu: pack carried wood at the bed even when going outside is unsafe.
    if (craft && !fallen && inReach && !bedtime && !idleJobs.has('quarry-kit')
        && player.dimension === 'minecraft:overworld' && player.timeOfDay < FIELD_CAMP_WORK_END
        && safeCompanionWait(player, { inPlace: true }) && !player.threats?.some(threat => threat.distance <= 8)) {
      idleJobs.add('quarry-kit');
      const stock = await action('get_inventory');
      // qY1OyJ: a stone pick can also wear out away from the camp workbench.
      const { planksNeeded, needsSticks } = quarryCraftingSupplies(stock);
      if ((count(stock, PICKAXE) || count(stock, STONE_PICKAXE)) && planksNeeded
          && await packQuarryCraftingKit(action, craft, { camp: bed, carriedOnly: true })) {
        // a9mW3M: reconsider tool upgrades when we make more sticks.
        if (needsSticks) idleJobs.delete('camp-upgrade');
        continue;
      }
    }
    if (canUseBed) {
      // Return to the placed bed while the route is still dry and light (xnuGEQ).
      if (!door && !nearBed) {
        bedApproach.push(feet(player));
        // VARtbS: after a stone quarry the player paced a three-block-deep pit for 157 s, 4 blocks from the bed,
        // because no surveyed walk led out. Pacing is the cue to do what a player does: dig and pillar toward the bed.
        // bWLI8F: recover as soon as walking fails, just as when walking in circles.
        if (!scoutingDetour(bedApproach)
            && await stepBackTo(action, player, bedApproach, bed, 2.5, 'surface', rejectedBedSteps)) continue;
        bedApproach.length = 0;
        // DJmjsE: when circling on an island on the way home, wade to open ground before digging.
        const shore = await action('get_blocks', { center: feet(player), size: [23, 15, 23], format: 'json' });
        if (shore?.cells && !shore.stats?.unloadedChunks
            && await wadeOut(action, player, shore.cells, feet, []) !== undefined) continue;
        const target = [bed[0] + 0.5, bed[1], bed[2] + 0.5];
        const reached = await tunnelTowardCompanion(action, async () => {
          const at = (await action('observe'))?.position;
          return at && { pos: target, distance: Math.hypot(target[0] - at.x, target[1] - at.y, target[2] - at.z) };
        }, 32);
        if (reached) continue;
      } else if (door && !inReach && doorBedWalks++ < 12 && await walkIntoBedReach(action, bed, camp, player)) {
        // VXEsRf: a sheltered bed's first tile inside the door sat 3.2 blocks from the bed, so every
        // "use bed" answered "too far away" for 15 minutes. A player steps next to the bed first.
        continue;
      } else if (bedtime && await useNativeBed(bedAction, bed, door ? undefined : onMissingBed)) {
        wakeBy = performance.now() + sleepTimeoutMs;
        await setTimeout(500);
        continue;
      } else if (safeWait && nearBed) {
        // l3GDLq: verify the field bed still exists before spending the daylight waiting beside it.
        if (!door && replaceFieldCamp && player.gameTime >= nextDaylightBedCheck) {
          nextDaylightBedCheck = player.gameTime + 200;
          const survey = await bedAction('get_blocks', { center: bed, size: [1, 1, 1], format: 'json' });
          if (survey?.cells && !survey.stats?.unloadedChunks && !survey.cells.some(cell => VANILLA_BED.test(cell.b))) {
            finishingBed = false;
            lastDusk = undefined;
            await onMissingBed(player);
            if (camp.bed === bed) {
              const current = await action('observe');
              if (safeCompanionWait(current) && !isBedtime(current)) await replaceFieldCamp(camp);
            }
            continue;
          }
        }
        // B0FzLw: the player waited 25 minutes at the bed while food fell from 7 to 0, holding one raw rabbit
        // kept for a dog not yet adopted. A starving player eats the last food; Mushroom's portion can be hunted later.
        if (starvingMeal(player) && starvingMeals++ < 3) {
          const meal = expeditionPlayerMeal(await action('get_inventory'));
          if (meal && await eatExpeditionMeal(action, player, meal)) {
            idleJobs.add('meal');
            continue;
          }
        }
        // 3K7scS, 9Sy2NK, ZWYyz8: eat a prepared meal below the regeneration threshold, keeping Mushroom's portion.
        if (player.food < 18 && daylight < FIELD_CAMP_WORK_END && !idleJobs.has('meal')
            // KC4fYJ: distant mobs out of sight shouldn't interrupt a meal at camp.
            && !player.threats?.some(threat => threat.distance <= EXTENDED_RETREAT_DISTANCE && isImmediateShelterThreat(threat))) {
          idleJobs.add('meal');
          // GuBVgw: eat spare ready-to-eat food, including fruit, before waiting for bed.
          const campMeal = stock => dogMealCount(stock) > 1
            && [...PREPARED_FOOD, ...PRODUCE, GOLDEN_CARROT, MUTTON].find(item => count(stock, item));
          let meal = campMeal(await action('get_inventory'));
          // qFgEbl: cook a spare raw meal with carried supplies before waiting hungry at the bed.
          if (meal === MUTTON && craft && !fallen) {
            await cookAtCamp(action, craft);
            meal = campMeal(await action('get_inventory'));
          }
          if (meal && meal !== MUTTON && await eatExpeditionMeal(action, player, meal)) continue;
        }
        // 60MSsz: a desert field camp stood idle for six daylight minutes with nothing for Mushroom to eat, then the
        // morning rabbit chase ran out of tries. A player who has no dog food uses the daylight to find some.
        // xRuen0: if we came back empty with time to go out and back, try a different direction.
        const maxAttempts = 28;
        const roundTrip = 2 * maxAttempts * FORAGE_WALK_TICKS;
        const canSearch = !mealTrips || (mealTrips === 1 && daylight + roundTrip < FIELD_CAMP_WORK_END);
        // w56YeK (S0-adopt): a sheltered camp with a door skipped this search, so the player stood at the window
        // for five minutes at food 9/20 with no meal for Mushroom and half the day left. A door is no reason to idle.
        if (!fallen && !priorDog && daylight < FIELD_CAMP_WORK_END && canSearch
            && !dogMealCount(await action('get_inventory'))) {
          await forageExpeditionMeal(action, { camp: bed, maxAttempts, visited: pastureTrail, explorationSector: mealTrips || undefined });
          mealTrips++;
          continue;
        }
        // 3hE218: use a spare torch to light an unlit field camp while daylight is safe.
        if (daylight < FIELD_CAMP_WORK_END && safeToLightShelter(player) && !idleJobs.has('camp-light')) {
          idleJobs.add('camp-light');
          try {
            if (await prepareCampTorches(action, player, bed, Boolean(door))) {
              // NwWBXz: recheck the travel kit after charcoal and torches can use the last sticks.
              idleJobs.delete('quarry-kit');
              continue;
            }
          } catch (error) {
            console.warn('Skipped a camp torch:', error.message);
          }
        }
        if (craft && !fallen && daylight < FIELD_CAMP_WORK_END && !idleJobs.has('camp-upgrade')) {
          idleJobs.add('camp-upgrade');
          const stock = await action('get_inventory');
          // zAan8G: new supplies can fund an axe after the stone kit is complete.
          const upgrade = campUpgrade(stock);
          // cmmTbN: reserve supplies for the stone kit only when we plan to build it.
          const kitPending = prepareStoneKit && (!count(stock, STONE_PICKAXE) || !count(stock, FURNACE));
          // Keep four camp planks after replacing the travel table and paying for the tool.
          const canReplaceTable = count(stock, 'minecraft:crafting_table')
            && carriedWoodInPlanks(stock) >= 4 + 4 + (upgrade === 'minecraft:wooden_axe' ? 3 : 0);
          if (upgrade && !kitPending
              && await openNearbyExpeditionTable(action, { fieldCamp: door ? undefined : camp, spareTableCamp: canReplaceTable ? camp : undefined })) {
            idleJobs.delete('quarry-kit');
            await finishCampUpgrade(action, craft, upgrade);
            continue;
          }
        }
        // Z7L3qH: a zombie hit (8 HP) ended the daylight quarry after two seconds, and the healed player
        // stood by the bed for nine minutes, then ran out of time making the same stone kit after sleeping.
        // A chore cut short by harm gets another turn once the player has recovered.
        // 8Io8ln: behind a door the idle quarry filled the pack with 51 cobblestone and the camp job made a table,
        // then the player stood at the window for five minutes and crafted the stone kit after waking.
        // A player with the stone and a table in hand steps out and makes the kit while it is still light.
        // vZT7ZM (S0-adopt): the trip before the wait dug desert sand, found no stone and came home; adoption plans
        // no stone kit, so the player stood at the window for five minutes. The door camp's first trip already makes
        // the kit at every stage, so its second, farther one does too.
        if ((door || (camp.table && prepareStoneKit)) && craft && !fallen && daylight < CAMP_DEPARTURE_CUTOFF
            && !idleJobs.has('stone-kit')) {
          const stock = await action('get_inventory');
          if ((count(stock, PICKAXE) || count(stock, STONE_PICKAXE))
              && (!count(stock, STONE_PICKAXE) || !count(stock, FURNACE))) {
            idleJobs.add('stone-kit');
            // TRgQby: in a desert the nine-block porch sortie dug four sandstone stairs, found no cobblestone and
            // the job was spent; the player then stood by the window through the daylight. A player who came back
            // empty-handed with daylight left goes farther once, instead of waiting.
            const widen = idleJobs.has('stone-kit-near');
            idleJobs.add('stone-kit-near');
            if (door) await prepareShelteredCamp(action, craft, camp, widen ? { ...shelterPolicy, stoneRange: 40 } : shelterPolicy);
            // wgYjzT: with no door the retry was never allowed, so the player stood at the desert camp from
            // mid-morning to dusk holding a wooden pickaxe. Same rule as the door camp: go farther once.
            else await earnStoneKit(action, craft, camp, { beforeNight: true, stoneRange: widen ? 40 : 9 });
            const kit = await action('get_inventory');
            if ((await action('observe'))?.health < 14
                || (!widen && (!count(kit, STONE_PICKAXE) || !count(kit, FURNACE)))) idleJobs.delete('stone-kit');
            continue;
          }
        }
        // STomoU: even at full hunger, cook a spare batch with ready fuel before waiting for bed.
        if (craft && !fallen && player.food >= 18 && daylight < FIELD_CAMP_WORK_END
            && !idleJobs.has('spare-meal') && safeCampCooking(player)) {
          idleJobs.add('spare-meal');
          if (await cookAtCamp(action, craft, { readyFuelOnly: true })) continue;
        }
        action.reportStationary?.('before-bed', player.gameTime);
      }
    }
    if (bedtime) finishingBed = false;
    if (camp.bed !== bed) continue;
    const job = await action.idlePulse?.('before-bed', player, {
      ...(!door && { anchor: [bed[0] + 0.5, bed[1], bed[2] + 0.5] }),
      // iTfLsi: use daylight for safe field errands even when adoption skips the stone kit.
      // EXrQLd, caHpSL: allow dry daylight errands up to two blocks beyond bed reach, then walk back to sleep.
      leash: door ? 0 : BED_REACH + 2, lookOnly: Boolean(door),
      due: player.gameTime + Math.max(0, EARLIEST_NATIVE_BEDTIME - player.timeOfDay), tried: idleJobs, housePlanks,
    });
    // TfWiGt, EMp7fp, tJRaKZ: retry camp work after gaining supplies or clearing a blocked sightline.
    if (job?.broken || job?.gathered > 0 || job?.mined > 0) {
      idleJobs.delete('quarry-kit');
      idleJobs.delete('camp-upgrade');
      idleJobs.delete('camp-light');
      // VHAbxO: fresh supplies can fuel a batch that was impossible before the errand.
      idleJobs.delete('spare-meal');
    }
    if (job) continue;
    // The next observation still owns sleeping or reacting to Mushroom.
    await setTimeout(exposed || player.timeOfDay >= 23_460 || !dogs ? 500 : 4500);
  }
  throw new Error('No native night sleep and adoption within the test window');
}

function carriedTool(stock, kind, tiers = TOOL_TIERS) {
  return tiers.map(tier => `minecraft:${tier}_${kind}`)
    .find(id => stock.slots.some(stack => stack.id === id && durability(stack) > 0));
}

// rOG3g6: optional mining must leave enough of the pick we will actually use to get home.
export function campMiningPick(stock) {
  const id = carriedTool(stock, 'pickaxe');
  if (!id) return;
  const uses = Math.max(...stock.slots.filter(stack => stack.id === id).map(durability));
  if (uses > PICKAXE_EXIT_RESERVE) return { id, cuts: uses - PICKAXE_EXIT_RESERVE };
}

async function equipCarriedTool(action, stock, kind, tiers = TOOL_TIERS) {
  const tool = carriedTool(stock, kind, tiers);
  if (!tool) return false;
  if (stock.mainHand?.id !== tool) await hold(action, tool);
  return true;
}

export async function selectBreakingTool(action, block, requirePickaxe = false) {
  const kind = DIGGABLE.test(block) ? 'shovel' : (requiresPickaxe(block) || requirePickaxe) ? 'pickaxe'
    : CHOPPABLE.test(block) || WOODEN_DOOR.test(block) || WOODEN_FENCE.test(block) ? 'axe' : null;
  if (!kind && block !== 'minecraft:leaf_litter') return true;
  const stock = await action('get_inventory');
  let tiers = TOOL_TIERS;
  if (block === 'minecraft:obsidian') tiers = TOOL_TIERS.slice(0, 2);
  else if (/(?:diamond|redstone|gold)_ore$/.test(block)) tiers = TOOL_TIERS.slice(0, 3);
  else if (/(?:iron|lapis)_ore$/.test(block)) tiers = TOOL_TIERS.slice(0, 4);
  if (kind && await equipCarriedTool(action, stock, kind, tiers)) return true;
  if (kind === 'pickaxe') return false;
  // A hand can break these blocks if the matching tool is unavailable.
  if (!stock.mainHand?.maxDamage) return true;
  const slot = handSlot(stock);
  if (slot === undefined) return false;
  return Boolean(await action('select_slot', { slot }));
}

export async function aimAtBlock(action, aim) {
  await action('look', aim);
  await setTimeout(80);
  return (await action('observe'))?.crosshair;
}

export async function sightExposedIron(action, walk) {
  const player = await action('observe');
  if (!player?.position) return false;
  const { x, y, z } = player.position;
  const iron = 'minecraft:iron_ore';
  // NkZPeZ: the first 24 hits can all be buried. Rank a full scan before choosing where to walk.
  const scan = await action('scan_blocks', { blocks: ['iron_ore'], radius: 12, max: 256 });
  const positions = scan?.matches?.find(match => match.name === iron)?.positions ?? [];
  const horizontalDistance = ([oreX, , oreZ]) => Math.hypot(oreX + 0.5 - x, oreZ + 0.5 - z);
  // A nearby vein below the floor may be visible to the scan but inaccessible from this level.
  const approaches = [...positions].sort((first, second) => Math.abs(first[1] - y) - Math.abs(second[1] - y)
    || horizontalDistance(first) - horizontalDistance(second));
  for (const pos of approaches.slice(0, 6)) {
    if (await walk(pos, 3, { allowAlternate: true }) && (await aimAtBlock(action, { at: pos }))?.block === iron) {
      return true;
    }
  }
  return false;
}

export async function breakVisible(action, pos, aim = { at: pos }, {
  allowHandRock = false, clearNearbyLeaves = false, requirePickaxe = false, expectedBlock, requireFooting,
} = {}) {
  let hit = await aimAtBlock(action, aim);
  if (clearNearbyLeaves && hit?.pos && String(hit.pos) !== String(pos) && /_leaves$/.test(hit.block)
      && Math.hypot(...hit.pos.map((coordinate, axis) => coordinate - pos[axis])) <= 2
      && (await action('break_block', { pos: hit.pos, maxTicks: 30 }))?.broken) {
    hit = await aimAtBlock(action, aim);
  }
  const [x, y, z] = pos;
  // lhfSIs: when the block above or below hides the center, aim at the opposite edge of the near face.
  const vertical = hit?.pos?.[0] === x && hit.pos[2] === z ? hit.pos[1] - y : 0;
  const adjacent = Math.abs(vertical) === 1;
  // RWFOUU: a branch between us and the work surface can hide the center but leave its lower face clear.
  const canopy = clearNearbyLeaves && hit?.pos?.[1] > y && /_leaves$/.test(hit.block);
  if ((adjacent || canopy || hit?.type === 'entity') && String(aim.at) === String(pos)) {
    const player = await action('observe');
    if (!player?.inWorld || !player.onGround || player.dead || !player.position) return null;
    const dx = x + 0.5 - player.position.x;
    const dz = z + 0.5 - player.position.z;
    const sideX = Math.abs(dz) > Math.abs(dx) ? 0.4 : 0;
    const sideZ = sideX ? 0 : 0.4;
    // f8SV8M, uXIBSa: aim around the obstruction from the same footing before swinging.
    const edges = adjacent
      ? [[Math.max(-0.48, Math.min(0.48, -dx)), -0.3 * vertical, Math.max(-0.48, Math.min(0.48, -dz))]]
      : [[0, -0.4, 0], [sideX, 0, sideZ], [-sideX, 0, -sideZ], [0, 0.4, 0]];
    for (const [offsetX, offsetY, offsetZ] of edges) {
      const toX = dx + offsetX;
      const toZ = dz + offsetZ;
      hit = await aimAtBlock(action, {
        yaw: Math.atan2(-toX, toZ) * 180 / Math.PI,
        pitch: -Math.atan2(y + 0.5 + offsetY - player.position.y - 1.62, Math.hypot(toX, toZ)) * 180 / Math.PI,
      });
      if (String(hit?.pos) === String(pos)) break;
    }
  }
  if (hit?.pos?.join(',') !== pos.join(',') || (expectedBlock && hit.block !== expectedBlock)) return null;
  const hasTool = await selectBreakingTool(action, hit.block, requirePickaxe);
  const canBreakByHand = allowHandRock && (SCOUTING_ROCK.test(hit.block) || TERRACOTTA_OR_SANDSTONE.test(hit.block));
  if (!hasTool && !canBreakByHand) return null;
  const maxTicks = !hasTool || hit.block === 'minecraft:obsidian' ? 240 : 115;
  if (requireFooting) {
    // kQXM7d: the original floor can still be in reach after a bolt knocks us off it.
    const player = await action('observe');
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
        || String(dugoutFeet(player)) !== String(requireFooting)) {
      return { broken: false, reason: 'interrupted: left the planned footing' };
    }
  }
  const result = await action('break_block', { pos, maxTicks });
  if (!result && await finishObservedBreak(action, pos, block => block === hit.block)) return { broken: true };
  return result;
}

async function recoverLowFurnaceFace(action, furnace, player) {
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
      || player.threats?.some(threat => threat.distance <= 6)) return null;
  const { x, y, z } = player.position;
  const [fx, fy, fz] = furnace;
  const offsetX = x - (fx + 0.5);
  const offsetZ = z - (fz + 0.5);
  const faceX = Math.abs(offsetX) > Math.abs(offsetZ);
  const dx = fx + 0.5 + (faceX ? 0.495 * Math.sign(offsetX) : 0) - x;
  const dz = fz + 0.5 + (faceX ? 0 : 0.495 * Math.sign(offsetZ)) - z;
  const aim = { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
    pitch: -Math.atan2(fy + 0.45 - (y + 1.62), Math.hypot(dx, dz)) * 180 / Math.PI };
  const hit = await aimAtBlock(action, aim);
  if (hit?.block === FURNACE && String(hit.pos) === String(furnace)) return breakVisible(action, furnace, aim);
  if (!/^minecraft:(?:grass_block|\w+_log)$/.test(hit?.block ?? '')) return null;
  const [blockX, blockY, blockZ] = hit.pos;
  const [px, py, pz] = feet(player);
  if (blockY !== py || blockY !== fy || (blockX === px && blockZ === pz)
      || Math.abs(blockX - fx) + Math.abs(blockZ - fz) !== 1) return null;
  const ground = await action('get_blocks', { center: [blockX, blockY - 1, blockZ], size: [3, 3, 3], format: 'json' });
  const footing = ground?.cells?.find(cell => cell.x === blockX && cell.y === blockY - 1 && cell.z === blockZ);
  if (!hasDrySupport(footing?.b) || ground.stats?.unloadedChunks
      || ground.cells.some(cell => /:(?:water|lava|powder_snow|fire|soul_fire|sand|red_sand|gravel)$/.test(cell.b))) return null;
  if (!(await breakVisible(action, hit.pos, aim))?.broken) return null;
  return breakVisible(action, furnace, aim);
}

export async function recoverPlacedFurnace(action, furnace) {
  const before = count(await action('get_inventory'), FURNACE);
  const clearLeaves = { clearNearbyLeaves: true };
  let removal = await breakVisible(action, furnace, undefined, clearLeaves);
  if (!removal?.broken) {
    let player = await action('observe');
    const hit = player?.crosshair;
    const [x, y, z] = furnace;
    const position = player?.position;
    const outOfReach = position && Math.hypot(x + 0.5 - position.x, y + 0.5 - position.y - 1.62,
      z + 0.5 - position.z) > 4;
    if (!outOfReach) {
      // 0nUq5F, LywvQo: cut the plant hiding the furnace before walking around it.
      if (hit?.pos && (TALL_COVER.test(hit.block) || /^minecraft:(?:short_grass|fern|bamboo)$/.test(hit.block))
          && (await breakVisible(action, hit.pos))?.broken) {
        removal = await breakVisible(action, furnace, undefined, clearLeaves);
      } else if (hit?.block === 'minecraft:grass_block' || /_(?:leaves|log)$/.test(hit?.block ?? '')) {
        removal = await recoverLowFurnaceFace(action, furnace, player);
      }
    }
    // If the sightline stays blocked, look for another supported side of the furnace.
    const obstructed = (hit?.pos && String(hit.pos) !== String(furnace)) || hit?.type === 'entity' || hit?.entity === DOG;
    if (!removal?.broken && (outOfReach || obstructed)) {
      const stances = [y, y - 1, y + 1].flatMap(footY => [
        [x - 1, footY, z], [x + 1, footY, z], [x, footY, z - 1], [x, footY, z + 1],
      ]);
      const visited = [];
      const rejected = new Set();
      for (let attempt = 0; attempt < 6; attempt++) {
        if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.health < 14
            || player.threats?.some(threat => threat.distance <= 6)) return false;
        visited.push(feet(player));
        const exactTargets = stances.filter(pos => !visited.some(tile => String(tile) === String(pos)));
        if (!exactTargets.length || !await stepOut(action, player, visited, furnace, 'elevation',
          rejected, undefined, undefined, 65, { exactTargets })) return false;
        removal = await breakVisible(action, furnace, undefined, clearLeaves);
        if (removal?.broken) break;
        player = await action('observe');
      }
    }
  }
  if (!removal?.broken) return false;
  await action('go_to', { pos: furnace, stopDistance: 0.3, maxTicks: 55 });
  return collectCampFurnace(action, furnace, before);
}

export async function recoverNearbyQuarryFurnace(action) {
  const player = await action('observe');
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
      || player.health < 14 || player.threats?.some(threat => threat.distance <= 6)) return false;
  const scan = await action('scan_blocks', { blocks: ['furnace'], radius: 6, max: 16 });
  const { x, y, z } = player.position;
  const distance = ([fx, fy, fz]) => Math.hypot(fx + 0.5 - x, fy - y, fz + 0.5 - z);
  const furnace = scan?.matches?.find(entry => entry.name === FURNACE)?.positions
    .filter(pos => Math.abs(pos[1] - y) <= 2 && distance(pos) <= 6)
    .sort((first, second) => distance(first) - distance(second))[0];
  return Boolean(furnace && await recoverPlacedFurnace(action, furnace));
}

export async function collectCampFurnace(action, furnace, before) {
  const visited = [];
  const rejected = new Set();
  const triedLeaves = new Set();
  let detouring = false;
  await setTimeout(350);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (count(await action('get_inventory'), FURNACE) > before) return true;
    const drops = await action('get_entities', { type: 'item', radius: 7 });
    const drop = drops?.entities?.find(entity => entity.item?.id === FURNACE && entity.pos
      && Math.hypot(...entity.pos.map((coordinate, axis) => coordinate - furnace[axis] - 0.5)) <= 5);
    if (drop) {
      // ykpvvo: stay on the dry route around a gap or trunk once the direct walk stops.
      const pickup = !detouring && await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: 55 });
      // A walk can end directly above the item or under its branch. Get onto its level to collect it.
      const rise = drop.pos[1] - pickup?.position?.[1];
      const stranded = pickup?.arrived && (rise < -0.5 || rise > 1.5);
      if (!pickup?.arrived && pickup?.reason?.includes('drop of more than 3 blocks')) detouring = true;
      if (detouring || stranded || (!pickup?.arrived && /(?:^|: )blocked by /.test(pickup?.reason ?? ''))) {
        // 9QOXer: the walk can finish in midair directly over the drop.
        const player = await observeAfterLanding(action);
        if (count(await action('get_inventory'), FURNACE) > before) return true;
        if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire || player.health < 14
            || player.threats?.some(threat => threat.distance <= 6)) break;
        if (await clearPickupLeaves(action, pickup, triedLeaves, drop)) continue;
        const here = feet(player);
        visited.push(here);
        const volume = await action('get_blocks', { center: here, size: [15, 9, 15], format: 'json' });
        if (!volume || volume.stats?.unloadedChunks) break;
        // NEVmEH: dry footing beside a drop works too. Pickup reaches one block beyond the player's 0.3 half-width.
        const [dx, dy, dz] = drop.pos;
        const exactTargets = volume.cells.filter(({ x, y, z }) => y + 1 === Math.floor(dy)
          && Math.abs(x + 0.5 - dx) <= 1.3 && Math.abs(z + 0.5 - dz) <= 1.3)
          .map(({ x, y, z }) => [x, y + 1, z]).filter(tile => String(tile) !== String(here));
        if (!await stepOut(action, player, visited, drop.pos, 'elevation', rejected, undefined, undefined, 45,
          { volume, exactTargets })) {
          // RWFOUU: if the trunk blocks pickup, check for a level route under the leaves beside it.
          const open = volume.cells.filter(c => c.y !== here[1] + 1 || !/_leaves$/.test(c.b));
          let step;
          dryWaypoint(open, here, visited, drop.pos, 'elevation', rejected, undefined, exactTargets, {
            searchSteps: 3 - attempt, plannedRoute: route => { step = route[0]; },
          });
          if (!step || step[1] !== here[1]) break;
          const head = [step[0], step[1] + 1, step[2]];
          const leaf = volume.cells.find(c => c.x === head[0] && c.y === head[1] && c.z === head[2] && /_leaves$/.test(c.b));
          if (leaf && !(await action('break_block', { pos: head, maxTicks: 30 }))?.broken) break;
          if (!await stepOut(action, player, visited, step, 'elevation', rejected, undefined, undefined, 45,
            { exactTargets: [step] })) break;
          detouring = true;
        }
      }
    }
    await setTimeout(350);
  }
  return count(await action('get_inventory'), FURNACE) > before;
}

async function moveAwayFromFire(action, hazards) {
  let player = await action('observe');
  if (!player?.inWorld || player.dead) return;
  const tile = feet(player);
  const nearest = hazards.reduce((best, block) => {
    const distance = Math.hypot(block.x - tile[0], block.y - tile[1], block.z - tile[2]);
    return !best || distance < best.distance ? { ...block, distance } : best;
  }, null);
  const away = nearest && [tile[0] + 7 * Math.sign(tile[0] - nearest.x), tile[1],
    tile[2] + 7 * Math.sign(tile[2] - nearest.z)];
  const destination = away && away.join(',') !== tile.join(',') ? away : undefined;
  const visited = [];
  const rejectedSteps = new Set();
  for (let step = 0; step < 3; step++) {
    const here = feet(player);
    if (Math.hypot(...here.map((axis, index) => axis - tile[index])) >= 6) return;
    visited.push(here);
    await stepOut(action, player, visited, destination, undefined, rejectedSteps);
    player = await action('observe');
    if (!player?.inWorld || player.dead) return;
  }
}

const withinPickupDepth = (feetY, dropY) => Math.floor(dropY) >= feetY - 1;
// i8WBac: the pickup box reaches diagonally. Wait for the drop before stepping off the rim.
const withinPickupReach = ({ x, y, z }, pos) => withinPickupWidth([x, y, z], pos) && Math.abs(pos[1] - y) <= 1.8;

export async function collectMineDrop(action, item, bed, protectedGround, triedDrops, cells) {
  const approachStart = await action('observe');
  // g6sLnw: A loose pickup is only worth a descent the player can jump back up in one step.
  if (!approachStart?.position || !item.pos || !withinPickupDepth(feet(approachStart)[1], item.pos[1])) return;
  // ym27nl: Let a drop within pickup reach come to us before walking off our footing.
  if (withinPickupReach(approachStart.position, item.pos)) {
    await setTimeout(500);
    const nearby = await action('get_entities', { type: 'item', radius: 6 });
    const remaining = nearby.entities.find(entity => entity.id === item.id);
    if (!remaining?.pos || !withinPickupDepth(feet(approachStart)[1], remaining.pos[1])) return;
    item = remaining;
  }
  // PDLtAi: ore can still be falling past the last step we could jump back from.
  const [dx, dy, dz] = item.pos.map(Math.floor);
  const start = feet(approachStart);
  if (dy < start[1]) {
    const below = cell => cell.x === dx && cell.y === dy - 1 && cell.z === dz;
    let floor = cells?.find(below);
    // I2nnce: sparse surveys omit air. Following a falling drop across
    // a missing floor cost 15 HP even though the item was only one step down.
    if (!floor) {
      const area = await action('get_blocks', { center: [dx, dy, dz], size: [3, 5, 3], format: 'json' });
      if (area?.stats?.unloadedChunks) return;
      floor = area?.cells?.find(below);
    }
    if (!floor || !hasDrySupport(floor.b)) return;
  }
  // xkjtuK: A drop on our own level can still lie across a missing floor (a cave mouth over lava).
  // Do not walk through a column that has no footing at our level and lava below it.
  const spanX = Math.abs(dx - start[0]);
  const spanZ = Math.abs(dz - start[2]);
  if (dy >= start[1] && Math.max(spanX, spanZ) > 1) {
    const path = await action('get_blocks', { center: [Math.round((start[0] + dx) / 2), start[1] - 3, Math.round((start[2] + dz) / 2)],
      size: [spanX + 3, 7, spanZ + 3], format: 'json' });
    if (path?.stats?.unloadedChunks) return;
    const n = Math.max(spanX, spanZ);
    for (let i = 1; i <= n; i++) {
      const x = Math.round(start[0] + (dx - start[0]) * i / n);
      const z = Math.round(start[2] + (dz - start[2]) * i / n);
      const column = path?.cells?.filter(c => c.x === x && c.z === z) ?? [];
      const footing = column.some(c => (c.y === start[1] - 1 || c.y === start[1]) && hasDrySupport(c.b));
      if (!footing && column.some(c => c.y < start[1] && /lava/.test(c.b))) return;
    }
  }
  // 1E19ME: A drop on the lip of a fall into lava can slide in, and a walk that follows the item goes over with it
  // (cobblestone at 29,78,30 beside lava two below; the player died chasing it). Leave that one where it lies.
  if (!cells || cells.some(c => /lava/.test(c.b))) {
    const lip = await action('get_blocks', { center: [dx, dy, dz], size: [3, 9, 3], format: 'json' });
    if (lip?.stats?.unloadedChunks || lavaDropsBeside(lip, [dx, dy, dz]).length) return;
  }
  // O5iAtf: During one camp wait, walk for each loose drop once, even across mining trips.
  const key = `mine-drop:${item.id}`;
  if (triedDrops?.has(key)) return;
  triedDrops?.add(key);
  // vPtoh9: center on a supported side step beside a lower diagonal drop, clearing only headroom.
  if (dy < start[1] && Math.abs(dx - start[0]) === 1 && Math.abs(dz - start[2]) === 1
      && safeCompanionWait(approachStart)) {
    const area = await action('get_blocks', { center: start, size: [7, 7, 7], format: 'json' });
    if (!area?.cells || area.stats?.unloadedChunks) return;
    const step = quarryStep(area.cells, start, bed, [], { toward: [dx, dy, dz], protectedGround });
    if (step?.clear.every(([, y]) => y === start[1] + 1) && withinPickupWidth(blockCenter(step.landing), item.pos)) {
      for (const pos of step.clear) {
        if (!(await breakVisible(action, pos, undefined, { requireFooting: start }))?.broken) return;
      }
      if (!await reachQuarryLanding(action, step.landing)) return;
      const landed = await action('observe');
      if (safeCompanionWait(landed) && !withinPickupReach(landed.position, item.pos)) {
        await nudgeOntoDryQuarryTile(action, landed, step.landing, 0);
      }
      return;
    }
  }
  const walk = { entityId: item.id, stopDistance: 0.35, maxTicks: 35 };
  const approach = () => action('go_to', walk).catch(error => {
    const missing = error.message?.match(/\bno entity with id (\d+)\b/i);
    if (missing && Number(missing[1]) === item.id) return;
    throw error;
  });
  let outcome = await approach();
  if (![RAW_IRON, COBBLESTONE].includes(item.item.id)) return;
  // The first approach can use up its time budget while the player is still landing from a step.
  if (/^timed out /.test(outcome?.reason ?? '')) {
    // NLoX4f: Judge pickup progress on settled footing, even when the walk times out mid-jump.
    if (safeCompanionWait(await settledQuarryPlayer(action, await action('observe')))) {
      const nearby = await action('get_entities', { type: 'item', radius: 4 });
      const drop = nearby?.entities?.find(entity => entity.id === item.id && entity.item?.id === item.item.id);
      if (drop?.distance < Math.min(3.5, item.distance - 0.5)) outcome = await approach();
    }
  }
  const cleared = new Set();
  // Each retry must regain footing or open new headroom on the same short approach.
  for (let opening = 0; opening < 3 && !outcome?.arrived; opening++) {
    const block = outcome?.reason?.match(/blocked by minecraft:\w+ at (-?\d+),(-?\d+),(-?\d+) /);
    if (!block) return;
    const player = await action('observe');
    if (!player?.onGround || player.inWater || player.health < 14 || player.threats?.some(threat => threat.distance < 6)) return;
    const here = feet(player);
    if (Math.hypot(item.pos[0] - player.position.x, item.pos[1] - player.position.y, item.pos[2] - player.position.z) > 3.5) return;
    const area = await action('get_blocks', { center: here, size: [7, 7, 7], format: 'json' });
    if (!area?.cells || area.stats?.unloadedChunks) return;
    // BUhTDK: If a blocked pickup pushed us onto the rim, step back onto the dry floor before judging the drop.
    const landing = item.pos.map(Math.floor);
    if (here[1] === landing[1] + 2) {
      const below = [here[0], here[1] - 1, here[2]];
      if (!quarryLandingIsClear(area.cells, below) || !await reachQuarryLanding(action, below)) return;
      continue;
    }
    // CdAf1J: Aim level cuts at the block holding the drop, even when the item sits near its edge.
    const level = landing[1] >= here[1];
    const reportedStep = quarryStep(area.cells, here, bed, [], { level, toward: level ? landing : item.pos });
    const clearsBlocker = reportedStep?.clear.some(pos => String(pos) === block.slice(1).join(','));
    // 7i2yXt: Step into the surveyed drop column when an item walk catches on a nearby corner.
    const pocket = clearsBlocker ? reportedStep : landing[1] === here[1] - 1
      && quarryStep(area.cells, here, bed, [], { toward: landing, protectedGround });
    if (!pocket || (!clearsBlocker && String(pocket.landing) !== String(landing))
        || pocket.clear.some(pos => protectedGround.has(String(pos)) || cleared.has(String(pos)))) return;
    for (const pos of pocket.clear) {
      if (!(await breakVisible(action, pos))?.broken) return;
      cleared.add(String(pos));
    }
    if (!clearsBlocker) return reachQuarryLanding(action, landing);
    outcome = await approach();
  }
  // The entity walker can stop at the lip above a drop that is just below its feet.
  if (!outcome?.arrived || Math.floor(outcome.position?.[1]) !== Math.floor(item.pos?.[1]) + 1) return;
  const player = await action('observe');
  if (!safeCompanionWait(player)) return;
  const view = await action('get_entities', { type: 'item', radius: 3 });
  const drop = view?.entities?.find(entity => entity.id === item.id);
  if (!drop?.pos) return;
  const landing = drop.pos.map(Math.floor);
  const here = feet(player);
  if (here[1] !== landing[1] + 1 || Math.abs(here[0] - landing[0]) + Math.abs(here[2] - landing[2]) > 1) return;
  const ground = await action('get_blocks', { center: landing, size: [3, 5, 3], format: 'json' });
  if (ground?.cells && !ground.stats?.unloadedChunks && quarryLandingIsClear(ground.cells, landing)) {
    await reachQuarryLanding(action, landing);
  }
}

export async function recycleGravelForFlint(action, stock, avoidColumns) {
  const gravel = 'minecraft:gravel';
  const flint = 'minecraft:flint';
  const placed = await placeBeside(action, gravel, { avoidColumns, required: false });
  if (!placed) return false;
  let result = await breakVisible(action, placed);
  if (!result) {
    const player = await action('observe');
    if (!player?.onGround || player.inWater || player.onFire || player.health < 14
        || player.threats?.some(threat => threat.distance <= 12)) return false;
    // Opposite banks can hide the center underneath an exposed top face.
    const [x, y, z] = placed;
    const dx = x + 0.5 - player.position.x;
    const dz = z + 0.5 - player.position.z;
    const dy = y + 0.97 - player.position.y - 1.62;
    result = await breakVisible(action, placed, { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
      pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI });
  }
  if (!result?.broken) return false;
  await setTimeout(175);
  const { entities } = await action('get_entities', { type: 'item', radius: 6 });
  for (const drop of entities) {
    if ([gravel, flint].includes(drop.item?.id)
        && drop.pos?.every((value, axis) => Math.abs(value - placed[axis] - 0.5) <= 1.5)) {
      await collectMineDrop(action, drop);
    }
  }
  await setTimeout(125);
  const after = await action('get_inventory');
  return count(after, flint) > count(stock, flint) || count(after, gravel) >= count(stock, gravel);
}

async function uncoverObservedStone(action, player, bed, volume, stone, protectedGround) {
  if (!safeCompanionWait(player) || volume.stats?.unloadedChunks) return false;
  // bvJmr6: the line to buried stone can clip snow at our feet. Aim directly at the surveyed soil cap.
  const [x, sy, z] = stone;
  const soil = volume.cells.filter(cell => cell.x === x && cell.z === z && cell.y > sy && cell.y <= sy + 2
    && /^minecraft:(?:dirt|grass_block|dirt_path|coarse_dirt|podzol)$/.test(cell.b));
  if (!soil.some(cell => cell.y === sy + 1)) return false;
  const cover = soil.find(cell => cell.y === sy + 2) ?? soil[0];
  const { y } = cover;
  const pos = [x, y, z];
  const [px, py, pz] = feet(player);
  if (y < py - 1
      || (x === px && z === pz) || isBelowFootprint(player.position, x, y, z) || protectedGround.has(String(pos))
      || (y <= bed[1] && Math.max(Math.abs(x - bed[0]), Math.abs(z - bed[2])) <= 2)) return false;
  if (volume.cells.some(cell => Math.abs(cell.y - y) <= 2 && Math.max(Math.abs(cell.x - x), Math.abs(cell.z - z)) <= 1
      && /^minecraft:(?:water|lava|powder_snow|sand|red_sand|gravel)$/.test(cell.b))) return false;
  const nearby = await action('get_entities', { type: DOG, radius: 6 });
  if (!nearby?.entities || nearby.entities.some(dog => Math.floor(dog.pos[0]) === x && Math.floor(dog.pos[2]) === z
      && Math.abs(Math.floor(dog.pos[1]) - y) <= 2)) return false;
  return (await breakVisible(action, pos, { at: pos }, { expectedBlock: cover.b }))?.broken === true;
}

export async function mineVisible(action, bed, alreadyMined, wanted, drops, protectedGround = new Set(),
  { uncoverShallowStone = false, stairs, saveQuarry, guardExposures = false, chooseMiningTarget, interruptedDigs,
    triedDrops, lightChecked = false, inPlace = false } = {}) {
  // KWalgU: collecting drops can take us into darkness without a waypoint arrival.
  if (!lightChecked) await action.lightAtWaypoint?.();
  const player = await action('observe');
  if (inPlace && (!safeToLightShelter(player, false, { inPlace }) || String(feet(player)) !== String(bed))) return false;
  assert.ok(player?.inWorld && !player.dead && player.health >= 8, 'The quarry became unsafe for the player');
  const [px, py, pz] = feet(player);
  const volume = await action('get_blocks', { center: [px, py, pz], size: [11, 9, 11], format: 'json' });
  // T5eHju: a null survey (bridge hiccup) crashed the whole run at quarryStoneKit. A missing survey means
  // "nothing to mine from here right now": return false so the caller moves on, like any other failed pass.
  if (!volume?.cells) return false;
  if (guardExposures && volume.stats?.unloadedChunks) return false;
  const fire = volume.cells.filter(({ b }) => /:(?:lava|fire|soul_fire)$/.test(b));
  // BkjUbo: Leave blocks holding back water intact so the current can't sweep through the pickup route.
  const exposure = volume.cells.filter(({ b }) => isWaterColumnBlock(b)
    || (guardExposures && /:(?:gravel|sand|red_sand)$/.test(b)));
  // KyUpMg: ore inside a solid vein has no face to aim at. Recheck after each cut.
  let solid;
  const buried = (x, y, z) => {
    solid ??= new Set(volume.cells.filter(c => solidRock.test(c.b) || c.b.endsWith('_ore'))
      .map(c => String([c.x, c.y, c.z])));
    return [-1, 1].every(d => solid.has(String([x + d, y, z])) && solid.has(String([x, y + d, z]))
      && solid.has(String([x, y, z + d])));
  };
  const targets = volume.cells.flatMap(({ x, y, z, b }) => {
    const pos = [x, y, z];
    const key = pos.join(',');
    // KSrHP6, pEUPNA: Only mine what we can pick up. Deeper blocks wait for a stair down to them,
    // whether or not a stair has been started. pEUPNA uncovered stone two below its feet at three
    // surface spots and left the one cobblestone it broke in the hole.
    if (!withinPickupDepth(py, y)) return [];
    if (!wanted.has(b) || alreadyMined.has(key) || protectedGround.has(key)
        || inPlace && !withinPickupReach(player.position, [x + 0.5, y + 0.5, z + 0.5])
        || b.endsWith('_ore') && buried(x, y, z)
        || exposure.some(hazard => hazard.x === x && hazard.z === z && hazard.y === y + 1
          || isWaterColumnBlock(hazard.b) && Math.abs(hazard.x - x) + Math.abs(hazard.y - y)
            + Math.abs(hazard.z - z) <= 1)
        || isBelowFootprint(player.position, x, y, z)
        || (y < bed[1] && Math.max(Math.abs(x - bed[0]), Math.abs(z - bed[2])) <= 2)
        || fire.some(pool => Math.abs(pool.y - y) <= 1
          && Math.max(Math.abs(pool.x - x), Math.abs(pool.z - z)) <= 1)) return [];
    const reach = Math.hypot(x + 0.5 - player.position.x, y + 0.5 - player.position.y - 1.62, z + 0.5 - player.position.z);
    return reach <= 4.15 ? [{ pos, reach, block: b }] : [];
  });
  if (!targets.length) return false;
  // PXh70Q: aim at clear centers first so nearby blocked targets can't use up all twelve tries.
  // Keep the others for side shots and shallow digging if the native crosshair misses.
  const clear = visibleBlockCenters(volume, player, targets.map(({ pos }) => pos));
  // Cf9HsM: coal is only wanted while we lack fuel, so a clear face goes before the next stone.
  const fuel = target => target.block === 'minecraft:coal_ore';
  targets.sort((a, b) => clear.has(String(b.pos)) - clear.has(String(a.pos)) || fuel(b) - fuel(a)
    || a.reach - b.reach);
  const safeOre = new Set(targets.map(({ pos }) => String(pos)));
  const sumDrops = stock => [...drops].reduce((total, item) => total + count(stock, item), 0);
  const before = sumDrops(await action('get_inventory'));
  const attempts = targets.slice(0, 12);
  if (chooseMiningTarget && attempts.length > 1) {
    const preferred = await chooseMiningTarget(player, attempts.slice(0, 3));
    const index = attempts.indexOf(preferred);
    if (index > 0) attempts.unshift(...attempts.splice(index, 1));
  }
  for (const { pos, block } of attempts) {
    if (inPlace && !clear.has(String(pos))) continue;
    const [x, y, z] = pos;
    const hit = await aimAtBlock(action, { at: pos });
    let minedAt = hit?.pos;
    let result;
    if (wanted.has(hit?.block) && safeOre.has(String(minedAt)) && await selectBreakingTool(action, hit.block)) {
      result = await action('break_block', { pos: minedAt, maxTicks: 115 });
    }
    if (!result && player.onGround && hit?.pos?.[0] === x && hit.pos[2] === z && Math.abs(hit.pos[1] - y) === 1) {
      const view = await action('observe');
      if (view?.onGround && String(feet(view)) === `${px},${py},${pz}` && String(view.crosshair?.pos) === String(hit.pos)) {
        // The block above or below can hide the center while a side face is in reach.
        // Aim just inside the nearest side and require the native hit to match.
        const dx = Math.max(x + 0.02, Math.min(x + 0.98, view.position.x)) - view.position.x;
        const dz = Math.max(z + 0.02, Math.min(z + 0.98, view.position.z)) - view.position.z;
        const dy = y + 0.5 - view.position.y - 1.62;
        minedAt = pos;
        result = await breakVisible(action, pos, { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
          pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI });
      }
    }
    // cqmkaN: when a corner hides the center, aim along it at the near edge of the open top.
    if (!result && player.onGround && y <= py && hit?.pos?.[1] === y + 1
        && Math.abs(hit.pos[0] - x) + Math.abs(hit.pos[2] - z) === 1
        && !volume.cells.some(c => c.x === x && c.y === y + 1 && c.z === z)) {
      const dx = x + 0.5 + (hit.pos[0] === x ? 0.4 * Math.sign(player.position.x - x - 0.5) : 0) - player.position.x;
      const dz = z + 0.5 + (hit.pos[2] === z ? 0.4 * Math.sign(player.position.z - z - 0.5) : 0) - player.position.z;
      minedAt = pos;
      result = await breakVisible(action, pos, { yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
        pitch: Math.atan2(player.position.y + 1.62 - (y + 0.98), Math.hypot(dx, dz)) * 180 / Math.PI },
      { expectedBlock: block });
    }
    // r7tEwS: stripping the cap won't open a sightline through another solid column.
    const blockedByColumn = hit?.pos && (hit.pos[0] !== x || hit.pos[2] !== z) && hasDrySupport(hit.block);
    if (!result && uncoverShallowStone && block === 'minecraft:stone' && !blockedByColumn
        && await uncoverObservedStone(action, player, bed, volume, pos, protectedGround)) {
      minedAt = pos;
      result = await breakVisible(action, pos);
      if (!result) return true; // Clearing soil is progress. Re-survey here before cutting another layer.
    }
    if (/took damage from (?:lava|.*fire)/i.test(result?.reason ?? '')) {
      await moveAwayFromFire(action, fire);
      return false;
    }
    if (interruptedDigs && result?.reason?.startsWith('interrupted:')) {
      interruptedDigs.add(String(minedAt));
      return false;
    }
    if (!result?.broken) continue;
    alreadyMined.add(String(minedAt));
    const nearbyDrops = inPlace ? [] : (await action('get_entities', { type: 'item', radius: 6 }))
      .entities.filter(entity => drops.has(entity.item?.id));
    let previous = player;
    for (const item of nearbyDrops) {
      await collectMineDrop(action, item, bed, protectedGround, triedDrops, volume.cells);
      if (!stairs?.length) continue;
      // R0y3cw: The item walker can report arrival mid-jump. A step down for a drop is part of the way out.
      const settled = await settledQuarryPlayer(action, await action('observe'));
      if (!settled) break;
      const start = strongholdFeet(previous);
      const landing = strongholdFeet(settled);
      if (previous.onGround && !previous.inWater && start[1] === landing[1] + 1) {
        rememberQuarryStep(stairs, protectedGround, start, landing);
        await saveQuarry?.(stairs, landing);
      }
      previous = settled;
    }
    // Reaching a fresh drop can precede the game's pickup delay.
    const pickupChecks = inPlace || nearbyDrops.length ? 4 : 1;
    for (let check = 0; check < pickupChecks; check++) {
      await setTimeout(125);
      if (sumDrops(await action('get_inventory')) > before) return true;
    }
    return false;
  }
  return false;
}

export async function settleOnDryStep(action, landing, wait = setTimeout, confirmStopped = false, minimumHealth = 8,
  footing = feet, { allowNudge = true, stepOffRim = false, finalStep = false, recentre = false, onLanding } = {}) {
  const target = landing.join(',');
  let previous;
  for (let attempt = 0; attempt < (confirmStopped ? 14 : 12); attempt++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.inWater) return false;
    if (player.onGround && footing(player).join(',') === target) {
      const { x, y, z } = player.position;
      if (!confirmStopped || (previous && Math.hypot(x - previous.x, z - previous.z) < 0.025)) {
        // Aa6o9r: a hit cannot undo a confirmed stop on the final stair. Hand back control to defend.
        if (player.health < minimumHealth && !(finalStep && previous && player.health >= 8 && !player.onFire)) return false;
        onLanding?.([x, y, z]);
        return true;
      }
      previous = player.position;
    } else if (previous && player.onGround) {
      // A first grounded sample can still have enough momentum to leave the stair.
      return false;
    } else {
      previous = undefined;
    }
    // VVOA6g: a pillager hit knocked the player airborne on the last stair (13 -> 9 HP). The climb had already
    // reached the surface, so a hit while still settling there is not a failed climb; hand control back to defend.
    if (player.health < minimumHealth && !(finalStep && player.health >= 8 && !player.onFire)) return false;
    // Extend the wait only for a player already supported in the verified
    // destination column. A drift out of it still invalidates the landing.
    // 1JasCc: a player still dropping through the opening (a slow rim step-off) is on its way in.
    const dropping = !player.onGround && player.position.y > landing[1] && player.position.y - landing[1] < 1.5
      && Math.floor(player.position.x) === landing[0] && Math.floor(player.position.z) === landing[2];
    if (attempt >= 7 && !previous && !(dropping && attempt < 11)) return false;
    // PHNhvo: the one-tick nudge off the rim carried the player 0.5 block past the stair (x 82.07 for a stair at 81)
    // while still resting on its edge. A person steps back to the middle of the tile; never give up an overshoot.
    if (allowNudge && recentre && !previous && attempt >= 3 && player.onGround && Math.abs(player.position.y - landing[1]) < 0.05
        && footing(player).join(',') !== target
        && Math.hypot(landing[0] + 0.5 - player.position.x, landing[2] + 0.5 - player.position.z) < 1) {
      await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 15 });
    } else if (allowNudge && attempt >= 3 && player.onGround && Math.abs(player.position.y - landing[1] - 1) < 0.05) {
      const dx = landing[0] + 0.5 - player.position.x;
      const dz = landing[2] + 0.5 - player.position.z;
      const [x, , z] = feet(player);
      // M8QFe1: a shove during the first cut can leave us one block beside the opening.
      // Check the actual drop before taking a single step back in. Verify the landing on the next poll.
      if (stepOffRim && !player.onFire && Math.abs(x - landing[0]) + Math.abs(z - landing[2]) === 1) {
        stepOffRim = false;
        const survey = await action('get_blocks', { center: landing, size: [5, 7, 5], format: 'json' });
        if (!survey?.cells || survey.stats?.unloadedChunks) return false;
        const step = dryWaypoint(survey.cells, feet(player), [], landing, 'surface', new Set(), undefined,
          [landing], { survey });
        if (String(step) !== target) return false;
        await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 15 });
      }
      // gHKuqU: the rim still supports a 0.6-block-wide player until their whole body fits.
      // Take short steps toward the center of the verified opening while still on its rim.
      if (x === landing[0] && z === landing[2] && (dx !== 0 || dz !== 0)) {
        await action('move', { forward: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: confirmStopped ? 1 : 2 });
      }
    }
    await wait(125);
  }
  return false;
}

// dsaQnz, GnFOst, or6X2q: lookahead can warn about the next drop while momentum
// is still carrying us down the surveyed stair. Verify the stop without another step.
function overDryLanding(result, [x, y, z], drop) {
  if (!result?.player?.onGround || !result.position) return false;
  const [px, py, pz] = result.position.map(Math.floor);
  return px === x && pz === z && (py === y || (drop > 1 && py > y && py <= y + drop));
}

export async function reachQuarryLanding(action, landing, drop = 1, masonry = false, onLanding) {
  const outcome = await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 45 });
  const warned = outcome?.reason?.includes('drop of more than 3 blocks');
  if (outcome?.arrived || (warned && overDryLanding(outcome, landing, drop) && outcome.position[1] < landing[1] + drop)) {
    return settleOnDryStep(action, landing, setTimeout, true, 8, masonry ? strongholdFeet : feet,
      { allowNudge: Boolean(outcome.arrived), recentre: true, onLanding });
  }
  if (!warned) return false;

  const player = await action('observe');
  return nudgeOntoDryQuarryTile(action, player, landing, drop, masonry, onLanding);
}

async function nudgeOntoDryQuarryTile(action, player, landing, heightDifference, masonry = false, onLanding) {
  if (!player?.inWorld || !player.onGround || player.dead || player.inWater || player.health < 8
      || Math.abs(player.position.y - landing[1] - heightDifference) > 0.05) return false;
  const dx = landing[0] + 0.5 - player.position.x;
  const dz = landing[2] + 0.5 - player.position.z;
  if (Math.hypot(dx, dz) > 0.45) return false;

  // The native lookahead can include the next column beyond this stair.
  // Recheck the actual landing before moving the last fraction of a block.
  const view = await action('get_blocks', { center: landing, size: [3, 9, 3], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks
      || !quarryLandingIsClear(view.cells, landing, masonry, { walking: !masonry })) return false;
  await action('move', { forward: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 1 });
  return settleOnDryStep(action, landing, setTimeout, true, 8, masonry ? strongholdFeet : feet, { onLanding });
}

function rememberQuarryStep(stairs, protectedGround, start, landing) {
  for (const [x, y, z] of [start, landing]) protectedGround.add([x, y - 1, z].join(','));
  stairs.push(start);
}

async function settledQuarryPlayer(action, player) {
  // Collecting a nearby ore drop can leave the native player in a jump.
  // Survey the landing they actually settle on before abandoning the shaft.
  for (let attempt = 0; attempt < 8 && player?.inWorld && !player.dead && !player.inWater && !player.onGround; attempt++) {
    await setTimeout(125);
    player = await action('observe');
  }
  return player?.inWorld && player.onGround && !player.dead && !player.inWater && player.health >= 8 ? player : null;
}

export async function descendQuarry(action, player, bed, stairs, protectedGround, route) {
  player = await settledQuarryPlayer(action, player);
  if (!player) return 'unavailable';
  // WhdZGU: measure a single stair from the top of the path so the player can climb back out.
  const start = strongholdFeet(player);
  const size = route?.preferIron ? [11, 9, 11] : [7, route?.masonry ? 9 : 7, 7];
  const volume = await action('get_blocks', { center: start, size, format: 'json' });
  if (!volume?.cells) return 'unavailable';
  const { cells } = volume;
  if (!route?.masonry && !cells.some(({ x, y, z, b }) =>
    x === start[0] && y === start[1] - 1 && z === start[2] && hasDrySupport(b))) return 'unavailable';
  const step = quarryStep(cells, start, bed, stairs,
    { ...route, protectedGround, preferIron: route?.preferIron && !volume.stats?.unloadedChunks });
  if (!step) return 'unavailable';
  route?.rejected?.add(String(step.landing));
  const [tx, ty, tz] = step.landing;
  const overhang = [tx, ty + 2, tz];
  let opened = false;
  for (const pos of step.clear) {
    // lHDcjF: one step down, the view to the middle of the snow cell [80,64,554] passed over its thin layer, so
    // three stone stairs on snow each ended after one step, one cobblestone short. Cut surveyed snow at its floor.
    const cut = () => cells.some(({ x, y, z, b }) => b === 'minecraft:snow' && String([x, y, z]) === String(pos))
      ? breakSnowLayer(action, pos) : breakVisible(action, pos);
    let result = await cut();
    if (!result && await settleOnDryStep(action, start)) {
      const hit = (await action('observe'))?.crosshair;
      // eKbSOS: clear grass blocking the quarry sightline before retrying the same step.
      const grassInWay = hit?.pos && String(hit.pos) !== String(pos)
        && /^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(hit.block);
      if (grassInWay || (hit?.block === 'minecraft:leaf_litter' && String(hit.pos) === String(overhang))) {
        const cover = await action('break_block', { pos: hit.pos, maxTicks: 25 });
        opened ||= Boolean(cover?.broken);
      }
      result = await cut();
    }
    if (/took damage from (?:lava|.*fire)/i.test(result?.reason ?? '')) {
      await moveAwayFromFire(action, cells.filter(({ b }) => /:(?:lava|fire|soul_fire)$/.test(b)));
      return 'blocked';
    }
    if (!result?.broken) return opened ? 'blocked' : 'unavailable';
    opened = true;
  }
  if (!await reachQuarryLanding(action, step.landing, start[1] - ty, route?.masonry)) return 'blocked';
  rememberQuarryStep(stairs, protectedGround, start, step.landing);
  return step.landing;
}

async function rebuildQuarryExit(action, player, pos, cells) {
  if (!missingQuarryExitSupport(cells, pos)) return false;
  const stock = await action('get_inventory');
  const here = feet(player);
  const [x, y, z] = pos;
  const exits = [pos, [x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]];
  for (const exit of exits) {
    const repair = missingQuarryExitSupport(cells, exit);
    if (!repair) continue;
    const material = ['minecraft:dirt', COBBLESTONE].find(id => count(stock, id) >= repair.blocksToPlace.length);
    if (!material) continue;
    const approaches = repair.stances.sort((a, b) =>
      Math.hypot(...a.map((n, i) => n - here[i])) - Math.hypot(...b.map((n, i) => n - here[i])));
    let found = false;
    for (const stance of approaches) {
      const move = await action('go_to', { pos: stance, stopDistance: 0.3, maxTicks: 40 });
      if (move?.arrived && await settleOnDryStep(action, stance, setTimeout, true)) {
        found = true;
        break;
      }
    }
    if (!found) continue;
    await hold(action, material);
    let supported = true;
    for (const block of repair.blocksToPlace) {
      const placed = await placeBridgeFloor(action, block);
      if (placed?.blockAtPos === material) continue;
      // A companion can occupy the lower cell. Keep that tile clear and
      // find a neighboring stair with a solid foundation.
      supported = false;
      break;
    }
    if (!supported) continue;
    const walk = await action('go_to', { pos: exit, stopDistance: 0.3, maxTicks: 40 });
    if (walk?.arrived && await settleOnDryStep(action, exit)) return true;
  }
  return false;
}

export async function raiseQuarryStance(action, player, landing) {
  const here = feet(player);
  const [x, y, z] = here;
  const [targetX, targetY, targetZ] = landing;
  if (!player.onGround || player.onFire || player.health < 14
      || player.threats?.some(threat => threat.distance <= 6)
      || targetY !== y + 2 || Math.abs(x - targetX) + Math.abs(z - targetZ) !== 1) return false;
  const volume = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const at = (bx, by, bz) => volume.cells.find(cell => cell.x === bx && cell.y === by && cell.z === bz)?.b;
  const empty = block => block === undefined || /^minecraft:(?:air|cave_air|void_air)$/.test(block);
  if (!hasDrySupport(at(x, y - 1, z)) || !hasDrySupport(at(targetX, targetY - 1, targetZ))
      || ![y, y + 1, y + 2].every(height => empty(at(x, height, z)))
      || ![targetY, targetY + 1].every(height => empty(at(targetX, height, targetZ)))) return false;
  const stock = await action('get_inventory');
  const material = buildingMaterial(stock, at(x, y - 1, z));
  if (!material || await dogOnFooting(action, x + 0.5, y, z + 0.5)) return false;
  await hold(action, material);
  const placed = await action('place_block', { pos: here });
  if (placed?.blockAtPos !== material) return false;
  assert.ok(await settleOnDryStep(action, [x, y + 1, z], setTimeout, true, 14),
    'The player did not settle on the supported quarry step');
  return true;
}

// y4Jg89: a corner of the player's body can hit the ceiling beside a clear stair.
async function jumpPastQuarryLip(action, player, stair) {
  const here = feet(player);
  const [x, y, z] = here;
  if (!safeCompanionWait(player, { radius: 6 }) || stair[1] !== y + 1
      || Math.abs(stair[0] - x) + Math.abs(stair[2] - z) !== 1) return;
  // Only move across the stair. Keep the forward distance to the riser.
  const dx = stair[0] === x ? x + 0.5 - player.position.x : 0;
  const dz = stair[2] === z ? z + 0.5 - player.position.z : 0;
  const sideX = x - Math.sign(dx);
  const sideZ = z - Math.sign(dz);
  if (!(dx || dz) || !overlapsFootprint(player.position, sideX, sideZ)) return;
  const view = await action('get_blocks', { center: here, size: [3, 7, 3], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks
      || ![here, stair].every(point => quarryLandingIsClear(view.cells, point, false, { walking: true }))) return;
  const ceiling = (a, b) => view.cells.find(cell => cell.x === a && cell.y === y + 2 && cell.z === b)?.b;
  if (!gap(ceiling(x, z)) || !quarryBlock(ceiling(sideX, sideZ))) return;
  const moved = await action('move', { forward: true, yaw: Math.atan2(-dx, dz) * 180 / Math.PI, ticks: 2 });
  // A companion sharing the block can push us back under the lip during another walk setup.
  const [px, py, pz] = moved?.player?.position ?? [];
  if (!moved?.completed || !moved.player?.onGround || !(moved.player.health >= 8) || py !== y
      || !(Math.abs(px - x - 0.5) <= 0.21 && Math.abs(pz - z - 0.5) <= 0.21)) return;
  const yaw = Math.atan2(px - stair[0] - 0.5, stair[2] + 0.5 - pz) * 180 / Math.PI;
  await action('move', { yaw, forward: true, jump: true, ticks: 6 });
  return settleOnDryStep(action, stair);
}

export async function climbQuarry(action, pos, chooseEscape, surfaceY, onRetreat) {
  const visited = [];
  const rejectedSteps = new Set();
  let retryJump = false;
  let returnedFromWater = false;
  let followingDryDetour = false;
  let clearedDetourHeadroom = false;
  // A7jBKb: after a blocked climb, land on each surveyed rise before aiming for the next one.
  const followDryDetour = player => stepOut(action, player, visited, pos, undefined, rejectedSteps,
    undefined, undefined, 35, { exactTargets: [pos], longDryRoute: true });
  const clearDetourHeadroom = async player => {
    const here = feet(player);
    const [x, y, z] = here;
    if (pos[1] !== y + 1 || !player.onGround || player.inWater || player.onFire || player.health < 14
        || player.threats?.some(threat => threat.distance <= 6)) return false;
    const volume = await action('get_blocks', { center: here, size: [17, 9, 17], format: 'json' });
    if (!volume?.cells || volume.stats?.unloadedChunks) return false;
    const headroom = [x, y + 2, z];
    const block = volume.cells.find(cell => cell.x === x && cell.y === y + 2 && cell.z === z);
    if (!/^minecraft:(?:dirt|stone|andesite|diorite|granite|deepslate)$/.test(block?.b ?? '')) return false;
    if (volume.cells.some(cell => Math.abs(cell.x - x) <= 1 && Math.abs(cell.y - headroom[1]) <= 1
        && Math.abs(cell.z - z) <= 1 && /:(?:water|lava|powder_snow|gravel|.*sand|fire|soul_fire)$/.test(cell.b))) return false;
    const cleared = volume.cells.filter(cell => cell !== block);
    if (!dryWaypoint(cleared, here, visited, pos, undefined, rejectedSteps, undefined, [pos], { survey: volume })) return false;
    return Boolean((await breakVisible(action, headroom, undefined, { expectedBlock: block.b }))?.broken);
  };
  for (let attempt = 0; attempt < 8; attempt++) {
    // dZ7POU: count climbs, not the airborne samples while a hit is knocking us back.
    let before = await observeAfterLanding(action);
    if (!before?.inWorld || before.dead || before.health < 8) return false;
    if (before.inWater) {
      if (!await swimToDryGround(action, before)) return false;
      before = await action('observe');
      if (!before?.inWorld || before.dead || !before.onGround || before.inWater || before.health < 8) return false;
      returnedFromWater = true;
    } else if (before.onGround === false) return false;
    if (returnedFromWater) {
      const here = feet(before);
      if (String(here) === String(pos)) return true;
      if (Number.isFinite(surfaceY) && before.position.y >= surfaceY) return false;
      const size = [35, 25, 35];
      const volume = await action('get_blocks', { center: here, size, format: 'json' });
      if (!volume || volume.stats?.unloadedChunks) return false;
      // The nearest bank can be across the water from the original stairs.
      visited.push(here);
      let targets = [pos];
      if (Number.isFinite(surfaceY) && !dryWaypoint(volume.cells, here, visited,
        undefined, 'elevation', rejectedSteps, undefined, targets)) {
        targets = quarrySurfaceLandings(volume.cells, surfaceY, here[1] + Math.floor(size[1] / 2));
      }
      if (!targets.length) return false;
      if (!await stepOut(action, before, visited, undefined, 'elevation', rejectedSteps,
        undefined, undefined, 35, { volume, exactTargets: targets })) return false;
      continue;
    }
    if (followingDryDetour) {
      if (String(feet(before)) === String(pos)) return true;
      if (await followDryDetour(before)) continue;
      // 6CjlRV: a low ceiling can hide a supported first stair from the route.
      if (!clearedDetourHeadroom && await clearDetourHeadroom(before)) {
        clearedDetourHeadroom = true;
        continue;
      }
      followingDryDetour = false;
    }
    if (retryJump && await jumpPastQuarryLip(action, before, pos)) return true;
    const result = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 35 });
    retryJump = result?.reason?.startsWith('timed out ');
    if (onRetreat && ['backed away from a creeper', 'interrupted: fleeing a creeper'].includes(result?.reason)) {
      onRetreat();
      return false;
    }
    if (result?.arrived && await settleOnDryStep(action, pos, setTimeout, false, 8, strongholdFeet)) return true;
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.health < 8) return false;
    if (player.inWater || player.onGround === false) continue;
    if (attempt < 2 && await raiseQuarryStance(action, player, pos)) continue;
    // YBa95H: a placed dirt step one block up sat under a dirt ceiling over the player's own cell, so the
    // jump could not clear it and go_to said "blocked ... (feet)" eight times. A player digs out the ceiling.
    if (!clearedDetourHeadroom && result?.reason?.includes(' (feet)') && await clearDetourHeadroom(player)) {
      clearedDetourHeadroom = true;
      continue;
    }
    if (result?.arrived && player.position.y < pos[1]) {
      const volume = await action('get_blocks', { center: pos, size: [5, 7, 5], format: 'json' });
      // hwCNPu: rebuild a missing stair or take another exit instead of walking back into the hole.
      if (volume?.cells && !volume.stats?.unloadedChunks && !volume.cells.some(({ x, y, z, b }) =>
        x === pos[0] && y === pos[1] - 1 && z === pos[2] && hasDrySupport(b))) {
        return rebuildQuarryExit(action, player, pos, volume.cells);
      }
    }
    if (result?.reason?.includes('drop of more than 3 blocks')
        && await nudgeOntoDryQuarryTile(action, player, pos, 0)) return true;
    const here = feet(player);
    const blocked = result?.reason?.match(/blocked by minecraft:\w+_leaves at (-?\d+),(-?\d+),(-?\d+)/);
    const choices = { walk_around: 'Take a different observed dry route toward the next known step.' };
    if (blocked) choices.clear_leaves = 'Break the leaves blocking the view, then try the step again.';
    const ceiling = result?.reason?.match(/blocked by minecraft:(?:stone|andesite|diorite|granite|dirt|deepslate) at (-?\d+),(-?\d+),(-?\d+) \(above head/);
    const headroom = ceiling?.slice(1).map(Number);
    if (headroom && headroom[1] >= here[1] + 2) {
      const neighborhood = await action('get_blocks', { center: headroom, size: [3, 3, 3], format: 'json' });
      if (neighborhood?.cells.every(({ b }) => !/:(?:water|lava|gravel|.*sand)$/.test(b))) {
        choices.clear_headroom = 'Clear the ordinary block overhead to make room to jump up.';
      }
    }
    if (pos[1] === here[1] + 1 && Math.abs(pos[0] - here[0]) + Math.abs(pos[2] - here[2]) === 1) {
      const volume = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
      if (volume && !volume.stats?.unloadedChunks) {
        const dry = dryWaypoint(volume.cells, here, [], pos);
        const atExit = ({ x, y, z }) => x === pos[0] && y === pos[1] && z === pos[2];
        if (String(dry) === String(pos)) choices.jump_step = 'Jump directly onto the verified dry stair.';
        if (player.onGround && !player.inWater && volume.cells.some(cell => atExit(cell) && cell.b === 'minecraft:dirt_path')) {
          // The top of a dirt path is inside its block. A recorded landing can be almost two blocks up.
          const step = uphillScoutingStep(volume.cells, here, pos);
          if (String(step?.landing) === String(pos) && step.clear.length === 1) {
            choices.clear_exit_lip = 'Clear the raised dirt path and stand on the solid stair beneath it.';
          }
        }
      }
    }
    const fallback = ['clear_headroom', 'jump_step', 'clear_exit_lip', 'clear_leaves']
      .find(candidate => choices[candidate]) ?? 'walk_around';
    const choice = chooseEscape ? await chooseEscape(player, {
      attempt: attempt + 1, stepOffset: pos.map((axis, index) => axis - here[index]),
      lastResult: result?.reason ?? 'Player reached the horizontal target but did not land on the step.',
    }, choices, fallback) : fallback;
    if (choice === 'clear_leaves' && blocked) {
      if ((await breakVisible(action, blocked.slice(1).map(Number)))?.broken) continue;
    } else if (choice === 'clear_headroom' && headroom) {
      if ((await breakVisible(action, headroom))?.broken) continue;
    } else if (choice === 'clear_exit_lip' && choices.clear_exit_lip) {
      if ((await breakVisible(action, pos))?.broken) continue;
    } else if (choice === 'jump_step') {
      const yaw = Math.atan2(player.position.x - pos[0] - 0.5, pos[2] + 0.5 - player.position.z) * 180 / Math.PI;
      await action('move', { yaw, forward: true, jump: true, ticks: 6 });
      if (await settleOnDryStep(action, pos)) return true;
    }
    visited.push(here);
    // The direct approach can treat a sound stair's support as a wall.
    // Stay with a known dry route so the next direct attempt cannot undo its first step.
    // unzkYP: arriving below a landing also means the direct climb failed.
    const blockedClimb = choice === 'walk_around' && (result?.reason?.includes(' (feet)')
      || result?.reason?.includes('drop of more than 3 blocks')
      || (result?.arrived && here[1] < pos[1]));
    if (blockedClimb && await followDryDetour(player)) {
      followingDryDetour = true;
      continue;
    }
    followingDryDetour = await stepOut(action, player, visited, pos, false, rejectedSteps) && blockedClimb;
  }
  return (returnedFromWater || followingDryDetour) && await settleOnDryStep(action, pos);
}

// Ym8tIJ: a creeper on the stairs can be far below our landing, but right beside us halfway up.
// Choose a separate, dry shaft that keeps the whole ascent clear of it and our waiting dog.
export function quarryRoofExit(cells, entities, [x, y, z], surfaceY) {
  const distance = ([a, , b]) => Math.abs(a - x) + Math.abs(b - z);
  const landings = quarrySurfaceLandings(cells, surfaceY, y + 18).filter(p => distance(p) <= 1);
  for (const landing of landings.sort((a, b) => distance(a) - distance(b))) {
    const [a, top, b] = landing;
    if (top < y + 4) continue;
    if (entities.some(({ type, pos }) => {
      if (!pos || pos[1] < y - 2 || pos[1] > top + 2) return false;
      const gap = Math.hypot(pos[0] - a - 0.5, pos[2] - b - 0.5);
      return (type === DOG && gap <= 0.9) || (type === 'minecraft:creeper' && gap <= 4.5);
    })) continue;
    if (cells.some(c => Math.abs(c.x - a) + Math.abs(c.z - b) === 1 && c.y >= y && c.y <= top + 1
        && TUNNEL_WATER_HAZARD.test(c.b))) continue;
    const column = new Map(cells.filter(c => c.x === a && c.z === b).map(c => [c.y, c.b]));
    if (!hasDrySupport(column.get(y - 1))) continue;
    const cuts = [y + 1, y].filter(h => !gap(column.get(h)));
    if (cuts.some(h => !solidRock.test(column.get(h)))) continue;
    let h = y + 2;
    if (gap(column.get(h))) h++;
    while (h < top && solidRock.test(column.get(h))) h++;
    if (h === top) return { step: distance(landing) ? [a, y, b] : null, cuts: cuts.map(h => [a, h, b]), top, column };
  }
}

async function climbThroughQuarryRoof(action, player, surfaceY) {
  const [x, y, z] = feet(player);
  const unsafe = p => !safeCompanionWait(p, { radius: 3 }) || creeperInTheWay('break_block', p)
    || Math.floor(p.position.x) !== x || Math.floor(p.position.z) !== z;
  if (unsafe(player)) return false;
  const volume = await action('get_blocks', { center: [x, y + 8, z], size: [5, 21, 5], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const nearby = await action('get_entities', { radius: 20, max: 128 });
  if (!nearby?.entities) return false;
  const exit = quarryRoofExit(volume.cells, nearby.entities, [x, y, z], surfaceY);
  if (!exit) return false;
  const stock = await action('get_inventory');
  if (!buildingMaterial(stock) || !usableQuarryPickaxe(stock)) return false;
  if (exit.step) {
    if (creeperInTheWay('go_to', player) || !await cutTunnel(action, exit.cuts, new Set(), true)) return false;
    await action('go_to', { pos: exit.step, stopDistance: 0.3, maxTicks: 35 });
    return await settleOnDryStep(action, exit.step);
  }
  const raised = await pillarUp(action, player, exit.top, async p => {
    if (unsafe(p)) return true;
    const height = feet(p)[1];
    if (await dogOnFooting(action, x + 0.5, height, z + 0.5)) return true;
    if (solidRock.test(exit.column.get(height + 2))
        && !await cutTunnel(action, [[x, height + 2, z]], new Set(), true)) return true;
    return !await holdBuildingBlock(action);
  });
  return raised !== player;
}

async function seekAlternateQuarrySurface(action, stairs, drivenBack) {
  const surfaceY = stairs[0][1];
  const protectedGround = new Set(stairs.map(([x, y, z]) => String([x, y - 1, z])));
  const rejectedClimbs = new Set();
  const visited = [];
  const rejected = new Set();
  const size = [35, 25, 35];
  for (let step = 0; step <= 14; step++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.health < 8 || player.inWater) return false;
    if (!player.onGround) {
      await setTimeout(150);
      continue;
    }
    if (player.position.y >= surfaceY) return true;
    if (step === 14) return false;
    if (drivenBack && await climbThroughQuarryRoof(action, player, surfaceY)) continue;
    if (await retreatFromNearbyMob(action, player, visited, rejected)) continue;
    const here = feet(player);
    const volume = await action('get_blocks', { center: here, size, format: 'json' });
    if (!volume?.cells || volume.stats?.unloadedChunks) return false;
    const targets = quarrySurfaceLandings(volume.cells, surfaceY, here[1] + Math.floor(size[1] / 2));
    if (!targets.length) return false;
    visited.push(here);
    if (await stepOut(action, player, visited, undefined, 'elevation', rejected,
      undefined, undefined, 35, { volume, exactTargets: targets })) continue;
    // RS4GCj: boxed in below a broken stair, cut a step beside it. Leave the remaining stairs intact.
    const stuck = await action('observe');
    if (!stuck?.inWorld || stuck.dead || stuck.onFire || !stuck.onGround || stuck.inWater) return false;
    if (String(feet(stuck)) !== String(here)) continue;
    const dogs = await action('get_entities', { type: DOG, radius: 3 });
    if (!dogs?.entities || !await cutScoutingFoothold(action, stuck, {
      anchor: stairs[0], rejectedClimbs, allowCeiling: true, protectedGround,
      protectedDog: dogs.entities[0]?.pos, requireFooting: here,
    })) return false;
  }
  return false;
}

export async function leaveQuarry(action, stairs, {
  chooseEscape, waitForCoaching, prepareQuarryCompanion, releaseQuarryCompanion,
} = {}) {
  if (!stairs.length) return;
  let companionWoke = Boolean(await prepareQuarryCompanion?.());
  const entry = stairs[0];
  const reachedSurface = async () => {
    const player = await action('observe');
    return player?.onGround && !player.inWater && player.position.y >= entry[1];
  };
  for (const pos of [...stairs].reverse()) {
    let drivenBack = false;
    let landed = await climbQuarry(action, pos, chooseEscape, entry[1], () => { drivenBack = true; });
    let surfaced = !landed && await reachedSurface();
    if (!landed && !surfaced && !drivenBack && await waitForCoaching?.({ reason: 'Quarry exit blocked', target: pos })) {
      landed = await climbQuarry(action, pos, chooseEscape, entry[1]);
      surfaced = !landed && await reachedSurface();
    }
    if (!landed && !surfaced) surfaced = await seekAlternateQuarrySurface(action, stairs, drivenBack);
    if (!landed && !surfaced) {
      // wsco4p: a slip into a cave left the next stair four blocks up, with dirt, stone and a
      // pickaxe in the pack. A player digs and pillars back to the stairs.
      await tunnelTowardCompanion(action, async () => {
        const at = (await action('observe'))?.position;
        return at && { pos, distance: Math.hypot(pos[0] + 0.5 - at.x, pos[1] - at.y, pos[2] + 0.5 - at.z) };
      }, 32);
      landed = await climbQuarry(action, pos, chooseEscape, entry[1]);
      surfaced = !landed && await reachedSurface();
    }
    if (!landed && !surfaced) throw new ExpeditionStall('Could not find a safe way back up the quarry stairs');
    // Mushroom may be asleep well above the bottom. Check from each settled
    // stair without letting the wake attempt step away from the known route.
    if (!companionWoke) companionWoke = Boolean(await prepareQuarryCompanion?.({ stayOnLanding: true }));
    if (surfaced) {
      await releaseQuarryCompanion?.();
      return;
    }
  }
  await releaseQuarryCompanion?.();
}

async function reenterQuarry(action, stairs, landing) {
  const entrance = stairs[0];
  const visited = [];
  const rejected = new Set();
  for (let attempt = 0; attempt < 16; attempt++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.health < 14) return [];
    const here = feet(player);
    if (player.onGround && here.join(',') === entrance.join(',')) break;
    if (Math.hypot(...here.map((n, axis) => n - entrance[axis])) > 45 || attempt === 15) return [];
    visited.push(here);
    await stepOut(action, player, visited, entrance, undefined, rejected);
  }
  const retraced = [];
  const route = [...stairs, landing];
  for (let index = 0; index < stairs.length; index++) {
    const player = await action('observe');
    if (!player?.onGround || player.health < 14) break;
    const here = feet(player);
    const tile = route[index + 1];
    const { cells, stats } = await action('get_blocks', { center: here, size: [5, 7, 5], format: 'json' });
    const reachable = (from, to) => String(dryWaypoint(cells, from, [], to)) === String(to);
    if (stats?.unloadedChunks || String(here) !== String(route[index]) || !reachable(here, tile)) break;
    if (await reachQuarryLanding(action, tile, here[1] - tile[1])) {
      retraced.push(here);
      continue;
    }
    // A walk can settle one stair farther downhill. Keep the marked route only
    // when the extra stair is still walkable and the player has stopped on it.
    const next = route[index + 2];
    if (next && reachable(tile, next) && await settleOnDryStep(action, next, setTimeout, true, 14)) {
      retraced.push(here, tile);
      index++;
      continue;
    }
    const stopped = await action('observe');
    if (!stopped?.onGround || stopped.inWater || stopped.health < 14) break;
    const [x, y, z] = feet(stopped);
    // Momentum can also carry the player onto neighboring solid ground at
    // the same level. Walk back onto the marked stair if both tiles fit.
    if (y !== tile[1] || Math.abs(x - tile[0]) + Math.abs(z - tile[2]) !== 1
        || !reachable([x, y, z], tile) || !await reachQuarryLanding(action, tile, 0)) break;
    retraced.push(here);
  }
  return retraced;
}

export async function openNearbyExpeditionTable(action, { tryShelterExit = false, fieldCamp, spareTableCamp } = {}) {
  const player = await action('observe');
  // aafRM8: a table four blocks away can still be within reach across camp.
  const area = await action('get_blocks', { center: feet(player), size: [9, 5, 9], format: 'json' });
  const open = async pos => await action('look', { at: pos })
    // prXiyA: when the center is hidden, use any face the native reach check can hit.
    && (String((await action('observe'))?.crosshair?.pos) === String(pos)
      || (await action('can_reach', { pos, operation: 'block' }))?.ok)
    && await openWorkbench(action, pos);
  for (const cell of area?.cells.filter(cell => cell.b === 'minecraft:crafting_table') ?? []) {
    const pos = [cell.x, cell.y, cell.z];
    if (await open(pos)) return pos;
    if (!tryShelterExit || area.stats?.unloadedChunks || !safeCompanionWait(player) || !(player.timeOfDay < 11_000)) continue;
    const exit = shelterExitBeside(area.cells, feet(player), pos);
    if (exit && await leaveShelter(action, exit) && await open(pos)) return pos;
  }
  // cBVwQt: walk to the known field workbench when a ready upgrade is out of reach.
  if (fieldCamp?.table && blockReachDistance(player.position, fieldCamp.table) > BLOCK_REACH) {
    const { bed, table } = fieldCamp;
    const leash = BED_REACH + 2;
    if (await reachQuarryWorkbench(action, bed, table, leash) && await open(table)) return table;
  }
  // 6vduwB: set down a replaceable travel table when camp has room but no usable bench.
  if (spareTableCamp && area?.cells && nearbyBuildingSpots(area.cells, player.position, false, true).length) {
    const table = await placeCampWorkbench(action, spareTableCamp, false);
    if (table && await openWorkbench(action, table)) return table;
  }
}

// 2H1zdN: a dark oak trunk stood between the player and a placed bed for 487 seconds. A player chops a log
// or pushes through leaves in the line, like dirt or snow, then clicks again.
// TX9yM4: a go_to that timed out mid-hop left the player airborne at every check, so the snow block between
// the player and the bed was never cut and the bot cycled for 3 minutes until a zombie arrived. A player lets
// the hop finish, then cuts.
export async function clearBlockSightline(action, target) {
  let cleared = false;
  for (let cut = 0; cut < 3; cut++) {
    const reach = await action('can_reach', { pos: target, operation: 'block', suggest: true });
    if (reach?.status !== 'blocked' || !Array.isArray(reach.blockedAt)) break;
    const blocker = reach.blockedAt;
    if (String(blocker) === String(target)) break;
    const player = await observeAfterLanding(action);
    if (!player?.inWorld || !player.onGround || player.dead || player.health < 8
        || blocker[1] < Math.floor(player.position.y) || isBelowFootprint(player.position, ...blocker)) break;
    const view = await action('get_blocks', { center: blocker, size: [1, 1, 1], format: 'json' });
    const block = view?.cells?.[0]?.b;
    if (!block || view.stats?.unloadedChunks || !/^minecraft:(stone|cobblestone|dirt|grass_block|coarse_dirt|podzol|snow_block|snow|gravel|sand|andesite|diorite|granite|deepslate|[a-z_]+_log|[a-z_]+_leaves)$/.test(block)) break;
    const mined = await action('break_block', { pos: blocker, maxTicks: 100 });
    if (mined?.status === 'blocked' || mined?.ok === false) break;
    cleared = true;
  }
  return cleared;
}

async function openCampTable(action, table, visited, { entrance, allowMissing = false, giveUp = false } = {}) {
  const rejectedSteps = new Set();
  const rejectedClimbs = new Set();
  let closest = Infinity;
  let detours = 0;
  while (true) {
    const player = await action('observe');
    // 7aYcYp: a table across the cut can be within reach at eye level.
    const distance = blockReachDistance(player.position, table);
    if (distance <= BLOCK_REACH) {
      if (await openWorkbench(action, table)) return true;
      if (allowMissing) {
        const view = await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' });
        if (view?.cells && !view.stats?.unloadedChunks && !view.cells.some(cell => cell.b === 'minecraft:crafting_table')) {
          return false;
        }
      }
      // nRpzvT: the table sat inside a hillside and a stone corner hid it from the
      // player's eyes. A player digs out whatever stands in the line, then clicks again.
      if (await clearBlockSightline(action, table) && await openWorkbench(action, table)) return true;
    }
    // bvJmr6: only charge a detour if we did not reach a new block closer to the table.
    const remaining = Math.floor(distance);
    if (remaining < closest) closest = remaining;
    else if (++detours >= 24) {
      // lokXUX: use the shelter route once if its doorstep puts the table in reach.
      if (!entrance) break;
      const [x, y, z] = entrance;
      if (blockReachDistance({ x: x + 0.5, y, z: z + 0.5 }, table) > BLOCK_REACH) break;
      await walkBackToShelterEntrance(action, entrance);
      entrance = undefined;
      continue;
    }
    visited.push(feet(player));
    // xR5LDh: When the walk back to the workbench repeats, cut a surveyed stair out.
    await stepBackTo(action, player, visited, table, 3, false, rejectedSteps, { rejectedClimbs, allowTwoBlockDrop: true });
  }
  if (giveUp) return;
  throw new Error('Could not walk back to the crafting table after quarrying');
}

export async function takeCover(action, threats = [], { urgent = false, maxDrop } = {}) {
  const player = await action('observe');
  if (!player?.inWorld || player.dead || (!urgent && (player.timeOfDay < 12_000 || player.timeOfDay >= 23_500))) {
    return false;
  }
  const center = feet(player);
  const area = await action('get_blocks', { center, size: [19, 9, 19], format: 'json' });
  if (!area || area.stats?.unloadedChunks) return false;
  const cover = nearestCover(area.cells, center, { maxDrop });
  if (!cover) return false;
  const visited = [];
  const rejected = new Set();
  for (let attempt = 0; attempt < 8; attempt++) {
    const position = await action('observe');
    if (!position?.inWorld || position.dead) return false;
    const tile = feet(position);
    if (tile.join(',') === cover.join(',')) return true;
    visited.push(tile);
    if (!await stepOut(action, position, visited, cover, undefined, rejected, undefined, threats.length ? threats : undefined,
      90, { exactTargets: [cover] })) return false;
  }
  return false;
}

export async function recoverUnderCover(action, player) {
  return withPlayerShelterGoal(() => recoverAtShelter(action, player));
}

async function recoverAtShelter(action, player) {
  const canRest = state => state?.inWorld && !state.dead && state.onGround && !state.inWater
    && !state.threats?.some(threat => threat.distance <= 18);
  if (!canRest(player) || player.health >= 8) return false;
  const stock = player.food < 18 ? await action('get_inventory') : undefined;
  const meal = stock && [...COOKED_FOOD, ...BACKUP_FOOD, MUTTON].find(item => count(stock, item));
  if (player.food < 18 && !meal) return false;
  if (!await takeCover(action, [], { urgent: true })) return false;
  const sheltered = await action('observe');
  if (!canRest(sheltered) || sheltered.health < player.health) return false;
  const tile = String(feet(sheltered));
  if (sheltered.food < 18 && (!meal || !await eatExpeditionMeal(action, sheltered, meal))) return false;
  for (let check = 0; check <= 48; check++) {
    const resting = await action('observe');
    if (!canRest(resting) || resting.health < sheltered.health || String(feet(resting)) !== tile) return false;
    if (resting.health >= 8) {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'healed_under_cover',
        tile: feet(resting), beforeHealth: player.health, health: resting.health, food: resting.food }));
      return true;
    }
    if (resting.food < 18) return false;
    if (check < 48) {
      action.reportStationary?.('healing');
      await setTimeout(1_000);
    }
  }
  return false;
}

export async function selectShieldUseSlot(action) {
  const inventory = await action('get_inventory');
  const shield = inventory?.slots.find(stack => stack.id === SHIELD && durability(stack) > 0
    && (stack.slot === 40 || stack.slot < 9));
  if (!shield) return false;
  const slot = shield.slot !== 40 ? shield.slot : Array.from({ length: 9 }, (_, index) => index).find(index =>
    !inventory.slots.some(stack => stack.slot === index && !/_(?:sword|pickaxe|shovel|axe|hoe)$/.test(stack.id)));
  if (slot === undefined) return false;
  if (inventory.selectedSlot !== slot) await action('select_slot', { slot });
  return true;
}

async function strafeToCoverWithShield(action, player, archer) {
  if (!await selectShieldUseSlot(action)) return false;
  const here = feet(player);
  const area = await action('get_blocks', { center: here, size: [13, 9, 13], format: 'json' });
  if (!area || area.stats?.unloadedChunks) return false;
  const cover = nearestCover(area.cells, here, { maxDrop: 1 });
  if (!cover || Math.abs(cover[0] - here[0]) + Math.abs(cover[2] - here[2]) !== 1
      || Math.abs(cover[1] - here[1]) > 1
      || !dryWaypoint(area.cells, here, [], cover, 'elevation', new Set(), undefined, [cover])) return false;
  const threats = await action('get_entities', { type: archer.type, radius: 18, max: 16 });
  const shooter = threats?.entities.find(entity => entity.id === archer.id);
  if (!shooter) return false;

  const yawToward = (dx, dz) => Math.atan2(-dx, dz) * 180 / Math.PI;
  const travelYaw = yawToward(cover[0] - here[0], cover[2] - here[2]);
  const threatYaw = yawToward(shooter.pos[0] - player.position.x, shooter.pos[2] - player.position.z);
  const choices = [['back', 180], ['left', 90], ['right', -90]].map(([key, offset]) => {
    const yaw = ((travelYaw + offset + 540) % 360) - 180;
    return { key, yaw, facing: Math.cos((yaw - threatYaw) * Math.PI / 180) };
  });
  const { key, yaw, facing } = choices.sort((a, b) => b.facing - a.facing)[0];
  if (facing < 0.5 || !await action('look', { yaw, pitch: 15 })) return false;
  try {
    for (let pulse = 0; pulse < 3; pulse++) {
      const movement = await action('move', { [key]: true, jump: cover[1] > here[1], ticks: 11, wait: false });
      if (!movement?.started) return false;
      const blocked = await action('use_item', { ticks: 14 });
      if (!blocked?.completed || blocked.health < player.health) return false;
      const current = await action('observe');
      if (!current?.inWorld || current.dead || current.inWater || current.health < player.health) return false;
      const now = feet(current);
      if (now[0] === cover[0] && now[2] === cover[2]) {
        return await settleOnDryStep(action, cover, setTimeout, false, player.health);
      }
    }
    return false;
  } finally {
    await action('stop');
  }
}

export async function sleepNearby(action, player) {
  return withPlayerShelterGoal(() => sleepAtNearbyShelter(action, player));
}

async function sleepAtNearbyShelter(action, player) {
  if (!isBedtime(player)) return false;
  const center = feet(player);
  const area = await action('get_blocks', { center, size: [23, 7, 23], format: 'json' });
  const beds = area.cells.filter(({ b }) => b.startsWith('minecraft:') && b.endsWith('_bed'))
    .map(({ x, y, z }) => [x, y, z]);
  const distance = (from, to) => Math.hypot(...from.map((value, index) => value - to[index]));
  const bed = beds.filter(pos => distance(center, pos) <= 10)
    .sort((first, second) => distance(center, first) - distance(center, second))[0];
  if (!bed) return false;
  const visited = [];
  const rejected = new Set();
  for (let approach = 0; approach < 6; approach++) {
    const current = await action('observe');
    if (!current?.inWorld || current.dead || !isBedtime(current)) return false;
    const here = feet(current);
    if (distance(here, bed) <= 3) {
      if (!await useNativeBed(action, bed)) return false;
      for (let check = 0; check < 24; check++) {
        await setTimeout(500);
        const woke = await action('observe');
        if (woke?.inWorld && !woke.screen && woke.timeOfDay <= 1_200) return true;
      }
      return false;
    }
    visited.push(here);
    await stepOut(action, current, visited, bed, undefined, rejected);
  }
  return false;
}

async function sleepInField(action, player) {
  const canSleep = state => state?.inWorld && !state.dead && state.onGround && !state.inWater
    && state.health >= 14 && isBedtime(state)
    && !state.threats?.some(threat => threat.distance < 11);
  if (!canSleep(player)) return false;
  let stock = await action('get_inventory');
  if (!stock && canSleep(await action('observe'))) stock = await action('get_inventory');
  const carried = stock?.slots.find(stack => /^minecraft:\w+_bed$/.test(stack.id));
  if (!carried) return false;
  const landing = await placeBeside(action, carried.id, { required: false });
  if (!landing || !await sleepNearby(action, await action('observe'))) return false;

  const woke = await action('observe');
  if (woke?.onGround && !woke.inWater && !woke.threats?.some(threat => threat.distance < 11)) {
    const area = await action('get_blocks', { center: landing, size: [3, 1, 3], format: 'json' });
    if (area && hasPlacedBed(area.cells, landing, carried.id)
        && (await action('break_block', { pos: landing, maxTicks: 55 }))?.broken
        && !count(await action('get_inventory'), carried.id)) {
      const drops = await action('get_entities', { type: 'item', radius: 6 });
      const bed = drops?.entities.find(entity => entity.item?.id === carried.id
        && Math.hypot(...entity.pos.map((value, axis) => value - landing[axis] - 0.5)) <= 2);
      if (bed) await action('go_to', { entityId: bed.id, stopDistance: 0.3, maxTicks: 45 });
    }
  }
  return true;
}

export async function sleepOnOverworldRoute(action, player) {
  return withPlayerShelterGoal(() => sleepAtRouteShelter(action, player));
}

async function sleepAtRouteShelter(action, player) {
  return await sleepNearby(action, player) || await sleepInField(action, player);
}

export function safeToLightShelter(player, anyDimension = false, { inPlace = false } = {}) {
  return safeCompanionWait(player, { inPlace, radius: 16 }) && !player.screen
    && (anyDimension || player.dimension === 'minecraft:overworld');
}

// U1wwKF: split a spare log for fuel and sticks, keeping one log for charcoal.
function needsTorchPlanks(stock) {
  return !charcoalFuel(stock.slots) || (!count(stock, 'minecraft:stick')
    && !stock.slots.some(stack => stack.id.endsWith('_planks') && stack.count >= 3));
}

export function hasShelterLightingSupplies(stock) {
  if (!stock?.slots) return false;
  if (count(stock, 'minecraft:torch')) return true;
  const logs = stock.slots.reduce((sum, stack) => sum + (stack.id.endsWith('_log') ? stack.count : 0), 0);
  if (count(stock, COAL) || count(stock, CHARCOAL)) {
    return logs > 0 || count(stock, 'minecraft:stick') > 0
      || stock.slots.some(stack => stack.id.endsWith('_planks') && stack.count >= 2);
  }
  return count(stock, FURNACE) > 0 && logs >= (needsTorchPlanks(stock) ? 2 : 1);
}

// QDrk3e: 18 logs and a furnace counted as light, but a route never stops to smelt: 17 dark stone swings
// at block light 0 with no torch. Only a torch lights the face.
export function stillUnlit(sample, stock) {
  if (Math.max(sample.block_light, sample.sky_light) <= 7 && !count(stock, 'minecraft:torch')) return 'unlit';
}

export function isScreenedThreat(mob) {
  return mob.lineOfSight === false && !mob.hissing && mob.type !== 'minecraft:warden';
}

// oaqcUm: use a torch already in hand while cover keeps threats beyond reach.
// SAdMCH: only a screened zombie gives us time to switch slots at this range.
export function canLightCoveredStep(player, anyDimension = true, before = player) {
  if (!Array.isArray(player?.threats) || player.health < 18 || player.agent?.useTicksLeft > 0) return false;
  const held = before.mainHand?.id === 'minecraft:torch' && player.mainHand?.id === 'minecraft:torch';
  const threats = player.threats.filter(t => !(isScreenedThreat(t) && t.distance > 4.5
    && (held || t.type === 'minecraft:zombie')));
  return safeToLightShelter({ ...player, threats }, anyDimension, { inPlace: true });
}

export async function lightCoveredStep(action, player, stock, wallTorch) {
  const held = player?.mainHand?.id === 'minecraft:torch';
  const torch = stock?.slots?.find(s => s.id === 'minecraft:torch' && s.count && Number.isInteger(s.slot)
    && s.slot >= 0 && s.slot < 9 && (!held || s.slot === player.selectedSlot));
  if (!torch || !canLightCoveredStep(player)) return;
  const center = feet(player);
  const area = await action('get_blocks', { center, size: [9, 5, 9], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks || area.cells.some(c =>
    /:(?:lava|fire|soul_fire|torch|wall_torch|lantern)$/.test(c.b))) return;
  const mark = wallTorch?.(area.cells, center);
  const pos = wallTorch ? mark?.torch : nearbyBuildingSpots(area.cells, player.position, false, true)
    .find(([x, y, z]) => Math.hypot(x - center[0], y - center[1], z - center[2]) <= 2);
  if (!pos) return;
  if (!held && (await action('select_slot', { slot: torch.slot }))?.mainHand?.id !== torch.id) return;
  const current = await action('observe');
  if ((held || mark) && (current?.mainHand?.id !== torch.id || current.selectedSlot !== torch.slot)) return;
  const safe = canLightCoveredStep(current, true, player) && current.dimension === player.dimension
    && String(feet(current)) === String(center);
  if (mark) {
    try {
      if (safe) return await clickWallTorch(action, mark);
    } finally {
      if (Number.isInteger(player.selectedSlot) && player.selectedSlot !== torch.slot) {
        await action('select_slot', { slot: player.selectedSlot });
      }
    }
    return;
  }
  if (!safe) return;
  const result = await action('place_block', { pos });
  if (result?.placed && /^minecraft:(?:wall_)?torch$/.test(result.blockAtPos)) return pos;
}

async function clickWallTorch(action, mark) {
  const result = await action('interact_block', { pos: mark.wall, face: mark.face });
  if (!result?.success) return;
  await setTimeout(125);
  const proof = await action('get_blocks', { center: mark.torch, size: [1, 1, 1], format: 'json' });
  if (proof?.cells.some(block => block.b === 'minecraft:wall_torch')) return mark.torch;
}

export function lightOverworldShelter(action) {
  return lightPassage(action);
}

export async function lightPassage(action, { anyDimension = false, reserve = 0, smelt = true, placeTorch, wallTorch } = {}) {
  const torch = 'minecraft:torch';
  // 8T21t8: place a carried torch under cover. Crafting and smelting still need quiet.
  const canPlace = player => safeToLightShelter(player, anyDimension, { inPlace: true });
  const safe = player => safeToLightShelter(player, anyDimension);
  // KWYPwW: the player can step off a stair during the inventory check. Survey from the landing.
  const player = await observeAfterLanding(action);
  if (!canPlace(player)) {
    // 3eaIDb: a wall marker behind cover needs just the same hotbar click as a stair torch.
    if (!wallTorch || !canLightCoveredStep(player, anyDimension)) return;
    return lightCoveredStep(action, player, await action('get_inventory'), wallTorch);
  }
  const here = feet(player);
  const area = await action('get_blocks', { center: here, size: [9, 5, 9], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks || area.cells.some(({ x, y, z, b }) =>
    /:(?:lava|fire|soul_fire)$/.test(b) && Math.hypot(x - here[0], y - here[1], z - here[2]) <= 2)) return;
  // U9LzKq: light travels between block faces, not diagonally across a corner.
  const nearby = area.cells.some(({ x, y, z, b }) => /:(?:torch|wall_torch|lantern)$/.test(b)
    && Math.abs(x - here[0]) + Math.abs(y - here[1]) + Math.abs(z - here[2]) <= 3);

  let stock = await action('get_inventory');
  if (!hasShelterLightingSupplies(stock)) return;
  if ((!nearby || reserve) && count(stock, torch) < Math.max(1, reserve) && safe(player)) {
    const needsFuel = !count(stock, COAL) && !count(stock, CHARCOAL);
    // Slow furnace work is useful at zero reserve. Existing torches let us
    // keep moving until we find coal or a safe place to smelt again.
    if (needsFuel && !count(stock, torch)) {
      if (!smelt) return;
      if (needsTorchPlanks(stock)) {
        const log = stock.slots.find(stack => stack.id.endsWith('_log') && stack.count > 0);
        if (!await craftTorchPlanks(action, log.id) || !safe(await action('observe'))) return;
      }
      const furnace = await placeBeside(action, FURNACE, { required: false });
      if (!furnace) return;
      let smelted = false;
      const canContinue = async () => safe({ ...await action('observe'), screen: undefined });
      try {
        if (await openFurnace(action, furnace, canContinue)) {
          smelted = await makeExpeditionCharcoal(action, { pos: furnace, canContinue });
        }
      } finally {
        await action('stop', { closeScreen: true });
        if (safe(await action('observe'))) await recoverPlacedFurnace(action, furnace);
      }
      if (!smelted) return;
      stock = await action('get_inventory');
    }
    if (count(stock, COAL) + count(stock, CHARCOAL) > 0) {
      const batches = Math.ceil((Math.max(1, reserve) - count(stock, torch)) / 4);
      for (let batch = 0; batch < batches; batch++) {
        if (!safe(await action('observe')) || !await craftTorchBatch(action)) break;
      }
    }
  }
  if (nearby || !canPlace(await action('observe')) || !count(await action('get_inventory'), torch)) return;
  if (wallTorch) {
    const mark = wallTorch(area.cells, here);
    if (!mark) return;
    await hold(action, torch);
    return clickWallTorch(action, mark);
  }
  const spot = placeTorch ? await placeTorch(action, here, area.cells)
    : await placeBeside(action, torch, { required: false, canContinue: canPlace });
  if (!spot) return;
  const proof = await action('get_blocks', { center: spot, size: [1, 1, 1], format: 'json' });
  if (proof?.cells.some(block => block.b === torch || block.b === 'minecraft:wall_torch')) return spot;
}

export async function waitForDaylightRecovery(action, bed, report, options) {
  return withPlayerShelterGoal(() => waitAtShelterForDaylight(action, bed, report, options));
}

async function waitAtShelterForDaylight(action, bed, report, {
  protectCompanion, resumeEarly, foragingCompanion, lightShelter,
} = {}) {
  const visited = [];
  const rejected = new Set();
  let nextShelter = 0;
  let nextSleep = 0;
  let nextLighting = 0;
  let nightDeadline;
  let lastTick = -Infinity;
  let lastAdvanceAt = performance.now();
  for (;;) {
    let player = await action('observe');
    assert.ok(player?.inWorld && !player.dead, 'The player did not survive the night before the reunion');
    if (player.screen === 'PauseScreen' && player.gameTime === lastTick) {
      await action('stop', { closeScreen: true });
      player = await action('observe');
      assert.ok(player?.inWorld && !player.dead, 'The player did not survive the night before the reunion');
    }
    if (player.inWater) {
      assert.ok(await swimToDryGround(action, player, false, bed), 'Could not reach a dry bank while waiting for daylight');
      continue;
    }
    if (await protectCompanion?.(player)) {
      // A catch-up wait can repeat while Mushroom skirts an uneven ledge.
      // Check for cover using the current position even when the dog caught up.
      player = await action('observe');
      assert.ok(player?.inWorld && !player.dead, 'The player did not survive the night before the reunion');
      if (player.inWater) continue;
    }
    if (player.timeOfDay < 12_000 || await resumeEarly?.(player)) return;
    assert.ok(Number.isFinite(player.gameTime) && Number.isFinite(player.timeOfDay),
      'The player has no readable Overworld clock for the daylight wait');
    // Brief evasions can produce many more observations than a quiet wait.
    // Budget the rest of the night in world ticks, with a separate stall limit.
    nightDeadline ??= player.gameTime + 24_000 - player.timeOfDay + 400;
    if (player.gameTime > lastTick) {
      lastTick = player.gameTime;
      lastAdvanceAt = performance.now();
    }
    if (player.gameTime >= nightDeadline || performance.now() - lastAdvanceAt > 60_000) {
      throw new Error('Could not reach daylight safely before the reunion');
    }
    if (foragingCompanion) {
      const nearby = await action('get_entities', { type: DOG, radius: 32 });
      const dog = nearby?.entities.find(entity => entity.uuid === foragingCompanion);
      if (!dog || dog.health <= 8 || dog.recentlyHurt || dogMealCount(await action('get_inventory')) > 0) return;
    }
    if (player.gameTime >= nextSleep) {
      nextSleep = player.gameTime + 70;
      if (await sleepOnOverworldRoute(action, player)) {
        await report?.('Slept until daylight before looking for Mushroom.');
        return;
      }
    }
    if (player.gameTime >= nextShelter) {
      nextShelter = player.gameTime + 160;
      const nearby = await action('get_entities', { radius: 12, max: 64 });
      const hazards = nearby?.entities.filter(entity => entity.hostile).map(entity => entity.pos) ?? [];
      // A quarry can be sheltered a few steps below an exposed entrance.
      // The dry-route check still limits each individual descent to one block.
      if (await takeCover(action, hazards, { maxDrop: 3 })) {
        await report?.('Found cover while waiting for a daylight route to Mushroom.');
        continue;
      }
      // AWKuBd: even a failed search can move us while defending Mushroom.
      // Reassess nearby hostiles from the new footing before choosing a retreat.
      if (hazards.length || player.threats?.length) continue;
    }
    if (await retreatFromNearbyMob(action, player, visited, rejected, 7, 16, 16)) continue;
    if (lightShelter && player.gameTime >= nextLighting) {
      nextLighting = player.gameTime + 600;
      if (await lightShelter()) continue;
    }
    action.reportStationary?.('daylight', player.gameTime);
    await setTimeout(2_500);
  }
}

// kuBWio: earn one more step only by setting a new closest distance to the same tree.
export function finishTimberApproach(player, approach, radius, previous) {
  if (!approach?.trail.length || (previous && previous.approach !== approach)
      || !safeCompanionWait(player) || !player.position || !(player.food > 0)
      || player.dimension !== 'minecraft:overworld' || !(player.timeOfDay < FIELD_CAMP_WORK_END)) return;
  const [tx, ty, tz] = approach.target;
  // EJ07eT: distinct tiles can both be ten whole blocks away. Compare the full distances.
  const range = ([x, y, z]) => Math.hypot(tx - x, ty - y, tz - z);
  const remaining = range(feet(player));
  const best = previous?.remaining ?? Math.min(...approach.trail.map(range));
  if (remaining <= radius && remaining < best) return { approach, remaining };
}

// gyXrqY: an uphill climb toward timber earns back a search step each time it reaches new height.
export function earnedClimbStep(height, y) {
  return Number.isFinite(height) && Number.isFinite(y) && y > height;
}

// M20X6Q: walking a stepped sandstone hillside takes one ledge per walk, so the 110-step search ended
// after three minutes of daylight. A short step up or down onto new ground doesn't spend a search step.
export function earnedLedgeStep(trail, from, to) {
  if (!from || !to || Math.abs(to.y - from.y) < 0.5) return false;
  const [x, z] = [Math.floor(to.x), Math.floor(to.z)];
  return Math.hypot(to.x - from.x, to.z - from.z) < 3 && !trail.some(([tx, , tz]) => tx === x && tz === z);
}

export function canContinueTimberScout(player, trail, radius, woodCounts = []) {
  // T3lv18, liMcEl: a real pickup also counts as progress on familiar ground.
  const stretch = 24;
  const earlier = trail.slice(0, -stretch);
  const gainedWood = woodCounts.length > stretch && woodCounts.at(-1) > woodCounts.at(-stretch - 1);
  return Boolean(player?.inWorld && player.position && !player.dead && player.onGround && !player.inWater
    && !player.onFire && player.health >= 14 && player.food > 6 && player.dimension === 'minecraft:overworld'
    && player.timeOfDay < FIELD_CAMP_WORK_END && !player.threats?.some(threat => threat.distance <= 12)
    && (gainedWood || (earlier.length && earlier.every(([x, , z]) =>
      Math.hypot(player.position.x - x, player.position.z - z) >= radius))));
}

export function canShelterTimberScout(player) {
  return Boolean(player?.inWorld && !player.dead && player.onGround && !player.inWater && !player.onFire
    && player.health >= 8 && player.health < 14 && isBedtime(player)
    && Array.isArray(player.threats) && !player.threats.some(isImmediateShelterThreat));
}

// Shelter plans name the air block above the floor. On mud the player's feet sink one eighth of a block.
function dugoutFeet(player) {
  const tile = feet(player);
  if (player.onGround && player.position.y - tile[1] === FRACTIONAL_ROUTE_SUPPORT.get('minecraft:mud')) tile[1]++;
  return tile;
}

export async function shelterUnderRangedFire(action, player, {
  report, waitThroughNight = false, allowNearbySite = false, tendShelter, wait = setTimeout, volume: observed, fled,
} = {}) {
  if (!player.onGround || player.inWater) return false;
  let here = dugoutFeet(player);
  let volume = observed ?? await action('get_blocks', { center: here,
    size: allowNearbySite && !waitThroughNight ? [15, 11, 15] : [9, 11, 9], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  let plan = planEmergencyDugout(volume.cells, here);
  if (!plan && allowNearbySite) {
    const archers = player.threats?.filter(threat => threat.distance <= 14 && ARCHER.test(threat.type)) ?? [];
    const nearby = archers.length ? await action('get_entities', { radius: 15, max: 48 }) : undefined;
    const hazards = nearby?.entities.filter(entity => archers.some(threat => threat.id === entity.id)) ?? [];
    if (!hazards.length && (!waitThroughNight || archers.length)) return false;
    if (waitThroughNight) {
      volume = await action('get_blocks', { center: here, size: [15, 11, 15], format: 'json' });
      if (!volume?.cells || volume.stats?.unloadedChunks) return false;
    }
    const [x, y, z] = here;
    const distance = ([x, y, z], threat) => Math.hypot(x - threat.pos[0], y - threat.pos[1], z - threat.pos[2]);
    const from = [player.position.x, player.position.y, player.position.z];
    // iapHIE: the nearest firm ground can be one step above or below the sand.
    const stances = [y, y + 1, y - 1].flatMap(h => [1, 2, 3].flatMap(length => [
      [x - length, h, z], [x + length, h, z], [x, h, z - length], [x, h, z + length],
    ]));
    const nearbyPlan = allowSand => {
      for (const next of stances) {
        const step = [x + Math.sign(next[0] - x) + 0.5, y, z + Math.sign(next[2] - z) + 0.5];
        const candidate = planEmergencyDugout(volume.cells, next, undefined, { allowSand });
        if (!candidate || hazards.some(threat => distance(step, threat) < distance(from, threat))
            || String(dryWaypoint(volume.cells, here, [], undefined, 'surface', new Set(), undefined, [next])) !== String(next)) continue;
        return { next, candidate };
      }
    };
    // J76ROy: prefer firm ground, then a supported shaft here, then a safe step across the dune.
    let site = nearbyPlan(false);
    if (!site && waitThroughNight && volume.cells.some(({ b }) => /^minecraft:(?:red_)?sand$/.test(b))) {
      plan = planEmergencyDugout(volume.cells, here, undefined, { allowSand: true });
      if (!plan) site = nearbyPlan(true);
    }
    if (site) {
      const { next, candidate } = site;
      const moved = await action('go_to', { pos: next, stopDistance: 0.3, maxTicks: 25 });
      if (!moved?.arrived || !await settleOnDryStep(action, next, setTimeout, true, player.health, dugoutFeet)) return false;
      player = await action('observe');
      if (!player.onGround || player.inWater || String(dugoutFeet(player)) !== String(next)) return false;
      here = next;
      plan = candidate;
    }
  }
  // ahncgQ: in open desert, use supported sand only after looking for a firmer site.
  if (!plan && waitThroughNight && !allowNearbySite) plan = planEmergencyDugout(volume.cells, here, undefined, { allowSand: true });
  if (!plan) return false;
  const stock = await action('get_inventory');
  const material = [COBBLESTONE, 'minecraft:dirt'].find(item => count(stock, item) > 0)
    ?? stock.slots.find(stack => DUGOUT_LID.test(stack.id) && stack.count > 0)?.id;
  const heldPickaxe = stock.slots.some(({ id }) => TOOL_TIERS.some(tier => id === `minecraft:${tier}_pickaxe`));

  // Check that the pickaxe can finish the exit before opening a shaft in hard ground.
  const cuts = new Set([...plan.dig, ...plan.exit.flatMap(({ clear }) => clear)].map(String));
  const cutBlocks = volume.cells.filter(({ x, y, z }) => cuts.has(String([x, y, z]))).map(({ b }) => b);
  if (!material) {
    // An empty-handed scout can use the first turf block as a lid only on a hand-diggable route.
    const surface = volume.cells.find(cell => String([cell.x, cell.y, cell.z]) === String(plan.cap));
    // COjzLh: an empty-handed scout under sustained crossfire needs the same
    // dirt lid in daylight. Keep running if a pursuer is already close.
    // C0wb9L: a night scout on mesa had no dirt, planks or cobblestone, so it never dug in and zombies
    // took 14 HP. With a pickaxe, any block the shaft yields (terracotta, sand, stone) is the lid.
    const yieldsLid = /^minecraft:(?:grass_block|dirt|podzol)$/.test(surface?.b)
      || (heldPickaxe && (DIGGABLE.test(surface?.b) || requiresPickaxe(surface?.b)));
    if ((!waitThroughNight && !needsRangedCover(player, fled)) || !yieldsLid
        || (!heldPickaxe && cutBlocks.some(requiresPickaxe))) return false;
  }
  if (cutBlocks.some(requiresPickaxe)) {
    const pickaxeUses = [material, ...cutBlocks].filter(requiresPickaxe).length;
    const remaining = stock.slots.filter(({ id }) => TOOL_TIERS.some(tier => id === `minecraft:${tier}_pickaxe`))
      .reduce((total, stack) => total + durability(stack), 0);
    if (remaining < pickaxeUses) return false;
  }

  // Finish a committed shelter from dig to safe exit (vTQ2gz: the watcher jumped out between verified cuts).
  return withControllerWheel('finishing the dugout', () =>
    useEmergencyDugout(action, player, here, volume.cells, plan, material, { report, waitThroughNight, tendShelter, wait }));
}

// Full blocks a dugout roof can be made of (planks, or what a pickaxe digs out of dirt, sand and mesa).
const DUGOUT_LID = /^minecraft:(?:\w+_planks|dirt|cobblestone|(?:red_)?sand|gravel|stone|(?:\w+_)?terracotta|(?:red_)?sandstone)$/;
const DUGOUT_INTERRUPTION = /^interrupted: (?:defending against|took damage from) /;

// WoY9IX, SjYfE2: a knockback can briefly clear the opening. Wait for quiet before digging in either direction.
async function quietDugoutFooting(action, footing, wait, minimumHealth) {
  let quiet = 0;
  for (let poll = 0; poll <= 32; poll++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.inWater || player.onFire
        || !(player.health >= minimumHealth) || String(dugoutFeet(player)) !== String(footing)) return false;
    // 4QoKFu: another bolt lifted the scout in the same block. Wait for three new grounded samples.
    const exposed = player.threats?.some(threat => threat.distance <= 4 && threat.lineOfSight !== false);
    quiet = !player.onGround || exposed ? 0 : quiet + 1;
    if (quiet >= 3) return true;
    if (poll < 32) await wait(250);
  }
  return false;
}

async function useEmergencyDugout(action, player, here, cells, plan, material, {
  report, waitThroughNight, tendShelter, wait,
}) {
  const [x, , z] = here;
  let aligned = player;
  for (let adjustment = 0; ; adjustment++) {
    if (!aligned?.inWorld || aligned.dead || String(dugoutFeet(aligned)) !== String(here)) return false;
    const dx = x + 0.5 - aligned.position.x;
    const dz = z + 0.5 - aligned.position.z;
    const centered = Math.max(Math.abs(dx), Math.abs(dz)) <= 0.15;
    // 6vu8Lb: a bolt hit on the last step. Dig only if this footing still qualifies for cover.
    if (aligned.health < player.health
        && !(centered && aligned.onGround && !aligned.inWater && needsRangedCover(aligned))) return false;
    if (centered) break;
    if (adjustment >= 4) return false;
    await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true, ticks: 2 });
    aligned = await action('observe');
  }
  const [surfaceX, surfaceY, surfaceZ] = here;
  const surfaceCover = cells.find(({ x, y, z }) => x === surfaceX && y === surfaceY && z === surfaceZ)?.b;
  // ErbVZ7: clear walkable ground cover before aiming at the first block of the shaft.
  const upperCover = cells.some(({ x, y, z, b }) => x === surfaceX && y === surfaceY + 1 && z === surfaceZ
    && b === surfaceCover && TALL_COVER.test(b));
  if (GROUND_COVER.test(surfaceCover)) {
    const cover = upperCover ? [surfaceX, surfaceY + 1, surfaceZ] : here;
    if (!(await breakVisible(action, cover))?.broken) return false;
  }
  // Once the floor opens, finish the verified descent even if an arrow hits mid-fall.
  let footing = here;
  for (const block of plan.dig) {
    let removed = await breakVisible(action, block, undefined, { requireFooting: footing === here ? here : undefined });
    // sRHafN: while the floor is intact an interrupted scout can still retreat.
    if (footing === here && !removed?.broken && removed?.reason?.startsWith('interrupted:')) return false;
    // An arrow can interrupt the cut before knockback lifts the player.
    // Confirm stable footing before the single retry, as on the exit stairs.
    if (!removed?.broken && DUGOUT_INTERRUPTION.test(removed?.reason)) {
      if (await settleOnDryStep(action, footing, wait, true, 0, dugoutFeet, { allowNudge: false })
          && await quietDugoutFooting(action, footing, wait, 0)) removed = await breakVisible(action, block);
    }
    // pD5AeF: a husk followed the scout into the shaft and kept interrupting the cut. A player
    // fights the mob that is on them instead of ending the run; hand control back to combat.
    if (!removed?.broken && DUGOUT_INTERRUPTION.test(removed?.reason)) return false;
    assert.ok(removed?.broken && await settleOnDryStep(action, block, wait, false, 0, dugoutFeet, { stepOffRim: footing === here }),
      'Could not reach verified footing in the emergency dugout');
    footing = block;
    if (!material) {
      // The first step is still shallow enough to climb out if the drop was lost.
      for (let poll = 0; poll < 12; poll++) {
        const dug = (await action('get_inventory')).slots.find(stack => DUGOUT_LID.test(stack.id) && stack.count > 0);
        if (dug) {
          material = dug.id;
          break;
        }
        await wait(125);
      }
      if (!material) return false;
    }
  }
  // eKICcJ: the dirt we just dug out is quicker to reopen and leaves our planks for the bed.
  if (await hold(action, 'minecraft:dirt', { allowConsumed: true })) material = 'minecraft:dirt';
  else await hold(action, material);
  assert.equal((await action('place_block', { pos: plan.cap }))?.blockAtPos, material,
    'Could not close the top of the emergency dugout');
  await report?.('Closed the roof of the dugout. Waiting inside for daylight.');
  return leaveEmergencyDugout(action, plan, { report, waitThroughNight, tendShelter, wait });
}

export async function leaveEmergencyDugout(action, plan, { report, waitThroughNight, tendShelter, wait = setTimeout } = {}) {
  // z3Du5E: sprinting in a sealed shaft only burns food. Restore evasion before opening the roof.
  const evade = (await action('set_reflexes'))?.evadeCreepers;
  let health;
  try {
    if (evade) await action('set_reflexes', { evadeCreepers: false });
    ({ health, plan } = await waitForDugoutClearance(action, plan, { report, waitThroughNight, tendShelter, wait }));
  } finally {
    if (evade) await action('set_reflexes', { evadeCreepers: true });
  }
  // 5an3dS, nQkTZ1: if a mob interrupts the climb, wait back on the floor for a clear exit.
  let reopened = false;
  for (let attempt = 0; ; attempt++) {
    const out = await climbOutOfDugout(action, plan, health, wait, { reopened, canRetreat: attempt < 3 });
    if (out !== 'retreated') return out;
    // Dawn already came. A tunnel dug while waiting will have its own intact roof.
    const previous = plan;
    const sealed = await resealDugout(action, plan);
    ({ health, plan } = await waitForDugoutClearance(action, plan, { report, wait }));
    reopened = !sealed && plan === previous;
  }
}

// sCVsZA: the floor is no longer protected after cutting an exit. Close
// the entry at eye level first, then replace the roof before waiting.
async function resealDugout(action, plan) {
  // lcm5E0: steps dug down during the night need no reseal; the entry is the first step that was cut for it.
  const first = plan.exit.find(({ clear }) => clear.length);
  if (!first?.clear.some(pos => String(pos) === String(first.landing))) return false;
  const stock = await action('get_inventory');
  if (!count(stock, 'minecraft:dirt')) return false;
  if (stock.mainHand?.id !== 'minecraft:dirt' && !await hold(action, 'minecraft:dirt', { allowConsumed: true })) return false;
  for (const pos of [first.landing, plan.cap]) {
    const view = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
    if (!view?.cells || view.stats?.unloadedChunks || view.cells.length) continue;
    const result = await action('place_block', { pos });
    if (pos === plan.cap) return result?.blockAtPos === 'minecraft:dirt';
    if (result?.blockAtPos === 'minecraft:dirt' && count(stock, 'minecraft:dirt') < 2) return false;
  }
  return false;
}

async function moveUnderCover(action, player, plan, threats, wait) {
  // Look beyond the current threat radius so the other end is clear too.
  const { entities } = await action('get_entities', { radius: 24, max: 96 });
  const nearby = entities?.filter(entity => entity.hostile || threats.some(t => t.id === entity.id));
  if (!nearby?.length || threats.some(t => !nearby.some(e => e.id === t.id))) return;
  const hazards = nearby.map(entity => entity.pos);
  if (!hazards.every(pos => pos?.length === 3 && pos.every(Number.isFinite))) return;
  const [x, y, z] = plan.floor;
  const area = await action('get_blocks', { center: [x, y + 3, z], size: [25, 11, 25], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return;
  const next = planCoveredExit(area.cells, plan.floor, hazards, plan.passagesDug);
  if (!next) return;
  let previous = plan.floor;
  for (const landing of next.passage) {
    const [x, y, z] = landing;
    for (let cut = previous[1] + 1; cut >= y; cut--) {
      const block = [x, cut, z];
      assert.ok((await breakVisible(action, block))?.broken, 'Could not clear the covered passage');
    }
    await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 35 }, { nativeWalkOnly: true });
    assert.ok(await settleOnDryStep(action, landing, wait, true, player.health, dugoutFeet, { allowNudge: false }),
      'Could not reach the next step under cover');
    previous = landing;
  }
  return next;
}

export function furnaceAffordable(stock) {
  return !count(stock, FURNACE) && count(stock, COBBLESTONE) >= 8;
}

function stoneForKit(stock, needPick) {
  return (needPick ? 3 : 0) + (count(stock, FURNACE) ? 0 : 8);
}

const SHELTER_STAIR_STEPS = 3;

async function quarryShelterWalls(action, plan, { report, wait, onStep }) {
  const working = async () => {
    const player = await action('observe');
    return safeToLightShelter(player) && player.timeOfDay < 23_800 && String(dugoutFeet(player)) === String(plan.floor)
      ? player : null;
  };
  const survey = async () => {
    const area = await action('get_blocks', { center: plan.floor, size: [5, 5, 5], format: 'json' });
    return area?.cells && !area.stats?.unloadedChunks ? area.cells : null;
  };
  let reported = false;
  for (let step = 0; ; step++) {
    const stock = await action('get_inventory');
    const pick = stock.slots.find(item => item.id === PICKAXE);
    if (!pick) return;
    const needed = stoneForKit(stock, !count(stock, STONE_PICKAXE)) - count(stock, COBBLESTONE);
    const cuts = Math.min(needed, durability(pick) - PICKAXE_EXIT_RESERVE);
    if (cuts <= 0) return;
    let cells = await survey();
    if (!cells) return;
    const walls = dugoutStone(cells, plan);
    if (walls.length && !reported) {
      reported = true;
      await report?.('Gathering stone for tomorrow without opening the shelter.');
    }
    for (const pos of walls.slice(0, cuts)) {
      if (!await working()) return;
      await breakVisible(action, pos, undefined, { expectedBlock: 'minecraft:stone' });
    }
    if (walls.length >= needed || step >= SHELTER_STAIR_STEPS) return;
    // lcm5E0: not enough stone in these walls. Step down under the same lid and look again.
    cells = walls.length ? await survey() : cells;
    const next = cells && planShelterStep(cells, plan);
    const player = next && await working();
    if (!player) return;
    await report?.('Digging down a step for stone with the shelter still closed.');
    for (const pos of next.clear) {
      if (!await working() || !(await breakVisible(action, pos))?.broken) return;
    }
    await action('go_to', { pos: next.floor, stopDistance: 0.3, maxTicks: 35 }, { nativeWalkOnly: true });
    if (!await settleOnDryStep(action, next.floor, wait, true, player.health, dugoutFeet, { allowNudge: false })
        && String(dugoutFeet(await action('observe'))) !== String(next.floor)) return;
    const { clear, ...stepped } = next;
    plan = stepped;
    onStep(plan);
  }
}

const SUNPROOF_HOSTILE = /husk|parched|stray|bogged|wither_skeleton/;
export async function sunproofHostilesNear(action, radius = 24, { anyHostile = false } = {}) {
  const view = await action('get_entities', { radius, max: 96 });
  return (view?.entities ?? []).filter(entity => entity.hostile && (anyHostile || SUNPROOF_HOSTILE.test(entity.type ?? ''))
    && entity.distance <= radius);
}

// jmTr40: a mounted husk can cross the last 20 blocks while the player opens the stairs.
export async function saferDawnExit(action, plan, entities) {
  const hazards = entities.filter(e => e.hostile).map(e => e.pos);
  if (plan.passage || !hazards.length || hazards.some(pos => !Array.isArray(pos)
      || pos.length !== 3 || !pos.every(Number.isFinite))) return plan;
  const [x, y, z] = plan.floor;
  const distance = ([px, , pz], pos) => Math.hypot(px + 0.5 - pos[0], pz + 0.5 - pos[2]);
  const closing = hazards.filter(pos => distance(plan.exit.at(-1).landing, pos) < distance(plan.floor, pos) - 1);
  if (!closing.length) return plan;
  const center = [x, y + 3, z];
  const area = await action('get_blocks', { center, size: [11, 11, 11], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return plan;
  const hard = new Set(area.cells.filter(c => requiresPickaxe(c.b)).map(c => String([c.x, c.y, c.z])));
  // Only change direction for a hand-diggable stair with the original clearance on every landing.
  return planEmergencyDugout(area.cells, center, exit =>
    exit.every(({ landing, clear }) => hazards.every(pos => distance(landing, pos) > 7)
      && clear.every(block => !hard.has(String(block))))
    && closing.every(pos => distance(exit.at(-1).landing, pos) >= distance(plan.floor, pos) - 1),
  { allowSand: true, sealed: true }) ?? plan;
}

async function waitForDugoutClearance(action, plan, { report, waitThroughNight, tendShelter, wait }) {
  let coveredHealth;
  let healingChecks = 0;
  let triedMealAt;
  let sawNight = !waitThroughNight;
  let triedLight = false;
  let triedStone = false;
  const clearanceTicks = 400;
  let exitDeadline;
  let farWaitUntil;
  let previousThreats = [];
  let bestClearance;
  let lastTick = -Infinity;
  let lastAdvanceAt = performance.now();
  for (;;) {
    const hidden = await action('observe');
    if (hidden?.inWorld === false && !hidden.dead) throw new Error('The world closed while waiting in the dugout');
    assert.ok(hidden?.inWorld && !hidden.dead && Number.isFinite(hidden.health)
      && String(dugoutFeet(hidden)) === String(plan.floor), 'The dugout did not keep the player safe');
    coveredHealth ??= hidden.health;
    if (hidden.timeOfDay >= 12_000) sawNight = true;
    // 6QkVTN: lingering damage can outlast the retreat. Eat behind the lid and
    // recover to at least our entry health before opening or working on the exit.
    if (hidden.onGround && !hidden.inWater && !hidden.onFire && !hidden.screen
        && !hidden.threats?.some(t => t.lineOfSight !== false) && healingChecks < 48) {
      let ate = false;
      if (hidden.health < (hidden.maxHealth ?? 20) && hidden.food < 18 && hidden.food !== triedMealAt) {
        const meal = expeditionPlayerMeal(await action('get_inventory'));
        ate = meal && await eatExpeditionMeal(action, hidden, meal);
        triedMealAt = ate ? undefined : hidden.food;
      }
      if (ate || (hidden.health < coveredHealth && hidden.food >= 18)) {
        healingChecks++;
        action.reportStationary?.('healing', hidden.gameTime);
        await wait(2_500);
        continue;
      }
    }
    assert.ok(hidden.health >= coveredHealth, 'The dugout did not keep the player safe');
    // Q1VXqi: after sunrise, resume scouting when only distant mobs behind terrain remain.
    const daylight = sawNight && hidden.timeOfDay < 12_000;
    const threats = daylight ? (hidden.threats ?? []).filter(threat =>
      threat.distance <= 16 && !isDistantDaylightSpider(hidden, threat)) : [];
    // FymM0x: a mob gaining ground can reach the opening while we mine the lid.
    const approaching = threat => threat.id != null && previousThreats.some(previous =>
      previous.id === threat.id && previous.distance >= threat.distance + 1);
    let nearby = threats.filter(threat => isImmediateShelterThreat(threat) || approaching(threat));
    previousThreats = hidden.threats ?? [];
    // 2oTkK3: before lifting the lid, check the same clearance on every stair as on the floor.
    if (threats.length && !nearby.length) {
      const { entities } = await action('get_entities', { radius: 16, max: 96 });
      nearby = threats.map(threat => {
        const pos = entities.find(entity => entity.id === threat.id)?.pos;
        assert.ok(!plan.passage || (pos?.length === 3 && pos.every(Number.isFinite)),
          'Could not confirm the new stairs were clear after tunneling');
        if (!pos) return threat;
        const distance = Math.min(...plan.exit.map(({ landing: [x, y, z] }) =>
          Math.hypot(x + 0.5 - pos[0], y - pos[1], z + 0.5 - pos[2])));
        return { ...threat, distance };
      }).filter(isImmediateShelterThreat);
    }
    // hGD09R: a husk and a camel-husk parched stood 19 blocks off, beyond the 16-block threat list. The
    // player dug out at dawn, scouted into them and died in six seconds. Sun does not burn those
    // mobs, so look a little farther before opening the roof. The wait is bounded and never fails the run.
    // Qv3zAM: time spent waiting for a guarded stair also gives the distant mobs time to leave.
    // 6j6LTP: the player left the dugout at 2.8 HP (food 17, so no regeneration) with six hostiles inside 20
    // blocks and died to the first arrow. Below half health a player waits longer and for any hostile, not just
    // sunproof ones, to leave before opening the roof.
    const frail = hidden.health < (hidden.maxHealth ?? 20) / 2;
    if (daylight) farWaitUntil ??= hidden.gameTime + clearanceTicks * (frail ? 4 : 1);
    if (daylight && !nearby.length) {
      if (!Number.isFinite(hidden.gameTime)) return { health: coveredHealth, plan };
      if (hidden.gameTime >= farWaitUntil) {
        const view = await action('get_entities', { radius: 24, max: 96 });
        const next = await saferDawnExit(action, plan, view?.entities ?? []);
        if (next !== plan) await report?.('Taking a different stair away from the mobs at dawn.');
        return { health: coveredHealth, plan: next };
      }
      const far = await sunproofHostilesNear(action, 24, { anyHostile: frail });
      if (!far.length) return { health: coveredHealth, plan };
      await report?.(`Waiting for a ${far[0].type.replace('minecraft:', '')} to move off before leaving the dugout.`);
      await wait(2_500);
      continue;
    }
    assert.ok(Number.isFinite(hidden.gameTime) && Number.isFinite(hidden.timeOfDay),
      'The player has no readable Overworld clock in the emergency dugout');
    // aoBWoq: a slow night spent nearly every poll before sunrise. Give nearby mobs time to clear in world ticks.
    exitDeadline ??= hidden.gameTime + (daylight ? 0 : 24_000 - hidden.timeOfDay) + clearanceTicks;
    // 55IkYb: give a retreating mob time to clear the roof. Only a new full block of
    // daylight clearance counts, so a mob pacing over the same ground cannot renew the wait.
    if (daylight && nearby.every(threat => threat.lineOfSight === false)) {
      const clearance = Math.min(...nearby.map(threat => threat.distance));
      bestClearance ??= clearance;
      if (clearance >= bestClearance + 1) {
        bestClearance = clearance;
        exitDeadline = hidden.gameTime + clearanceTicks;
      }
    }
    if (hidden.gameTime > lastTick) {
      lastTick = hidden.gameTime;
      lastAdvanceAt = performance.now();
    }
    assert.ok(performance.now() - lastAdvanceAt <= 60_000, 'The Overworld clock stopped in the emergency dugout');
    // z3Du5E: if the roof stays guarded, look for a way farther under cover. Recheck
    // the new floor and every stair with fresh observations before opening anything.
    if (daylight && hidden.gameTime >= exitDeadline && hidden.onGround && !hidden.inWater && !hidden.onFire
        && threats.every(threat => threat.id != null && threat.lineOfSight === false)) {
      const next = await moveUnderCover(action, hidden, plan, threats, wait);
      if (next) {
        plan = next;
        // kuGRiP: judge the new exit from here. Time spent digging and distances from the old shaft don't apply.
        exitDeadline = undefined;
        bestClearance = undefined;
        previousThreats = [];
        await report?.('Moved under cover to check another way out.');
        continue;
      }
    }
    // D2TYzn: a skeleton idled in jungle shade over the lid until the run ended, with the player at
    // full health holding a sword. Once waiting has not worked, a healthy, armed player goes out to
    // meet one mob. A creeper is still waited out.
    // 6NtYlr: two skeletons sat in shade over the dugout until the dawn deadline killed the run, so
    // a healthy armed player now faces up to two non-creeper mobs.
    if (hidden.gameTime >= exitDeadline && daylight && hidden.health >= 16 && threats.length <= 2
        && !threats.some(threat => /creeper/.test(threat.type ?? ''))
        && (await action('get_inventory'))?.slots?.some(item => item.id.endsWith('_sword'))) {
      await report?.(`Done waiting. Heading out with a sword to face the ${threats.map(threat => threat.type.replace('minecraft:', '')).join(' and ')}.`);
      return { health: coveredHealth, plan };
    }
    assert.ok(hidden.gameTime < exitDeadline, 'The emergency dugout exit stayed unsafe through daylight');
    // 7SeUS0: light a sealed shelter once it's safe. A torch fits at our feet even in a one-block shaft.
    if (!triedLight && !daylight && safeToLightShelter(hidden)) {
      triedLight = true;
      try {
        // The inventory grid works down here. Keep three planks for the bed.
        const stock = await action('get_inventory');
        if (!count(stock, 'minecraft:torch') && (count(stock, 'minecraft:stick') || carriedWoodInPlanks(stock) >= 5)) {
          await craftTorchBatch(action);
        }
        if (await hold(action, 'minecraft:torch', { allowConsumed: true })) {
          const [x, y, z] = plan.floor;
          const support = [x, y - 1, z];
          await action('interact_block', { pos: support, face: 'up' }, { allowPillar: false, retryOutOfRange: false });
        }
      } catch (error) {
        await report?.(`Skipped a shelter torch: ${error.message}`);
      }
    }
    if (waitThroughNight && !triedStone && !daylight && hidden.timeOfDay < 23_800 && safeToLightShelter(hidden)) {
      triedStone = true;
      try {
        await quarryShelterWalls(action, plan, { report, wait, onStep: next => { plan = next; } });
      } catch (error) {
        await report?.(`Skipped shelter mining: ${error.message}`);
      }
    }
    await tendShelter?.(hidden);
    action.reportStationary?.('shelter', hidden.gameTime);
    await wait(2_500);
  }
}

// FoRB4Y: find the face first so a hit interrupting even a low cut gets the same grounded retry.
async function cutDugoutStair(action, block) {
  const removed = await breakVisible(action, block);
  if (removed?.broken || removed?.reason?.startsWith('interrupted:')) return removed;
  const current = await action('get_blocks', { center: block, size: [1, 1, 1], format: 'json' });
  if (!current?.cells || current.stats?.unloadedChunks) return removed;
  // Snow can fall away after the preceding cut removes its support.
  if (!current.cells.length) return { broken: true };
  if (current.cells[0].b === 'minecraft:snow') return breakSnowLayer(action, block);
  return removed;
}

export async function climbOutOfDugout(action, plan, coveredHealth, wait, { reopened = false, canRetreat = false } = {}) {
  let footing = plan.floor;
  if (!reopened) {
    // Qhb5ze: a sand roof placed on a side face fell at once and the dugout was open all night. A player who
    // sees nothing overhead just climbs out instead of swinging at air.
    const roof = await action('get_blocks', { center: plan.cap, size: [1, 1, 1], format: 'json' });
    const gone = roof?.cells?.length === 0 && !roof.stats?.unloadedChunks;
    if (!gone) assert.ok((await breakVisible(action, plan.cap))?.broken, 'Could not reopen the emergency dugout');
  }
  for (const { landing, clear } of plan.exit) {
    for (const block of clear) {
      // zv5hoF: a creeper 7 blocks off lined up while the stair was being cut; the player kept digging toward it,
      // had to flee mid-hop and the climb failed. A person waits under the lid until a creeper is not this close.
      if (canRetreat && await creeperTooCloseToClimb(action)
          && await retreatToDugoutFloor(action, plan, 8, wait)) return 'retreated';
      let removed = await cutDugoutStair(action, block);
      if (!removed || (!removed.broken && DUGOUT_INTERRUPTION.test(removed.reason))) {
        // FymM0x: a hop can lift the crosshair past the next stair. Re-aim once from verified footing.
        if (await settleOnDryStep(action, footing, wait, true, 8, dugoutFeet, { allowNudge: false })) {
          if (await quietDugoutFooting(action, footing, wait, 8)) removed = await cutDugoutStair(action, block);
        }
      }
      if (removed?.broken) continue;
      // An interrupted cut can still have cleared the stair.
      const cleared = async () => {
        const current = await action('get_blocks', { center: block, size: [1, 1, 1], format: 'json' });
        return current?.cells?.length === 0 && !current.stats?.unloadedChunks;
      };
      if (await cleared()) continue;
      if (canRetreat && await retreatToDugoutFloor(action, plan, 8, wait)) return 'retreated';
      // cQCZgR: a skeleton walked up the stair at 9 HP and the run ended on the assert. A player fights
      // the mob that is on them, then goes back to cutting.
      if (DUGOUT_INTERRUPTION.test(removed?.reason)) {
        const here = await action('observe');
        const attacker = here?.threats?.filter(t => t.distance <= 4).sort((a, b) => a.distance - b.distance)[0];
        if (attacker && await engageCloseThreat(action, here, attacker, { archer: ARCHER.test(attacker.type), pursued: true })) {
          removed = await cutDugoutStair(action, block);
          if (removed?.broken || await cleared()) continue;
        }
      }
      assert.fail('Could not clear the emergency exit stair');
    }
    // ZQMbbm: verify settled footing and use health after the cut to detect fresh damage on the step.
    const beforeStep = await action('observe');
    const stepHealth = beforeStep?.health;
    const climbingHealth = Math.min(coveredHealth, 8);
    // tjn0lK: a shot can land during a successful cut, before the next walk starts.
    if (stepHealth < climbingHealth && canRetreat
        && await retreatToDugoutFloor(action, plan, coveredHealth, wait)) return 'retreated';
    assert.ok(beforeStep?.inWorld && !beforeStep.dead && !beforeStep.inWater && !beforeStep.onFire
      && Number.isFinite(stepHealth) && stepHealth >= climbingHealth,
    'Could not safely start climbing the emergency exit stair');
    // 3O6NDe: preserve the cut stair and jump if the native walk stops at its support.
    const moved = await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 35 }, { nativeWalkOnly: true });
    const [lx, ly, lz] = landing;
    // 1XqqH5: a ledge beyond the last cut stair also makes the walker stop with a "drop" warning one tick in.
    // Verified footing below a dry, cut landing is the same case: hop up instead of giving up.
    if (!moved?.arrived && (moved?.reason?.includes(` at ${lx},${ly - 1},${lz} (feet)`)
        || moved?.reason?.includes('drop of more than 3 blocks'))) {
      const current = await action('observe');
      if (current?.inWorld && current.onGround && !current.dead && !current.inWater && !current.onFire
          && current.health >= stepHealth && String(dugoutFeet(current)) === String(footing)) {
        const fresh = await action('get_blocks', { center: landing, size: [3, 5, 3], format: 'json' });
        if (fresh?.cells && !fresh.stats?.unloadedChunks
            && String(dryWaypoint(fresh.cells, footing, [], undefined, 'surface', new Set(), undefined, [landing])) === String(landing)) {
          const dx = lx + 0.5 - current.position.x;
          const dz = lz + 0.5 - current.position.z;
          await action('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true, jump: true, ticks: 6 });
        }
      }
    }
    // kdIMVE, 3Cd4Zx: a retreat can reach the bank from any stair. Check where it stops
    // before a pursuer closes the gap, and keep climbing if we're still on the stair.
    const last = landing === plan.exit.at(-1).landing;
    let reached;
    if (!moved?.arrived && (last || moved?.reason === 'backed away from a creeper')) {
      // mbF0Fl: a hit can interrupt the final jump in midair. Check the landing
      // against the health returned by the walk, still stopping on any further hit.
      const airborneHealth = last && moved?.player?.onGround === false && moved.player.health;
      const minimum = airborneHealth >= 8 ? Math.min(stepHealth, airborneHealth) : stepHealth;
      reached = await settledDugoutRetreat(action, landing, minimum, last);
      if (reached === 'surface') return true;
    } else {
      reached = await settleOnDryStep(action, landing, setTimeout, true, stepHealth, dugoutFeet,
        { finalStep: last && moved?.arrived });
    }
    if (!reached && canRetreat && await retreatToDugoutFloor(action, plan, stepHealth, wait)) return 'retreated';
    if (!reached) {
      // Ci7xyh: a skeleton and a zombie closed on the top stair at dawn; the climb was hit, the retreat was hit
      // again and the run ended on the assert at 12 HP. A player fights the mob that is on them, then steps up.
      const here = await action('observe');
      const attacker = here?.inWorld && !here.dead
        ? here.threats?.filter(t => t.distance <= 4).sort((a, b) => a.distance - b.distance)[0]
        : undefined;
      if (attacker && await engageCloseThreat(action, here, attacker, { archer: ARCHER.test(attacker.type), pursued: true })) {
        const after = await action('observe');
        if (after?.inWorld && !after.dead && after.health >= climbingHealth) {
          await action('go_to', { pos: landing, stopDistance: 0.3, maxTicks: 35 }, { nativeWalkOnly: true });
          reached = await settleOnDryStep(action, landing, setTimeout, true, climbingHealth, dugoutFeet,
            { finalStep: last });
        }
      }
    }
    assert.ok(reached, 'Could not climb the emergency exit stair');
    footing = landing;
  }
  return true;
}

export async function creeperTooCloseToClimb(action) {
  const player = await action('observe');
  return !!player?.inWorld && !player.dead
    && !!player.threats?.some(t => /creeper$/.test(t.type ?? '') && t.distance <= 8);
}

export async function retreatToDugoutFloor(action, plan, minimum, wait) {
  const player = await action('observe');
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
      || !Number.isFinite(player.health) || player.health <= 0) return false;
  // u1xUQs: if a shooter still has a clear shot, low health is a reason to get back under cover.
  // QJN84z: an arrow that just landed on the stair means the shooter is still in range even if it
  // stepped out of line of sight this tick. Being hit is the reason to go back under cover.
  const underFire = player.threats?.some(t => t.distance <= ARCHER_WARNING_DISTANCE && isRangedThreat(t)
    && (t.lineOfSight || player.health < minimum));
  if (!underFire && (!(player.health >= minimum) || !player.threats?.some(t => t.distance <= 8))) return false;
  if (String(dugoutFeet(player)) === String(plan.floor)) return true;
  await action('go_to', { pos: plan.floor, stopDistance: 0.3, maxTicks: 90 }, { nativeWalkOnly: true });
  return settleOnDryStep(action, plan.floor, wait, true, player.health, dugoutFeet, { allowNudge: false });
}

async function settledDugoutRetreat(action, landing, health, last) {
  let previous;
  // fLZ65S: allow for both the native retreat and the final drift in one observation window.
  for (let attempt = 0; attempt < 16; attempt++) {
    const player = await action('observe');
    if (!player?.inWorld || player.dead || player.inWater || player.onFire || !(player.health >= health)) return false;
    const { x, y, z } = player.position;
    const settled = player.onGround && !(player.agent?.moveTicksLeft > 0) && dugoutFeet(player)[1] >= landing[1]
      && !player.threats?.some(threat => threat.distance <= 6 && !isDistantDaylightSpider(player, threat));
    if (settled && previous && Math.hypot(x - previous.x, y - previous.y, z - previous.z) < 0.025) {
      const actual = dugoutFeet(player);
      if (!last && String(actual) === String(landing)) return 'stair';
      const [bx, by, bz] = actual;
      const survey = await action('get_blocks', { center: [bx, by + 1, bz], size: [3, 5, 3], format: 'json' });
      if (!survey?.cells || survey.stats?.unloadedChunks) return false;
      // Branches above standing height still leave room to walk on the bank.
      const bank = survey.cells.filter(c => c.y < by + 2 || !/_(?:leaves|log)$/.test(c.b));
      // BaeqCs: a retreat can stop with the player's center over air and heels on the bank.
      return quarrySurfaceLandings(bank, by, by + 3)
        .some(([sx, , sz]) => overlapsFootprint(player.position, sx, sz)) && 'surface';
    }
    previous = settled ? player.position : undefined;
    await setTimeout(125);
  }
  return false;
}

async function leaveRegroupCanopy(action, player, dog, visited, rejected, observed) {
  if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.onFire
      || (player.health < 14 && !(player.timeOfDay < 12_000))
      || player.threats?.some(threat => threat.distance <= (player.health < 14 ? 18 : 8))) return false;
  const center = feet(player);
  const [x, y, z] = center;
  const area = observed ?? await action('get_blocks', { center, size: [23, 15, 23], format: 'json' });
  if (!area || area.stats?.unloadedChunks) return false;
  const tree = /_(?:leaves|log)$/;
  if (!area.cells.some(cell => cell.x === x && cell.y === y - 1 && cell.z === z && tree.test(cell.b))) return false;
  const [dogX, dogY, dogZ] = dog.pos;
  const highestLanding = player.position.y - dogY > 3 ? y - 1 : y + 1;
  const initialDistance = Math.hypot(player.position.x - dogX, player.position.y - dogY, player.position.z - dogZ);
  const landings = area.cells.filter(cell => {
    if (!hasDrySupport(cell.b) || tree.test(cell.b) || cell.y + 1 > highestLanding) return false;
    const heightGap = Math.abs(cell.y + 1 - dogY);
    const distance = Math.hypot(cell.x + 0.5 - dogX, heightGap, cell.z + 0.5 - dogZ);
    return (heightGap <= 3 && distance <= 6) || distance <= initialDistance - 2;
  })
    .map(cell => [cell.x, cell.y + 1, cell.z]);
  if (!landings.length) return false;
  // Temporary tree footing is useful only when the same route reaches firm ground.
  return stepOut(action, player, visited, undefined, undefined, rejected, undefined, undefined, 45,
    { volume: area, exactTargets: landings });
}

async function extendDryCausewayTowardSwimmer(action, shore, dog) {
  if (!shore?.onGround || shore.inWater || shore.health < 14 || !dog || dog.sitting || dog.sleeping
      || dog.health < 9 || dog.recentlyHurt || dog.distance <= 6 || dog.distance > 15
      || Math.abs(shore.position.y - dog.pos[1]) > 2) return false;
  if (!await companionWaterAtFeet(action, dog.pos)) return false;
  const inventory = await action('get_inventory');
  const material = [COBBLESTONE, 'minecraft:dirt'].find(id => count(inventory, id) >= 2);
  if (!material) return false;
  const center = feet(shore);
  const [cx, cy, cz] = center;
  const volume = await action('get_blocks', { center, size: [7, 5, 7], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blockMap = new Map(volume.cells.map(({ x, y, z, b }) => [`${x},${y},${z}`, b]));
  const blockAt = (x, y, z) => blockMap.get(`${x},${y},${z}`);
  const clearHeadroom = (x, y, z) => {
    const b = blockAt(x, y, z);
    return b === undefined || /^minecraft:(?:air|cave_air|void_air|short_grass|tall_grass)$/.test(b);
  };
  const currentGap = Math.hypot(cx + 0.5 - dog.pos[0], cz + 0.5 - dog.pos[2]);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  let chosen;
  let bestGain = 0.65;
  for (const [dx, dz] of dirs) {
    const tx = cx + dx;
    const tz = cz + dz;
    const gain = currentGap - Math.hypot(tx + 0.5 - dog.pos[0], tz + 0.5 - dog.pos[2]);
    if (gain <= bestGain || !isWaterColumnBlock(blockAt(tx, cy - 1, tz))
        || !clearHeadroom(tx, cy, tz) || !clearHeadroom(tx, cy + 1, tz)) continue;
    for (const [px, pz] of [[-dz, dx], [dz, -dx]]) {
      const sx = tx + px;
      const sz = tz + pz;
      const sideBelow = blockAt(sx, cy - 1, sz);
      if ((hasDrySupport(sideBelow) || isWaterColumnBlock(sideBelow))
          && clearHeadroom(sx, cy, sz) && clearHeadroom(sx, cy + 1, sz)) {
        chosen = { step: [tx, cy, tz], fill: isWaterColumnBlock(sideBelow) ? [[tx, cy - 1, tz], [sx, cy - 1, sz]] : [[tx, cy - 1, tz]] };
        bestGain = gain;
        break;
      }
    }
  }
  if (!chosen) return false;
  await hold(action, material);
  for (const pos of chosen.fill) {
    await action('look', { at: pos });
    const placed = await placeBridgeFloor(action, pos);
    if (!placed?.placed && placed?.blockAtPos !== material) return false;
  }
  const advanced = await action('go_to', { pos: chosen.step, stopDistance: 0.3, maxTicks: 35 });
  return Boolean(advanced?.arrived);
}

async function widenSwimmerBank(action, player, dog) {
  const here = feet(player);
  const [x, y, z] = dog.pos.map(Math.floor);
  if (y !== here[1] || Math.abs(x - here[0]) + Math.abs(z - here[2]) !== 1) return false;
  const volume = await action('get_blocks', { center: here, size: [3, 5, 3], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  const blockAt = (bx, by, bz) => volume.cells.find(cell => cell.x === bx && cell.y === by && cell.z === bz)?.b;
  const shoulder = blockAt(x, y - 1, z);
  if (!hasDrySupport(blockAt(here[0], y - 1, here[2]))
      || (shoulder && !/^minecraft:(?:air|cave_air|void_air)$/.test(shoulder))
      || !isWaterColumnBlock(blockAt(x, y - 2, z))) return false;
  const inventory = await action('get_inventory');
  const material = ['minecraft:dirt', COBBLESTONE].find(id => count(inventory, id));
  if (!material || !await hold(action, material)) return false;
  const pos = [x, y - 1, z];
  const result = await action('place_block', { pos });
  if (inventory.mainHand?.id && inventory.mainHand.id !== material) {
    await hold(action, inventory.mainHand.id, { allowConsumed: true });
  }
  return result?.placed && await companionWaterAtFeet(action, dog.pos) === false;
}

export async function regroupExpeditionCompanion(action, uuid, lastPosition, trail = [],
    { quarryTrail = [], waitForBank = false, reachRetreatedDog = false, confirmWalkable = false, chooseEscape } = {}) {
  const distanceFrom = (first, second) => Math.hypot(...first.map((value, axis) => value - second[axis]));
  const beside = (distance, rise) => distance <= 2.5 && Math.abs(rise) <= 0.6;
  const findDog = async () => (await action('get_entities', { type: DOG, radius: 128 }))?.entities
    .find(entity => entity.uuid === uuid && entity.health > 0);
  const visited = [];
  const rejected = new Set();
  const rejectedClimbs = new Set();
  const triedShoreCrossings = new Set();
  const triedShieldCover = new Set();
  const triedCatchUp = new Set();
  const surveyedSwimmerBanks = new Set();
  let waypointIndex;
  let blocked = 0;
  let heldShieldTicks = 0;
  let nextShieldAttempt = -Infinity;
  let triedRest = false;
  let triedRecallFood = false;
  let triedMovingFollow = false;
  let lastCompanionFooting;
  let swimmingDuringRegroup = false;
  const shoreWaits = [];
  let triedBankShoulder = false;
  let causewaySteps = 0;
  let dugTowardDog = 0;
  let nightRetreats = 0;
  let waitedForDaylight = false;
  const normalApproachLimit = 36;
  const maximumApproachLimit = 96;
  let approachLimit = normalApproachLimit;
  let rangeAtBudgetCheck;
  // A dog asleep or sitting nearby will never follow, however often we walk back to him (jMguww regrouped
  // four times beside a sleeping Mushroom 4 blocks away, then gave up). Wake him and call him first.
  const resting = await findDog();
  if (resting?.distance <= 8 && (resting.sleeping || resting.sitting)) {
    if (resting.sleeping) await wakeQuarryCompanion(action, uuid).catch(() => undefined);
    await recallNearbySeatedCompanion(action, uuid, { approach: true }).catch(() => false);
  }
  let extendedNearby = false;
  let previousRange;
  let wideSurvey;
  let wideSurveyDogHeight;
  const surveyedSteps = new Set();
  let bankAttempts = 0;
  const canWait = dog => dog?.health >= 9 && !dog.recentlyHurt && !waitedForDaylight;
  const waitForSafeLight = async dog => {
    waitedForDaylight = true;
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'regroup_wait_for_daylight',
      dog: uuid, position: dog.pos, health: dog.health }));
    await waitForDaylightRecovery(action, dog.pos.map(Math.floor), undefined, {
      resumeEarly: async current => {
        const seen = await findDog();
        return !seen || seen.health < 9 || seen.recentlyHurt
          || (seen.distance <= 6 && Math.abs(seen.pos[1] - current.position.y) <= 3
            && (!waitForBank || await companionWaterAtFeet(action, seen.pos) === false));
      },
    });
    blocked = 0;
    visited.length = 0;
    rejected.clear();
    waypointIndex = undefined;
    rangeAtBudgetCheck = undefined;
  };
  for (let approach = 0; approach <= approachLimit;) {
    let player = await action('observe');
    assert.ok(player?.inWorld && !player.dead && player.health > 0, 'The player did not survive regrouping');
    const dog = await findDog();
    if (player.inWater) {
      // Judge the swim by where the player ends up, not by one attempt (qIa5I4: one step into a river, the hop out
      // landed on the bank a moment after the swim reported failure, and the run ended dry). Give up after three tries.
      if (!await swimToDryGround(action, player, false, dog?.pos ?? lastPosition)) {
        await setTimeout(300);
        bankAttempts += 1;
        assert.ok(!(await action('observe'))?.inWater || bankAttempts < 3,
          'Could not reach a dry bank before regrouping with Mushroom');
      }
      continue;
    }
    const close = dog?.distance <= 6 && Math.abs(dog.pos[1] - player.position.y) <= 3;
    const nearbyFooting = waitForBank && close ? await companionWaterAtFeet(action, dog.pos) : undefined;
    if (nearbyFooting === true) swimmingDuringRegroup = true;
    // A dog taking cover can remain there when visibly nearby. Get within his
    // native release range once the owner and the original dog are safe.
    const confirmRetreat = reachRetreatedDog && !dog?.sitting && !dog?.recentlyHurt && safeCompanionWait(player);
    // Mushroom within arm's reach is regrouped, on about the same level, whatever odd block he stands on (a fence post, a slab).
    const besideOwner = (target, pose) => beside(target.distance, target.pos[1] - pose.position.y);
    const closeEnoughToRelease = async (target, pose) => {
      // l8SjeI: walking back releases shelter only inside the owner's two-block range.
      if (confirmRetreat && (target.distance > 1.8 || Math.abs(target.pos[1] - pose.position.y) > 1)) return false;
      return besideOwner(target, pose) || !confirmWalkable || await hasCompanionWalkRoute(action, pose, target);
    };
    if (close && !swimmingDuringRegroup && await closeEnoughToRelease(dog, player)) {
      // Released next to a dog stuck on a ledge above, at the same spot, a third time: he is not coming down.
      // A player digs a way up to him (#594).
      if (dog.pos[1] - player.position.y > 1.5 && countLedgeRelease(dog.pos) >= 3) {
        const dug = await tunnelTowardCompanion(action, findDog).catch(() => null);
        if (dug) return dug;
      }
      return dog;
    }
    // Mushroom is a few blocks away but walled off (a stronghold cell, a pit): open the way to him like a player would.
    if (close && confirmWalkable && !swimmingDuringRegroup && dugTowardDog < 8 && safeCompanionWait(player)) {
      dugTowardDog++;
      if (await recoverWalkRoute(action, standingTile(dog.pos), visited, rejected, 'elevation')) continue;
    }
    if (close && nearbyFooting === false && await closeEnoughToRelease(dog, player) && await waitForForagingCompanion(action, player, dog, 6,
      { arrivalHeight: 3, waitForBank: true, stableArrival: true })) {
      const pose = confirmWalkable ? await action('observe') : player;
      const recovered = await findDog();
      if (recovered && pose?.position && await closeEnoughToRelease(recovered, pose)
          && await companionWaterAtFeet(action, recovered.pos) === false) return recovered;
      continue;
    }
    if (close && swimmingDuringRegroup && nearbyFooting === undefined && shoreWaits.length
        && !triedBankShoulder && safeCompanionWait(player) && dog.health >= 9 && !dog.recentlyHurt) {
      triedBankShoulder = true;
      if (await widenSwimmerBank(action, player, dog)) {
        console.log(JSON.stringify({ at: new Date().toISOString(), action: 'regroup_widen_swimmer_bank',
          dog: uuid, owner: feet(player), position: dog.pos }));
        continue;
      }
    }
    if (waitForBank && player.dimension === 'minecraft:overworld' && safeCompanionWait(player)
        && dog?.health >= 9 && dog.distance <= 10 && !dog.sitting && !dog.sleeping && !dog.recentlyHurt
        && approach < approachLimit && player.position.y - dog.pos[1] > 3
        && player.position.y - dog.pos[1] <= 8) {
      const here = feet(player);
      const dogTile = dog.pos.map(Math.floor);
      const surveyKey = `${here}:${dogTile}`;
      if (!surveyedSwimmerBanks.has(surveyKey) && await companionWaterAtFeet(action, dog.pos) === true) {
        surveyedSwimmerBanks.add(surveyKey);
        swimmingDuringRegroup = true;
        const survey = await action('get_blocks', { center: here, size: [19, 21, 19], format: 'json' });
        const bank = survey?.cells?.filter(({ x, y, z, b }) => hasDrySupport(b)
          && y >= dogTile[1] && y <= dogTile[1] + 1
          && Math.hypot(x + 0.5 - dog.pos[0], z + 0.5 - dog.pos[2]) <= 3)
          .map(({ x, y, z }) => [x, y + 1, z]);
        const next = bank?.length && !survey.stats?.unloadedChunks
          && dryWaypoint(survey.cells, here, [], undefined, 'surface', rejected, undefined, bank,
            { allowTwoBlockDrop: true, longDryRoute: true, survey });
        if (next) {
          approach++;
          if (await reachQuarryLanding(action, next, here[1] - next[1])) {
            blocked = 0;
            console.log(JSON.stringify({ at: new Date().toISOString(), action: 'regroup_descend_to_swimmer_bank',
              dog: uuid, from: here, landing: next }));
          } else {
            rejected.add(dryStepKey(here, next));
          }
          continue;
        }
      }
    }
    // 1HiiuJ: when safe, call a nearby companion with food before walking back to him.
    if (!triedRecallFood && nearbyFooting !== true && player.dimension === 'minecraft:overworld' && safeCompanionWait(player)
        && dog?.health >= 9 && !dog.recentlyHurt && dog.distance <= 14
        && Math.abs(dog.pos[1] - player.position.y) <= 4) {
      triedRecallFood = true;
      // Holding meat or fish can interrupt a chase without spending the meal.
      const inventory = await action('get_inventory');
      const item = companionRecallFood(inventory);
      if (item) {
        if (inventory.mainHand?.id === item || await hold(action, item, { allowConsumed: true })) {
          await waitForForagingCompanion(action, player, dog, 6, { arrivalHeight: 3 });
        }
        // The dog or nearby threats may have moved during the offer.
        continue;
      }
    }
    if (!triedMovingFollow && action.followMovingCompanion && nearbyFooting !== true
        && safeCompanionWait(player) && dog?.health >= 9 && dog.sitting === false
        && dog.sleeping === false && !dog.recentlyHurt && dog.distance >= 3 && dog.distance <= 24) {
      triedMovingFollow = true;
      await action.followMovingCompanion(uuid, player, async () => {
        const target = await findDog();
        return target?.health >= 9 && !target.sitting && !target.sleeping && !target.recentlyHurt ? target.pos : undefined;
      }, { radius: confirmRetreat ? 2 : 3 });
      continue;
    }
    if (shoreWaits.length < 2 && player.dimension === 'minecraft:overworld' && safeCompanionWait(player)
        && dog?.sitting === false && dog.sleeping === false && dog.health >= 9 && !dog.recentlyHurt
        && dog.distance <= 14 && Math.abs(dog.pos[1] - player.position.y) <= 4) {
      const stance = feet(player);
      const previousBank = shoreWaits[0];
      // A swimmer that could not climb the first bank gets another chance from
      // a closer tile around water level. Do not repeat the wait on the same bank.
      const improvedBank = previousBank && stance[1] <= previousBank[1]
        && Math.abs(stance[1] - dog.pos[1]) <= 1
        && distanceFrom(previousBank, dog.pos) - distanceFrom(stance, dog.pos) >= (stance[1] < previousBank[1] ? 1 : 2);
      const footing = `${dog.pos.map(Math.floor)}:${shoreWaits.length}`;
      if ((!previousBank || improvedBank) && footing !== lastCompanionFooting) {
        const swimming = nearbyFooting ?? await companionWaterAtFeet(action, dog.pos);
        if (swimming !== undefined) lastCompanionFooting = footing;
        if (swimming) {
          swimmingDuringRegroup ||= waitForBank;
          shoreWaits.push(stance);
          console.log(JSON.stringify({ at: new Date().toISOString(), action: 'regroup_wait_for_bank',
            dog: uuid, position: dog.pos, health: dog.health, owner: stance }));
          // Moving along the bank can keep redirecting the swimmer.
          await waitForForagingCompanion(action, player, dog, 6, {
            arrivalHeight: 3, waitForBank: true, stableArrival: waitForBank,
          });
          continue;
        }
      }
    }
    rangeAtBudgetCheck ??= dog?.distance;
    if (approach === approachLimit) {
      if (!player.onGround || player.health < 14 || !dog || dog.health < 9) break;
      // An injured dog can flee much farther than a single route segment.
      // Keep walking only while observations confirm substantial safe progress.
      if (approachLimit < maximumApproachLimit && rangeAtBudgetCheck >= 24 && dog.distance > 9
          && rangeAtBudgetCheck - dog.distance >= 6 && !dog.recentlyHurt
          && !player.threats?.some(threat => threat.distance <= 12)) {
        rangeAtBudgetCheck = dog.distance;
        approachLimit = Math.min(maximumApproachLimit, approachLimit + 24);
      } else if (!extendedNearby && dog.distance <= 9 && previousRange - dog.distance >= 0.5) {
        extendedNearby = true;
        approachLimit += 8;
      } else {
        break;
      }
    }
    previousRange = dog?.distance;
    if (!triedRest && player.health < 8 && player.onGround
        && !player.threats?.some(threat => threat.distance <= 18)) {
      triedRest = true;
      if (await recoverUnderCover(action, player)) continue;
      player = await action('observe');
      assert.ok(player?.inWorld && !player.dead && player.health > 0, 'The player did not survive the attempt to take shelter');
    }
    const archer = player.threats?.find(threat => threat.distance <= 18 && ARCHER.test(threat.type));
    const closePursuer = player.threats?.some(threat => threat.distance < 7 && !ARCHER.test(threat.type));
    const woundedAtNight = player.health < 12 && player.onGround && isBedtime(player);
    if (archer && !closePursuer && (player.health <= 5
        || (woundedAtNight && !count(await action('get_inventory'), SHIELD)))) {
      if (await shelterUnderRangedFire(action, player)) continue;
      player = await action('observe');
      assert.ok(player?.inWorld && !player.dead && player.health > 0, 'The player did not survive the attempt to take shelter');
    }
    if (player.health >= 7 && player.health < 14 && player.onGround && archer?.distance <= 10
        && !player.threats?.some(threat => threat.distance < 5 && !ARCHER.test(threat.type))) {
      const here = String(feet(player));
      if (!triedShieldCover.has(here)) {
        triedShieldCover.add(here);
        if (await strafeToCoverWithShield(action, player, archer)) continue;
        player = await action('observe');
      }
    }
    if (player.health < 12 && archer && (player.gameTime ?? 0) >= nextShieldAttempt
        && player.threats?.some(threat => threat.id === archer.id && threat.distance <= 18)
        && !player.threats.some(threat => threat.distance < 6)) {
      // WVkhEf: while facing an archer, check back before a flanking mob can reach us.
      const shieldPulse = player.threats.some(threat => threat.lineOfSight && threat.distance <= 18
        && !ARCHER.test(threat.type)) ? 12 : 96;
      assert.ok(heldShieldTicks + shieldPulse <= 6_000, 'The archer kept the regroup route under fire');
      if (await selectShieldUseSlot(action)) {
        assert.ok(await action('look', { entityId: archer.id }), 'Could not face the archer before raising the shield');
        const blockedShot = await action('use_item', { ticks: shieldPulse });
        if (blockedShot === null) {
          // The companion guard ran before the input reached the client. Observe again and
          // let the next turn use cover or retreat before trying another shield pulse.
          nextShieldAttempt = (player.gameTime ?? 0) + 40;
          continue;
        }
        assert.ok(blockedShot?.completed && blockedShot.health >= player.health, 'The shield did not keep the player safe during regrouping');
        heldShieldTicks += shieldPulse;
        continue;
      }
    }
    approach++;
    lastPosition = dog?.pos ?? lastPosition;
    if (!lastPosition) {
      throw await companionPrerequisiteError(uuid, 'The original Mushroom is out of sight and has no recorded position',
        ['M1-exists', 'M3-follow', 'M4-dimension', 'M5-stuck']);
    }
    const here = feet(player);
    if (waypointIndex === undefined) {
      const closest = trail.map((point, index) => ({ index, distance: distanceFrom(here, point) }))
        .filter(waypoint => waypoint.distance <= 12 && Math.abs(here[1] - trail[waypoint.index][1]) <= 3)
        .sort((first, second) => (first.distance + first.index * 0.3) - (second.distance + second.index * 0.3))[0];
      waypointIndex = closest && distanceFrom(lastPosition, trail[0]) <= 8 ? closest.index : -1;
    }
    while (waypointIndex >= 0 && distanceFrom(here, trail[waypointIndex]) <= 1.5) waypointIndex--;
    const pacedApproach = waypointIndex >= 0
      && player.threats?.some(entity => entity.type === 'minecraft:creeper' && entity.distance <= 16);
    const retreatRange = player.health < 8 ? 18 : 7;
    if (await retreatFromNearbyMob(action, player, visited, rejected, retreatRange,
      Math.max(retreatRange, pacedApproach ? 8 : 16))) {
      if (isBedtime(player) && canWait(dog) && ++nightRetreats >= 3) {
        await waitForSafeLight(dog);
        approach = 0;
      }
      continue;
    }
    nightRetreats = 0;
    assert.ok(player.health >= 8 || !player.threats?.some(threat => threat.distance <= retreatRange),
      'The player became unsafe during regrouping');
    if (causewaySteps > 0 && causewaySteps < 6 && !isBedtime(player)
        && !player.threats?.some(threat => threat.distance <= 16)
        && await extendDryCausewayTowardSwimmer(action, player, dog)) {
      causewaySteps++;
      blocked = 0;
      continue;
    }
    if (blocked >= 2 && dog && dog.pos[1] - player.position.y >= 3
        && !dog.recentlyHurt && !triedCatchUp.has(String(here))) {
      // Give the dog time to start down before retrying an uphill route from this tile.
      triedCatchUp.add(String(here));
      if (await waitForForagingCompanion(action, player, dog, 6, { startingHeight: 6, arrivalHeight: 3 })) {
        blocked = 0;
        continue;
      }
    }
    if (quarryTrail.length && player.onGround && player.health >= 14) {
      let stair = quarryTrail.findIndex(point => String(point) === String(here));
      // At the lip the player's center can cross into the next column while
      // their feet are still supported by the higher stair behind them.
      if (stair < 0) {
        stair = quarryTrail.findIndex(([x, y, z]) => x === here[0] && z === here[2] && y === here[1] - 1);
      }
      const dogStair = quarryTrail.findIndex(point => String(point) === String(lastPosition.map(Math.floor)));
      const entrance = quarryTrail[0];
      const climbing = stair > 0 && dog && dog.pos[1] >= here[1] + 2
        && (dogStair >= 0 ? dogStair < stair : Math.hypot(dog.pos[0] - entrance[0], dog.pos[2] - entrance[2]) <= 12);
      const next = quarryTrail[stair + (climbing ? -1 : 1)];
      const heightChange = next && (next[1] - here[1]) * (climbing ? 1 : -1);
      if (stair >= 0 && (climbing || dogStair > stair) && next
          && heightChange >= 0 && heightChange <= 1
          && Math.abs(here[0] - next[0]) + Math.abs(here[2] - next[2]) === 1
          && !rejected.has(dryStepKey(here, next))) {
        const view = await action('get_blocks', { center: climbing ? here : next,
          size: climbing ? [5, 7, 5] : [3, 5, 3], format: 'json' });
        let reached;
        if (view && !view.stats?.unloadedChunks) {
          if (climbing) {
            reached = dryWaypoint(view.cells, here, [], undefined, 'uphill', new Set(), undefined, [next])
              && await climbQuarry(action, next, chooseEscape, entrance[1]);
          } else if (quarryLandingIsClear(view.cells, next)) {
            // A distant alert can interrupt the very move that would bring the player back to Mushroom.
            const safeRescueStep = action.reachCompanionStair && player.health >= 16
              && !player.onFire && !player.inWater && player.threats?.every(threat => threat.distance > 10);
            reached = safeRescueStep ? await action.reachCompanionStair(next, heightChange)
              : await reachQuarryLanding(action, next, heightChange);
          }
        }
        if (reached) {
          blocked = 0;
          continue;
        }
        // The move may have stopped partway. Reobserve before another route is attempted.
        rejected.add(dryStepKey(here, next));
        continue;
      }
    }
    const target = trail[waypointIndex] ?? lastPosition;
    const lateral = Math.hypot(here[0] - target[0], here[2] - target[2]);
    const rise = target[1] - here[1];
    if (waypointIndex < 0 && dog?.health >= 9 && !dog.recentlyHurt && player.onGround && player.health >= 14
        && !player.threats?.some(threat => threat.distance <= 12)) {
      const dogTile = dog.pos.map(Math.floor);
      const ravineAscent = lateral >= 16 && lateral <= 40 && rise >= 6 && rise <= 22;
      const ledgeDrop = here[1] - dogTile[1];
      const localRouteFailed = blocked >= 2 || scoutingDetour(visited);
      const lowerLedgeDetour = player.dimension === 'minecraft:overworld' && lateral <= 24
        && ledgeDrop >= 2 && ledgeDrop <= 18 && (localRouteFailed || confirmWalkable);
      const levelDetour = player.dimension === 'minecraft:overworld' && lateral >= 7 && lateral <= 36
        && Math.abs(rise) < 2 && localRouteFailed;
      // A ledge the dog reaches next can have a route even if the previous shelf was isolated.
      const dogChangedLedge = confirmWalkable && lowerLedgeDetour && dogTile[1] !== wideSurveyDogHeight;
      if ((wideSurvey === undefined || dogChangedLedge) && surveyedSteps.size < 96
          && (ravineAscent || lowerLedgeDetour || levelDetour)) {
        wideSurveyDogHeight = dogTile[1];
        const center = here.map((coordinate, axis) => Math.floor((coordinate + dogTile[axis]) / 2));
        const size = here.map((coordinate, axis) => Math.min(axis === 1 ? 35 : 63,
          Math.abs(coordinate - dogTile[axis]) + (axis === 1 ? 21 : 37)));
        const observed = await action('get_blocks', { center, size, format: 'json' });
        if (observed?.cells?.length && !observed.stats?.unloadedChunks) {
          const isolatedLowerTile = lowerLedgeDetour && !dryWaypoint(observed.cells, here, [], dog.pos,
            'surface', new Set(), undefined, [dogTile], { longDryRoute: true, survey: observed });
          wideSurvey = { volume: observed, nearDog: levelDetour || isolatedLowerTile,
            meetBeside: isolatedLowerTile && confirmWalkable, maxDrop: lowerLedgeDetour ? 3 : 1 };
        } else {
          wideSurvey = false;
        }
      }
      const surveyStep = `${here}:${wideSurveyDogHeight}`;
      if (wideSurvey && surveyedSteps.size < 96 && !surveyedSteps.has(surveyStep)) {
        surveyedSteps.add(surveyStep);
        // Aim beside the dog when his own block fits him but a player cannot stand there.
        const landings = wideSurvey.nearDog ? wideSurvey.volume.cells.filter(({ x, y, z, b }) => {
          if (!hasDrySupport(b)) return false;
          const landing = [x + 0.5, y + 1, z + 0.5];
          const distance = distanceFrom(landing, dog.pos);
          const rise = y + 1 - dog.pos[1];
          return wideSurvey.meetBeside ? beside(distance, rise) : Math.abs(rise) <= 3 && distance <= 5.5;
        }).map(({ x, y, z }) => [x, y + 1, z]) : [dogTile];
        // 0KqAM2: take the supported three-block step down to Mushroom when the route is clear.
        if (await stepOut(action, player, visited, dog.pos, wideSurvey.meetBeside ? undefined : 'surface',
          rejected, undefined, undefined, 52, { volume: wideSurvey.volume, exactTargets: landings,
            longDryRoute: true, maxDrop: wideSurvey.maxDrop })) {
          blocked = 0;
          approach--;
          continue;
        }
        // The native move can stop partway. Observe again before the fallback.
        wideSurvey = false;
        continue;
      }
    }
    const nearby = lateral <= 8;
    // A quarry exit can still be well below the dog. Look for a nearby
    // ascent before following the cave back downhill to close the gap.
    const belowDog = waypointIndex < 0 && dog && lateral <= 16 && rise >= 4;
    const uphill = rise >= 2 && (nearby || belowDog);
    const ground = uphill ? 'uphill' : waypointIndex >= 0 || nearby ? 'elevation' : 'surface';
    visited.push(here);
    const foothold = { anchor: target, rejectedClimbs, allowCeiling: true, protectedDog: dog?.pos };
    // Arriving at flat waypoints can consume the entire budget below a ledge.
    // Cut a supported step when this short loop has gained no height.
    if (belowDog && !pacedApproach && !player.onFire && scoutingDetour(visited)
        && visited.slice(-8).every(point => point[1] === here[1])
        && await cutScoutingFoothold(action, player, foothold)) {
      blocked = 0;
      continue;
    }
    const volume = await action('get_blocks', { center: here, size: [23, 15, 23], format: 'json' });
    let walked = volume && await stepOut(action, player, visited, target, ground, rejected, undefined, undefined,
      pacedApproach ? 12 : 90, { volume });
    if (!walked && !pacedApproach && dog) {
      const stopped = await action('observe');
      const sameTile = stopped?.position && String(feet(stopped)) === String(here);
      walked = await leaveRegroupCanopy(action, stopped, dog, visited, rejected, sameTile ? volume : undefined);
    }
    // The foothold below the companion must stay intact while cutting a way up.
    const stopped = !walked && uphill && !pacedApproach ? await action('observe') : undefined;
    const cut = stopped?.inWorld && !stopped.dead && lastPosition[1] - Math.floor(stopped.position.y) >= 4
      && await cutScoutingFoothold(action, stopped, foothold);
    blocked = walked || cut ? 0 : blocked + 1;
    // Successful steps can still loop on the same bank without getting any closer.
    if ((blocked >= 2 || (walked && scoutingDetour(visited))) && dog
        && (player.timeOfDay < 12_000 || (isBedtime(player) && canWait(dog)))) {
      const shore = stopped ?? await action('observe');
      const center = shore?.position && feet(shore);
      const tile = String(center);
      if (shore?.onGround && !shore.inWater && shore.health >= 14
          && !shore.threats?.some(threat => threat.distance <= 16) && !triedShoreCrossings.has(tile)) {
        if (isBedtime(shore)) {
          const volume = await action('get_blocks', { center, size: [35, 13, 35], format: 'json' });
          if (volume && !volume.stats?.unloadedChunks && waterExitWaypoint(volume.cells, center, center[1] + 6,
            { fromShore: true, toward: dog.pos })?.waypoint) {
            await waitForSafeLight(dog);
            approach = 0;
            continue;
          }
          triedShoreCrossings.add(tile);
          continue;
        }
        triedShoreCrossings.add(tile);
        if (await swimToDryGround(action, shore, true, dog.pos)) {
          blocked = 0;
          visited.length = 0;
          rejected.clear();
          waypointIndex = undefined;
          continue;
        }
        if (causewaySteps < 6 && await extendDryCausewayTowardSwimmer(action, shore, dog)) {
          causewaySteps++;
          blocked = 0;
          visited.length = 0;
          rejected.clear();
          waypointIndex = undefined;
          continue;
        }
        // A swim that stops short can still leave the player off the ledge.
        continue;
      }
    }
    if (blocked >= 4) {
      if (waypointIndex < 0) break;
      waypointIndex = -1;
      blocked = 0;
    }
  }
  // Out of routes underground: a player with a pickaxe digs straight to their dog.
  const dug = await tunnelTowardCompanion(action, findDog).catch(() => null);
  if (dug) return dug;
  throw new ExpeditionStall('Could not reach the last known position of the original Mushroom');
}

const TUNNEL_HAZARD = /lava|fire|powder_snow/;
const TUNNEL_WATER_HAZARD = /lava|fire|powder_snow|water/;
const BUILDING_BLOCKS = ['minecraft:cobblestone', 'minecraft:cobbled_deepslate', 'minecraft:dirt', 'minecraft:stone',
  'minecraft:andesite', 'minecraft:diorite', 'minecraft:granite', 'minecraft:netherrack'];

const DUG_BLOCK = /^minecraft:(?!redstone$)(?!.*(?:_slab|_stairs|_wall|_button|_pressure_plate|_pickaxe|_sword|_axe|_shovel|_hoe|_ore)$)[a-z_]*(?:stone|bricks|deepslate|tuff|planks|dirt|terracotta|calcite|blackstone|basalt)$/;
// Whatever was just dug works as footing too (EmDo1D carried stone bricks from cutting into the stronghold, but only
// the listed rubble counted, so it stood 3 minutes at a one-block gap 7 blocks from the portal stance; J73Fbv hit the
// same narrow list in the walk's gap repair).
function buildingMaterial(inventory, beneath) {
  return BUILDING_BLOCKS.find(id => inventory?.slots?.some(stack => stack.id === id))
    ?? inventory?.slots?.find(stack => DUG_BLOCK.test(stack.id ?? ''))?.id
    // Kopwe8: the last three blocks were gravel. It makes a step on solid ground but falls through a gap.
    ?? (hasDrySupport(beneath) ? inventory?.slots?.find(stack => /:(?:gravel|sand|red_sand)$/.test(stack.id))?.id : undefined);
}

// Bn04e1: the stone kit spent every cobblestone, then the bot paced a dug pit for four minutes below its bed because
// every pillar step found no block to stand on. A player with nothing to build with mines one from the wall beside
// them. Dig a diggable neighbour at feet height, unless liquid or a falling block sits behind it.
export async function digBuildingBlock(action, here) {
  const view = await action('get_blocks', { center: here, size: [5, 5, 5], format: 'json' });
  if (!view?.cells || view.stats?.unloadedChunks) return false;
  const at = (x, y, z) => view.cells.find(cell => cell.x === x && cell.y === y && cell.z === z)?.b ?? '';
  const [x, y, z] = here;
  // Feet level only: the cells overhead are the stair the tunnel is about to cut.
  for (const dy of [0]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const pos = [x + dx, y + dy, z + dz];
      if (!DUG_BLOCK.test(at(...pos)) || /:(?:infested_.*|gravel|sand|red_sand)$/.test(at(...pos))) continue;
      const around = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
      if (around.some(([ax, ay, az]) => TUNNEL_WATER_HAZARD.test(at(pos[0] + ax, pos[1] + ay, pos[2] + az))
          || (ay === 1 && /:(?:gravel|sand|red_sand)$/.test(at(pos[0], pos[1] + 1, pos[2]))))) continue;
      const result = await action('break_block', { pos, maxTicks: 80 }).catch(() => null);
      if (result?.broken) return true;
    }
  }
  return false;
}

async function holdBuildingBlock(action, beneath, needed = 1) {
  const stock = await action('get_inventory');
  const enough = needed > 1 ? stock.slots.filter(stack => stack.count >= needed) : stock.slots;
  let block = buildingMaterial({ slots: enough }, beneath);
  // VWYzcp: finish the wall from a log before starting with too little dirt and exposing a corner.
  if (!block && needed > 1) {
    const item = stock.slots.filter(stack => stack.count * 4 >= needed)
      .map(stack => planksFromWood(stack.id)).find(Boolean);
    if (item && (await action('craft', { item, count: Math.ceil(needed / 4) * 4 }))?.success) block = item;
  }
  block ??= buildingMaterial(stock, beneath);
  return Boolean(block) && hold(action, block, { allowConsumed: true }).catch(() => false);
}
const ledgeReleases = new Map();
function countLedgeRelease(pos) {
  const key = String(pos.map(Math.floor));
  ledgeReleases.set(key, (ledgeReleases.get(key) ?? 0) + 1);
  return ledgeReleases.get(key);
}

// A tunnel along the lip of an open drop into lava gets a block in the gap first, as a player walls off a lava pool
// before working beside it (OlLJvj: cutting along the open portal room's edge, Mushroom jostled the player off the lip
// and into the lava pool three blocks down).
export function lavaDropsBeside(volume, ...tiles) {
  const cells = new Map((volume?.cells ?? []).map(cell => [String([cell.x, cell.y, cell.z]), cell.b ?? '']));
  const [ox, oy, oz] = volume?.origin ?? [];
  const [sx, sy, sz] = volume?.size ?? [];
  const inside = ([x, y, z]) => x >= ox && x < ox + sx && y >= oy && y < oy + sy && z >= oz && z < oz + sz;
  const open = pos => inside(pos) && /(^|:)(cave_|void_)?air$/.test(cells.get(String(pos)) ?? 'minecraft:air');
  const lavaBelow = ([x, y, z]) => {
    for (let depth = 1; depth <= 4 && inside([x, y - depth, z]); depth++) {
      const below = cells.get(String([x, y - depth, z])) ?? 'minecraft:air';
      if (/lava/.test(below)) return true;
      if (!open([x, y - depth, z])) return false;
    }
    return false;
  };
  const taken = new Set(tiles.map(String));
  const gaps = new Map();
  for (const [x, y, z] of tiles) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const side = [x + dx, y, z + dz];
      if (!taken.has(String(side)) && open(side) && lavaBelow(side)) gaps.set(String(side), side);
    }
  }
  return [...gaps.values()];
}

async function wallOffLavaDrops(action, volume, placed, ...tiles) {
  const gaps = lavaDropsBeside(volume, ...tiles);
  if (!gaps.length || !await holdBuildingBlock(action)) return;
  for (const pos of gaps) {
    const res = await action('place_block', { pos }).catch(() => null);
    if (res && !res.error && res.placed !== false) placed?.add(String(pos));
  }
}

async function cutTunnel(action, blocks, placed, requireBreak = false) {
  const inventory = await action('get_inventory');
  const pick = inventory?.slots?.find(stack => stack.slot < 9 && /_pickaxe$/.test(stack.id ?? ''));
  if (pick) await action('select_slot', { slot: pick.slot });
  for (const pos of blocks) {
    if (placed.has(String(pos))) continue;
    const result = await action('break_block', { pos, maxTicks: pick ? 80 : 30 }).catch(() => null);
    if (requireBreak && !result?.broken) return false;
  }
  return true;
}

export async function tunnelTowardCompanion(action, findDog, steps = 96) {
  let failures = 0;
  let reached = null;
  const trodden = new Map();
  const placed = new Set();
  for (let step = 0; step < steps && failures < 3; step++) {
    const dog = await findDog();
    const player = await action('observe');
    // Water is no reason to stop digging (2lyyqF breached an aquifer 8 blocks from the portal stance, stood in the
    // flooded tunnel and refused to dig for 2.5 minutes). Lava and fire still stop the tunnel.
    if (!dog?.pos || !player?.inWorld || player.dead) return null;
    if (dog.distance <= 3 && Math.abs(dog.pos[1] - player.position.y) <= 1) return dog;
    // Count from the tile just dug into, not the floored position, which can sit a hair short of it.
    const here = reached ?? [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const [dx, dy, dz] = dog.pos.map((value, axis) => Math.floor(value) - here[axis]);
    // A blocked step is stepped around on the other axis, as a player would, not retried.
    const major = Math.abs(dx) >= Math.abs(dz);
    const useX = failures && (major ? dz : dx) ? !major : major;
    // Right over or under the goal (WC8zbZ ping-ponged across a portal stance one tile off): dig straight up or down.
    const lean = Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && Math.abs(dy) >= 1 ? [0, 0]
      : useX ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
    let climb = Math.abs(dy) >= 1 ? Math.sign(dy) : 0;
    const next = [here[0] + lean[0], here[1] + climb, here[2] + lean[1]];
    // Check the whole cut, including the ceiling above a possible level crossing.
    const volume = await action('get_blocks', { center: [next[0], next[1] - 1, next[2]],
      size: [3, climb < 0 ? 11 : 7, 3], format: 'json' });
    if (!volume?.cells || volume.stats?.unloadedChunks) return null;
    const footing = () => volume.cells.find(cell => cell.x === next[0] && cell.y === next[1] - 1 && cell.z === next[2])?.b;
    const missingStep = climb < 0 && !hasStrongholdSupport(footing());
    // VIi7Ar: a stair needs a face to build against. Bridge level until there is one.
    const floatingStep = climb > 0 && gap(footing()) && !volume.cells.some(({ x, y, z, b }) =>
      Math.abs(x - next[0]) + Math.abs(y - (next[1] - 1)) + Math.abs(z - next[2]) === 1 && !gap(b));
    // TQrMzh: stay level across a gap. Digging downhill here would remove the bridge itself.
    if ((missingStep || floatingStep) && lean.some(Boolean)) {
      climb = 0;
      next[1] = here[1];
    }
    // Back on a tile already stood on three times is going in circles, not getting closer.
    const key = String(next);
    trodden.set(key, (trodden.get(key) ?? 0) + 1);
    if (trodden.get(key) > 3) return null;
    // Lava matters where the player steps (the column under the next tile) or where it can pour into the cut (beside
    // or above the two cleared blocks). One lava cell in a corner of the box is not in the way (38H1bw stood 3 minutes
    // eight blocks from the portal stance refusing every dig because of a single lava block off to the side).
    const replaceBarrier = climb >= 0 && lean.some(Boolean) && DOORWAY_OBSTRUCTION.test(footing());
    const touches = cell => (cell.x === next[0] && cell.z === next[2] && cell.y <= next[1] + 2)
      || (replaceBarrier && cell.y === next[1] - 1 && Math.abs(cell.x - next[0]) + Math.abs(cell.z - next[2]) === 1)
      || [next[1], next[1] + 1].some(y => Math.abs(cell.x - next[0]) + Math.abs(cell.y - y) + Math.abs(cell.z - next[2]) === 1);
    // While still dry, water touching the cut is a hazard too: a player doesn't breach an aquifer from a dry tunnel
    // (CHQUM6 cut into a flooded pocket under deepslate and drowned; 2lyyqF, already standing in water, still digs on).
    const hazard = player.inWater ? TUNNEL_HAZARD : TUNNEL_WATER_HAZARD;
    if (volume.cells.some(cell => hazard.test(cell.b ?? '') && touches(cell))) return null;
    // 8fBTq1: When the downhill step has no footing, check for a short drop through the canopy beneath us.
    if (missingStep && safeCompanionWait(player)
        && await descendExpeditionCanopy(action, player, { maxDrop: Math.floor(player.position.y) - Math.ceil(dog.pos[1]) })) {
      failures = 0;
      reached = null;
      continue;
    }
    // VOjK6p: breaking the block underfoot starts the fall before the walker can refuse a drop.
    // SsRrVX: Mushroom stood 7 blocks straight below a one-block grass roof over a hollow and the run stopped. A healthy
    // player directly over a dog within a short drop breaks the roof and drops in (about 4 hearts' worth at most).
    const dropToDog = Math.floor(player.position.y) - Math.floor(dog.pos[1]);
    const shortDrop = !lean.some(Boolean) && dropToDog <= 7 && player.onGround && !player.onFire && player.health >= 14;
    if (climb < 0 && missingStep && !shortDrop) return null;
    await wallOffLavaDrops(action, volume, placed, here, next);
    let clear = [[...next], [next[0], next[1] + 1, next[2]]];
    const pillar = climb > 0 && !lean.some(Boolean);
    if (climb > 0 && !pillar) clear.push([here[0], here[1] + 2, here[2]]);
    if (climb < 0) clear.push([next[0], next[1] + 2, next[2]]);
    const bridge = climb >= 0 && !hasStrongholdSupport(footing());
    const beneath = bridge && volume.cells.find(cell =>
      cell.x === next[0] && cell.z === next[2] && cell.y === next[1] - 2)?.b;
    if (bridge) {
      const floorAt = [next[0], next[1] - 1, next[2]];
      // Bn04e1: no block to stand on? Mine one from the wall before giving the climb up.
      if (!buildingMaterial(await action('get_inventory'), beneath) && player.onGround) {
        const pick = (await action('get_inventory'))?.slots?.find(stack => stack.slot < 9 && /_pickaxe$/.test(stack.id ?? ''));
        if (pick) await action('select_slot', { slot: pick.slot });
        await digBuildingBlock(action, here);
        // iLGJy4: the bed was five blocks up in a treetop and the player stood 11 minutes at night in an open shaft,
        // holding ten birch logs but no dirt or stone to pillar with. A player with logs makes planks and builds with them.
        const stock = await action('get_inventory');
        if (!buildingMaterial(stock, beneath)) {
          const planks = stock?.slots?.map(stack => planksFromWood(stack.id)).find(Boolean);
          if (planks) await action('craft', { item: planks, count: 4 });
        }
      }
      // xnVD5m: a pillar jump needs room above the player before the block can go underfoot.
      if (pillar) {
        if (await dogOnFooting(action, here[0] + 0.5, here[1], here[2] + 0.5)) return null;
        const above = volume.cells.filter(cell => cell.x === here[0] && cell.z === here[2]);
        const ceiling = above.find(cell => cell.y === here[1] + 2)?.b;
        if (hasStrongholdSupport(ceiling)) {
          if (above.some(cell => cell.y === here[1] + 3 && /:(?:red_sand|sand|gravel)$/.test(cell.b))
              || !await cutTunnel(action, [clear[1]], placed, true)) return null;
        }
      }
      // Wfbcbn, Gn5SBC, 0sKyXW: clear the approach and the space for the floor from solid footing.
      if (!pillar) {
        const obstructions = [];
        for (const pos of climb > 0 ? clear.slice(0, 1) : clear) {
          const [x, y, z] = pos;
          const block = volume.cells.find(cell => cell.x === x && cell.y === y && cell.z === z)?.b;
          const solid = hasStrongholdSupport(block);
          // sGx2Rp: a spider eight blocks off behind solid rock stopped every cut for four minutes in a pit beside the
          // bed. Only a mob that is close or can see us is a reason not to dig; a walled-off one is not.
          if (solid && climb === 0 && !safeCompanionWait(player, { inPlace: true })) return null;
          if (solid || DOORWAY_OBSTRUCTION.test(block)) obstructions.push(pos);
        }
        if (replaceBarrier) obstructions.push(floorAt);
        if (obstructions.length) {
          if (!player.onGround || player.onFire || player.health < 14
              || !buildingMaterial(await action('get_inventory'), beneath)
              || !await cutTunnel(action, obstructions, placed, true)) return null;
          clear = climb > 0 ? clear.filter(pos => !obstructions.includes(pos)) : [];
        }
      }
      if (!await holdBuildingBlock(action, beneath)) return null;
      // A floor the game refused is still air (3U86oP: "no solid neighbor" six times, walked on anyway, dropped two
      // blocks into the portal room and burned to death in its lava).
      const laid = await placeBridgeFloor(action, floorAt).catch(() => null);
      if (!laid || laid.error || laid.ok === false || laid.placed === false) return null;
      placed.add(String(floorAt));
    } else if (!climb && !failures && player.onGround && lean.some(Boolean)) {
      // ysgm6J: step onto a lone block before cutting through it when both sides have jump clearance.
      const at = ([x, y, z], height) => volume.cells.find(c => c.x === x && c.y === y + height && c.z === z)?.b;
      const step = at(next, 0);
      if ((hasDrySupport(step) || /:(?:crafting_table|furnace)$/.test(step))
          && !at(here, 2) && !at(next, 1) && !at(next, 2)) {
        next[1]++;
        clear = [];
      }
    }
    if (!pillar && clear.length) await cutTunnel(action, clear, placed);
    let moved = await action('go_to', { pos: next, stopDistance: 0.3, maxTicks: 40 });
    const stoppedAtDrop = !moved?.arrived && moved?.reason?.includes('drop of more than 3 blocks');
    // The cut opened onto a room or shaft too deep to drop into (zY1Nuv refused 39 such drops in 14 minutes with a
    // stack of cobblestone): a player bridges a block under the step and walks on. Mushroom can follow a bridge.
    if (stoppedAtDrop && await stoppedOnLanding(action, moved, next)) {
      // ca4PgC: a drop ahead doesn't undo a confirmed stop on the requested stair.
      moved = { ...moved, arrived: true };
    } else if (stoppedAtDrop && await holdBuildingBlock(action)) {
      const bridgePos = [next[0], next[1] - 1, next[2]];
      const bridged = await placeBridgeFloor(action, bridgePos).catch(() => null);
      if (!bridged || bridged.error || bridged.ok === false || bridged.placed === false) return null;
      placed.add(String(bridgePos));
      moved = await action('go_to', { pos: next, stopDistance: 0.3, maxTicks: 40 });
    }
    failures = moved?.arrived ? 0 : failures + 1;
    reached = moved?.arrived ? next : null;
  }
  const dog = await findDog();
  return dog?.distance <= 3 && Math.abs(dog.pos[1] - (await action('observe'))?.position?.y) <= 1 ? dog : null;
}

function canReturnForLoadoutInDaylight(player) {
  return player?.inWorld && !player.dead && player.dimension === 'minecraft:overworld'
    && player.onGround && !player.inWater && !player.onFire && player.health >= 16 && player.food >= 16
    && Number.isFinite(player.timeOfDay) && player.timeOfDay <= 9_000
    && !player.threats?.some(threat => threat.distance <= 14);
}

export async function provisionDroppedLoadout(action, destination, forage = forageExpeditionMeal) {
  if (await forage(action, { toward: destination, minimum: 2 })) return 'packed';
  if (canReturnForLoadoutInDaylight(await action('observe'))) return 'daylight-return';
  if (await forage(action, { minimum: 2 })) return 'packed';
  if (canReturnForLoadoutInDaylight(await action('observe'))) return 'daylight-return';
  return 'needs-recovery';
}

export async function daylightLoadoutIsVisible(action, player, destination) {
  if (!canReturnForLoadoutInDaylight(player)) return false;
  const view = await action('get_entities', { type: 'minecraft:item', radius: 96, max: 96 });
  const nearDeath = view?.entities.filter(drop => drop.item && drop.pos
    && Math.hypot(...drop.pos.map((coordinate, axis) => coordinate - destination[axis])) <= 8) ?? [];
  return [SHIELD, FIELD_GUIDE].every(item => nearDeath.some(drop => drop.item.id === item));
}

export async function recoverDroppedLoadout(action, destination,
    { reserveMeal = false, companionUuid, direct = false, onCompanionFed } = {}) {
  const visited = [];
  const rejectedSteps = new Set();
  let stalled = 0;
  let detours = 0;
  let healingChecks = 0;
  let blockedRetreats = 0;
  let nextCompanionCheck = 0;
  for (let attempt = 0; attempt < 100; attempt++) {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead, 'The return to the dropped gear became unsafe');
    if (await retreatFromNearbyMob(action, player, visited, rejectedSteps, 14)) {
      blockedRetreats = 0;
      continue;
    }
    if (player.threats?.some(threat => threat.distance <= 10 && threat.type !== 'minecraft:enderman')) {
      if (++blockedRetreats >= 4) break;
      continue;
    }
    blockedRetreats = 0;
    if (player.health < 10 && player.food >= 18 && player.onGround
        && !player.threats?.some(threat => threat.distance <= 10) && healingChecks++ < 30) {
      await setTimeout(400);
      continue;
    }
    assert.ok(player.health >= 10, 'The return to the dropped gear became unsafe');
    if (attempt === 0 && await sleepNearby(action, player)) continue;
    if (reserveMeal && companionUuid && player.gameTime >= nextCompanionCheck) {
      nextCompanionCheck = player.gameTime + 80;
      const view = await action('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
      const dog = view?.entities.find(entity => entity.uuid === companionUuid && entity.health > 0 && entity.health <= 8
        && entity.distance <= 10);
      if (dog && await feedAdoptedDog(action, companionUuid, feet(player), 12)) {
        await onCompanionFed?.();
        continue;
      }
    }
    if (reserveMeal && player.food <= 16 && player.health < 18) {
      const stock = await action('get_inventory');
      const meal = PLAYER_FOOD.find(item => count(stock, item));
      if (meal && dogMealCount(stock) > 1 && await eatExpeditionMeal(action, player, meal)) continue;
    }
    const here = feet(player);
    if (Math.hypot(...destination.map((coordinate, axis) => coordinate - here[axis])) <= 5) {
      const { entities } = await action('get_entities', { type: 'item', radius: 8 });
      // Walk to the guide first so the next controller can recognize the returning owner.
      const guide = entities.find(entity => entity.item?.id === FIELD_GUIDE);
      for (const drop of [guide, ...entities.filter(entity => entity !== guide)].filter(Boolean)) {
        if (Math.abs(drop.pos[1] - player.position.y) > 1.5) continue;
        await action('go_to', { entityId: drop.id, stopDistance: 0.3, maxTicks: 40 });
      }
      const stock = await action('get_inventory');
      if (direct && count(stock, SHIELD)) {
        if (!stock.slots.some(stack => stack.id === SHIELD && stack.slot === 40)) await equipExpeditionShield(action);
        if (count(stock, FIELD_GUIDE)) return 'guide';
      } else if (!direct && count(stock, FIELD_GUIDE)) {
        return 'guide';
      }
      if (!direct && companionUuid && count(stock, STONE_PICKAXE) && count(stock, FURNACE)) {
        const dogs = await action('get_entities', { type: DOG, radius: FEEDING_SEARCH_RADIUS });
        if (dogs?.entities.some(dog => dog.uuid === companionUuid && dog.health > 0)) return 'companion';
      }
    }
    visited.push(here);
    const recent = new Set(visited.slice(-16).map(([x, , z]) => `${x},${z}`));
    if (visited.length >= 16 && recent.size <= 4) {
      if (++detours > 2) break;
      await stepOut(action, player, visited, undefined, undefined, rejectedSteps);
      visited.splice(0, visited.length - 4);
      continue;
    }
    stalled = await stepOut(action, player, visited, destination, direct ? 'surface' : false, rejectedSteps) ? 0 : stalled + 1;
    if (stalled >= 3) break;
  }
  await takeCover(action);
  throw new ExpeditionLoadoutRecoveryBlocked('Could not verify the original expedition after returning to the dropped gear');
}

async function equipExpeditionShield(action) {
  const menu = await action('get_container');
  const shield = menu?.slots.find(stack => stack.section === 'player' && stack.id === SHIELD);
  assert.ok(shield, 'Could not find the shield in the player inventory');
  await action('click_slot', { slot: shield.slot, action: 'swap', hotbar: 40 });
  assert.ok((await action('get_inventory')).slots.some(stack => stack.id === SHIELD && stack.slot === 40),
    'The shield did not move to the offhand');
}

export function usableQuarryPickaxe(inventory) {
  return [IRON_PICKAXE, STONE_PICKAXE]
    .map(id => inventory.slots.find(stack => stack.id === id && durability(stack) > PICKAXE_EXIT_RESERVE))
    .find(Boolean);
}

export function usablePortalPickaxe(inventory) {
  // Leave enough durability to remove a stone mold and mine on the approach.
  return inventory.slots.find(stack => /:(?:stone|iron|diamond|netherite)_pickaxe$/.test(stack.id)
    && durability(stack) >= 40);
}

// The same column, give or take a step of height, after having walked somewhere else in between.
export function backAtSearchedSpot(searched, [x, y, z]) {
  const same = tile => tile[0] === x && tile[2] === z && Math.abs(tile[1] - y) <= 1;
  return searched.length > 0 && !same(searched.at(-1)) && searched.some(same);
}

export function earnStoneKit(action, craft, camp, policy) {
  // uAwmim: Keep quarry work on the materials we came for. A structure lead can wait.
  return withScentTargets([], () => quarryStoneKit(action, craft, camp, policy));
}

// 5bbjUq: bring back enough timber for a table, wooden axe and four spare planks
// before chopping the rest by hand. Leave a stocked camp's failed upgrade alone.
export function logsUntilCampAxe(stock) {
  if (!stock?.slots || carriedTool(stock, 'axe') || count(stock, 'minecraft:stick') < 2) return Infinity;
  const missing = 4 + 3 + 4 - carriedWoodInPlanks(stock);
  return missing > 0 ? Math.ceil(missing / 4) : Infinity;
}

// SHD3Lu: make the same affordable upgrade before leaving a workbench that may be behind a door later.
function campUpgrade(stock, stone = count(stock, COBBLESTONE)) {
  if (count(stock, 'minecraft:wooden_sword') && !durableExpeditionSword(stock)
      && stone >= 2 && count(stock, 'minecraft:stick')) return STONE_SWORD;
  return campAxe(stock, stone);
}

function campAxe(stock, stone = count(stock, COBBLESTONE)) {
  // dXrucx: spend spare stone to upgrade a wooden axe, keeping any better axe.
  const axe = carriedTool(stock, 'axe');
  if (count(stock, 'minecraft:stick') < 2 || (axe && axe !== 'minecraft:wooden_axe')) return;
  if (stone >= 3) return 'minecraft:stone_axe';
  // 29gEVt: use three spare planks for a wooden axe and keep four for camp.
  if (!axe && carriedWoodInPlanks(stock) >= 7) return 'minecraft:wooden_axe';
}

async function finishCampUpgrade(action, craft, upgrade) {
  try {
    await craftCampTool(action, craft, upgrade);
    // NHLjlA: use spare materials for an axe before closing the sword workbench.
    if (upgrade === STONE_SWORD) {
      const axe = campAxe(await action('get_inventory'));
      if (axe) await craftCampTool(action, craft, axe);
    }
  } catch (error) {
    if (error.code !== 'ERR_ASSERTION') throw error;
    console.warn('Skipped the camp upgrade:', error.message);
  } finally {
    await action('stop', { closeScreen: true });
  }
}

async function craftCampTool(action, craft, tool) {
  if (tool === 'minecraft:wooden_axe') await ensurePlanks(action, craft, 3);
  await craft(tool, 1);
  // EBN3bn: put a stone upgrade where the player already reaches for its wooden counterpart.
  if (!tool.startsWith('minecraft:stone_')) return;
  const { slots } = await action('get_inventory');
  const wooden = slots.find(entry => entry.slot < 9 && entry.id === tool.replace('stone_', 'wooden_'));
  const upgrade = slots.find(entry => entry.id === tool && entry.slot >= 9);
  if (!wooden || !upgrade) return;
  const menu = await action('get_container');
  const source = menu.slots.find(entry => entry.section === 'player' && entry.invSlot === upgrade.slot);
  if (source) await action('click_slot', { slot: source.slot, action: 'swap', hotbar: wooden.slot });
}

// SeePbE: a mesa hides stone under ~35 blocks of terracotta. Three 14-step stairs in a row each stopped in clay and
// the run failed with no cobblestone. A miner whose last shaft found nothing digs deeper: 14, 28, then 42 steps.
// 4jcqp0: a mesa quarry wore the wooden pickaxe down to 7 uses while the pack held 3 planks, 5 sticks and a crafting
// table, everything a second pickaxe needs. The old check wanted 7 boards as if the table were still to be built,
// so the run kept the worn pick and failed. Count only what is missing: 3 for the head, 4 for a table not carried,
// 2 for sticks when fewer than two are carried.
export function freshPickaxeBoards(inventory) {
  return 3 + (count(inventory, 'minecraft:crafting_table') ? 0 : 4) + (count(inventory, 'minecraft:stick') < 2 ? 2 : 0);
}

export function quarryStairCap(stalledQuarries = 0) {
  return 14 * (1 + Math.max(0, stalledQuarries));
}

async function quarryStoneKit(playerAction, craft, camp,
    { beforeNight = false, surfaceOnly = false, returnPoint = camp.bed, chooseWork, chooseEscape, chooseMiningTarget, waitForCoaching,
      forIron = false, reportScouting, timberSite, stoneRange = 9 } = {}) {
  const { table, bed } = camp;
  // 6TcWM3: walk for each loose drop once a trip. Three drops held up by a snow block were walked to again after
  // every cut, for nearly four minutes of the camp wait.
  const triedDrops = new Set();
  // yAcm0E: Keep working after a confirmed pickup or quarry step. Let the watcher help once the route stops advancing.
  let progressing = false;
  const action = Object.assign((...args) => progressing
    ? withControllerWheel('continuing a productive quarry route', () => playerAction(...args))
    : playerAction(...args), playerAction);
  const shelterRange = beforeNight && (camp.door || surfaceOnly) ? { pos: returnPoint, distance: stoneRange } : undefined;
  const campRange = beforeNight ? Math.max(9, stoneRange) : 40;
  // 2d0Uoy: Mine and craft only the parts of the kit still missing after camp chores.
  const needsPickaxe = inventory => forIron ? !usableQuarryPickaxe(inventory) : !count(inventory, STONE_PICKAXE);
  const cobblestoneNeeded = inventory => stoneForKit(inventory, needsPickaxe(inventory));
  const initial = await action('get_inventory');
  if (!cobblestoneNeeded(initial)) return;
  // A longer quarry can end on the far side of terrain that blocks the return to camp.
  if (!beforeNight && !surfaceOnly && count(initial, COBBLESTONE) < cobblestoneNeeded(initial)) {
    // pAkKTs: Pack a nearby furnace before quarrying just to make one. Iron recovery already tries this at camp.
    if (!forIron && !needsPickaxe(initial) && await recoverNearbyQuarryFurnace(action)
        && !cobblestoneNeeded(await action('get_inventory'))) return;
    await packQuarryCraftingKit(action, craft, { camp: bed });
  }
  const visited = [];
  const rejectedSteps = new Set();
  const mined = new Set();
  const ore = new Set(['minecraft:stone']);
  const drops = new Set([COBBLESTONE]);
  const stairs = [];
  const protectedGround = new Set();
  const rejectedClimbs = new Set();
  let missedStone = 0;
  let bestCobblestone = count(initial, COBBLESTONE);
  let stalledQuarries = 0;
  let nextSleepCheck = 0;
  let wornPickaxeRetired = false;
  for (let attempt = 0; attempt < 70; attempt++) {
    const inventory = await action('get_inventory');
    const needed = cobblestoneNeeded(inventory);
    if (count(inventory, COBBLESTONE) >= needed) break;
    const player = await action('observe');
    // 4OqFr2: 9/20 HP at 17 food doesn't regenerate, and the old health<14 stop left the player standing at camp for
    // 4.5 minutes beside the stone. Camp-range quarrying is as safe as standing there, so only dusk or near-death ends it.
    if (beforeNight && (player.timeOfDay >= 11_000 || player.health < 6)) break;
    if (shelterRange && shelterWorkThreatened(player)) break;
    if (!beforeNight && !stairs.length && isBedtime(player) && player.gameTime >= nextSleepCheck) {
      progressing = false;
      nextSleepCheck = player.gameTime + 300;
      if (await sleepNearby(action, player)) continue;
    }
    let miningPick = (forIron && usableQuarryPickaxe(inventory))
      || inventory.slots.find(stack => stack.id === PICKAXE && durability(stack) > 5);
    // TfCtiE: a mesa has no trees. When a fresh pickaxe cannot be made, spend the last uses of the worn one.
    if (!miningPick && !forIron) {
      const worn = inventory.slots.find(stack => stack.id === PICKAXE && durability(stack) > 0);
      // aMZrxL: ask for the same boards the fresh-pickaxe path will need (sticks included); 7 in hand
      // passed the old check, then the real path wanted 9 and killed the run with a usable worn pick.
      const boards = freshPickaxeBoards(inventory);
      if (worn && (wornPickaxeRetired || !await ensurePlanks(action, craft, boards).catch(() => false))) {
        wornPickaxeRetired = true;
        miningPick = worn;
      }
    }
    if (!miningPick) {
      progressing = false;
      const needsSticks = count(inventory, 'minecraft:stick') < 2;
      await ensurePlanks(action, craft, freshPickaxeBoards(inventory));
      if (needsSticks) await craft('minecraft:stick', 4);
      if (!count(inventory, 'minecraft:crafting_table')) await craft('minecraft:crafting_table', 1);
      const toolTable = await placeBeside(action, 'minecraft:crafting_table');
      await openCampTable(action, toolTable, visited);
      await craft(PICKAXE, 1);
      await action('stop', { closeScreen: true });
      await hold(action, PICKAXE);
      continue;
    }
    const zombie = closeZombieInReach(player);
    if (zombie && await engageCloseThreat(action, player, zombie)) continue;
    if (inventory.mainHand?.id !== miningPick.id || durability(inventory.mainHand) <= (miningPick.id === PICKAXE ? 5 : 8)) {
      await hold(action, miningPick.id);
    }
    // Cf9HsM: five sticks, no torch, and six coal faces beside an unlit stair, all passed for stone.
    // With no light or fuel, coal is wanted too; the next waypoint makes the torch.
    const unlit = !['minecraft:torch', COAL, CHARCOAL].some(item => count(inventory, item));
    if (await mineVisible(action, bed, mined, unlit ? new Set([...ore, 'minecraft:coal_ore']) : ore,
      unlit ? new Set([...drops, COAL]) : drops, protectedGround,
      { uncoverShallowStone: true, stairs, chooseMiningTarget, triedDrops })) {
      progressing = true;
      missedStone = 0;
      continue;
    }
    missedStone++;
    // n0d6vV: the scout walked (9,126,-237) and (9,125,-239) turn about until the eighth miss, then dug right there.
    // Back at a spot already searched, a player stops pacing and digs. A surface or porch search would only end early.
    const dig = missedStone >= 8
      || (!surfaceOnly && !shelterRange && missedStone >= 2 && backAtSearchedSpot(visited, feet(player)));
    const normalWork = dig ? 'quarry' : 'scout';
    const work = chooseWork && !stairs.length && missedStone >= 4
      ? await chooseWork(player, { beforeNight, missedStone, cobblestone: count(inventory, COBBLESTONE), needed }, normalWork)
      : normalWork;
    if (work === 'quarry' && !stairs.length) {
      const scout = await action('observe');
      const here = feet(scout);
      if (scout.onGround && Math.hypot(here[0] - table[0], here[2] - table[2]) <= campRange
          && await stepOut(action, scout, visited, undefined, 'stone', rejectedSteps, undefined, undefined, 90,
            { stayNear: shelterRange, requireStoneFace: true })) {
        visited.push(here);
        continue;
      }
    }
    // zGdSX1: End the surface search when the next useful step is to dig and digging is unavailable.
    if (work === 'camp' || (surfaceOnly && work === 'quarry')) break;
    if (stairs.length || work === 'quarry') {
      const descent = stairs.length < quarryStairCap(stalledQuarries)
        ? await descendQuarry(action, player, bed, stairs, protectedGround,
          // wMBRpt: water on one side and the bed's two-block margin on the other ended three stairs
          // above the rock. After a quarry comes up empty, dig as near as one block from the bed.
          { wantedBlocks: ore, bedRing: stalledQuarries ? 1 : 2 })
        : 'unavailable';
      if (Array.isArray(descent)) {
        progressing = true;
        continue;
      }
      if (shelterRange) break;
      progressing = false;
      if (descent === 'blocked' || stairs.length) {
        await leaveQuarry(action, stairs, { chooseEscape, waitForCoaching });
        stairs.length = 0;
        missedStone = 0;
        // QqDSpb: stop after three consecutive quarries without a new high in carried cobblestone.
        const carried = count(await action('get_inventory'), COBBLESTONE);
        if (carried > bestCobblestone) {
          bestCobblestone = carried;
          stalledQuarries = 0;
        } else if (++stalledQuarries >= 3) break;
      }
    }
    progressing = false;
    const scout = await action('observe');
    const position = feet(scout);
    // A backed-up ledge can keep offering an apparently successful walk
    // without bringing any rock into reach. Reuse the surveyed stair exit.
    if (!stairs.length && missedStone > 8 && missedStone % 8 === 1 && scoutingDetour(visited)
        && await escapeScoutingLedge(action, scout, rejectedClimbs, { bed, table, protectedGround })) continue;
    const distance = Math.hypot(position[0] - table[0], position[2] - table[2]);
    visited.push(position);
    const returnToCamp = distance > campRange;
    // QsUGvA: two minutes pacing past a stone face, because past nine blocks from the workbench the
    // scout only headed home. On the way home, stop at stone that is no farther out than we are.
    if (returnToCamp && !shelterRange && !stairs.length
        && await stepOut(action, scout, visited, undefined, 'stone', rejectedSteps, undefined, undefined, 90,
          { stayNear: { pos: table, distance: Math.hypot(...position.map((axis, i) => axis - table[i])) + 2 },
            requireStoneFace: true })) continue;
    const moved = await stepOut(action, scout, visited, returnToCamp ? table : undefined, 'stone', rejectedSteps,
      undefined, undefined, 90, { stayNear: shelterRange });
    if (shelterRange && !moved) break;
    // bLvW1F: With no walkable step, check for a dry exit before scanning the same wall again.
    if (!moved && !stairs.length && missedStone === 1) {
      await escapeScoutingLedge(action, await action('observe'), rejectedClimbs, { bed, table, protectedGround });
    }
  }
  progressing = false;
  await leaveQuarry(action, stairs, { chooseEscape, waitForCoaching });
  const materials = await action('get_inventory');
  if (count(materials, COBBLESTONE) < cobblestoneNeeded(materials)) {
    if (!beforeNight) throw new Error('Could not earn enough cobblestone for a pickaxe and furnace');
    const campSteps = [];
    const campRejections = new Set();
    for (let attempt = 0; attempt < 12; attempt++) {
      const player = await action('observe');
      const at = feet(player);
      if (Math.hypot(at[0] - returnPoint[0], at[1] - returnPoint[1], at[2] - returnPoint[2]) <= 3) {
        if (safeCompanionWait(player) && player.timeOfDay < 11_000 && Math.hypot(...at.map((v, i) => v - table[i])) <= 3) {
          await craftCampFurnace(action, craft, table, materials);
        }
        break;
      }
      campSteps.push(at);
      await stepOut(action, player, campSteps, returnPoint, false, campRejections);
    }
    return;
  }
  // E9M71G: keep the recipe stone for the workbench through the return walk and both crafts.
  await withControllerWheel('finishing the stone kit', async () => {
    const makePickaxe = needsPickaxe(materials);
    if (makePickaxe && count(materials, 'minecraft:stick') < 2) {
      // 4q9rhO: the stick recipe always takes two planks and yields four; one plank cannot make any,
      // so a carried stick doesn't lower the plank need.
      const { planks, yields } = stickRecipe();
      // DTyOmK: one plank short on a stone ridge with no logs in sight, walk back to the trees seen earlier.
      await ensurePlanks(action, craft, planks, timberSite);
      await craft('minecraft:stick', yields);
    }
    let fieldTable;
    let nearbyTable;
    const player = await action('observe');
    // Sh5HaN: use wood already in the pack when daylight chores end across a quarry.
    if (safeCompanionWait(player) && (!beforeNight || player.timeOfDay < 11_000)) {
      const here = feet(player);
      if (Math.hypot(...here.map((axis, index) => axis - table[index])) > 8) {
        nearbyTable = await openNearbyExpeditionTable(action);
        if (!nearbyTable && await packQuarryCraftingKit(action, craft, { camp: here, carriedOnly: beforeNight })) {
          fieldTable = await placeBeside(action, 'minecraft:crafting_table', { required: false });
        }
      }
    }
    // NxVtJy: Replace a workbench confirmed missing before walking back toward it again.
    // Te0lkC: the camp table stood 8 blocks off but up a cliff from the quarry floor, and the walk back gave up
    // with 8 planks of wood in the pack. A player who can't get to the bench sets down a new one where they stand.
    let reached = nearbyTable || await openCampTable(action, fieldTable ?? table, visited,
      { allowMissing: true, entrance: camp.entrance, giveUp: !fieldTable && carriedWoodInPlanks(await action('get_inventory')) >= 4 });
    if (reached === undefined) {
      if (!count(await action('get_inventory'), 'minecraft:crafting_table')) {
        await ensurePlanks(action, craft, 4, timberSite);
        await craft('minecraft:crafting_table', 1);
      }
      fieldTable = await placeBeside(action, 'minecraft:crafting_table', { required: false });
      reached = fieldTable ? await openCampTable(action, fieldTable, visited) : false;
    }
    if (!reached) {
      if (!count(await action('get_inventory'), 'minecraft:crafting_table')) {
        await ensurePlanks(action, craft, 4, timberSite);
        await craft('minecraft:crafting_table', 1);
      }
      const replacement = await placeCampWorkbench(action, camp);
      if (!fieldTable) camp.table = replacement;
      fieldTable = replacement;
      await openCampTable(action, replacement, visited);
    }
    if (makePickaxe) await craft(STONE_PICKAXE, 1);
    // uwvbIe: one cobblestone went into a pillar to reach the table, leaving 7 after the pickaxe; the furnace waits for
    // camp (prepareCamp mines the rest) instead of ending the run on a recipe the pack can't pay for.
    if (furnaceAffordable(await action('get_inventory'))) await craft(FURNACE, 1);
    // CfEoES: spend only the daylight kit's surplus on camp tools.
    const spare = beforeNight && await action('get_inventory');
    // n22eZk: when short on meals, bake carried hay while the daylight kit workbench is still open.
    if (spare && dogMealCount(spare) < 2 && count(spare, HAY_BALE)) await bakeHayBale(craft);
    const upgrade = spare && campUpgrade(spare, count(materials, COBBLESTONE) - cobblestoneNeeded(materials));
    if (upgrade) await finishCampUpgrade(action, craft, upgrade);
    else await action('stop', { closeScreen: true });
    if (fieldTable || nearbyTable) await reportScouting?.('Crafted the stone kit on safe ground near the quarry.');
  });
  if (beforeNight) await action('go_to', { pos: returnPoint, stopDistance: 1.6, maxTicks: 55 });
}

export async function quarryFooting(action, pos) {
  const view = await action('get_blocks', { center: pos, size: [7, 7, 7], format: 'json' });
  if (!view || view.stats?.unloadedChunks) return null;
  return createHash('sha256').update(JSON.stringify(view.cells.map(({ x, y, z, b }) => [x, y, z, b].join(',')).sort()))
    .digest('hex');
}

export async function repeatedQuarryEntrance(action, here, attempts) {
  for (const { entrance, blockedAt, footing } of attempts) {
    if (Math.abs(here[1] - entrance[1]) <= 2
        && Math.hypot(here[0] - entrance[0], here[2] - entrance[2]) <= 4
        && await quarryFooting(action, blockedAt) === footing) return true;
  }
  return false;
}

export function earnIronKit(action, craft, camp, policy) {
  return withScentTargets([], () => quarryIronKit(action, craft, camp, policy));
}

async function quarryIronKit(action, craft, { bed, table }, policy = {}) {
  // 6TcWM3: walk for each loose drop once a trip.
  const triedDrops = new Set();
  const stairs = [];
  const protectedGround = new Set();
  const knownQuarrySteps = new Set();
  const visited = [];
  let quarryLanding;
  let pausedForProvisions;
  let madeBackup = false;
  let triedPickaxeReturn = false;
  const mealForWork = (inventory, player) => {
    if (policy.reserveCompanionMeal) return spareExpeditionMeal(inventory);
    return [...COOKED_FOOD, ...BACKUP_FOOD].find(item => count(inventory, item))
      ?? (count(inventory, MUTTON) > (player.health < 14 || player.food <= 12 ? 0 : 1) ? MUTTON : undefined);
  };
  const needsFood = (player, meal) => !meal && (player.food <= 16 || (player.food < 18 && player.health < 14));
  const makePickaxe = async (avoidColumns = [], required = true) => {
    let toolTable;
    let returnedForWood = false;
    if (required && table && policy.returnForTools) {
      const inventory = await action('get_inventory');
      const { wood, planksNeeded } = quarryCraftingSupplies(inventory);
      if (wood < planksNeeded) {
        await policy.returnForTools(quarryCraftingSupplies(inventory, true).planksNeeded, avoidColumns);
        returnedForWood = true;
        const workbench = await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' });
        if (workbench?.cells?.some(block => block.b === 'minecraft:crafting_table')) toolTable = table;
      }
    }
    if (!await packQuarryCraftingKit(action, craft, {
      carriedOnly: !required || returnedForWood, placedTable: Boolean(toolTable),
    })) {
      if (returnedForWood) throw new ExpeditionStall('Could not bring back enough timber with Mushroom to replace the quarry pickaxe');
      return false;
    }
    toolTable ??= await placeBeside(action, 'minecraft:crafting_table', { avoidColumns, required });
    if (required) await openCampTable(action, toolTable, visited);
    else if (!toolTable || !await openWorkbench(action, toolTable)) {
      await hold(action, STONE_PICKAXE);
      return;
    }
    await craft(STONE_PICKAXE, 1);
    await action('stop', { closeScreen: true });
    if (toolTable !== table) await policy.packFieldWorkbench?.(toolTable);
    await hold(action, STONE_PICKAXE);
    madeBackup = true;
    return true;
  };
  const reopenQuarry = async (route, landing, surfacePlayer) => {
    const stock = await action('get_inventory');
    const needsPickaxe = !stock.slots.some(stack => [IRON_PICKAXE, STONE_PICKAXE].includes(stack.id) && durability(stack) > 8);
    if (needsPickaxe && !triedPickaxeReturn && policy.returnForIronPickaxe && count(stock, SHIELD)
        && readyIronPickaxe(stock, ironKitPlan(stock, policy).recipes)) {
      triedPickaxeReturn = true;
      await policy.saveQuarry?.([]);
      await policy.returnForIronPickaxe(route[0]);
      return;
    }
    if (surfacePlayer && needsFood(surfacePlayer, mealForWork(stock, surfacePlayer))) {
      pausedForProvisions = { stairs: route, landing };
      return;
    }
    if (needsPickaxe && count(stock, COBBLESTONE) >= 3) {
      await makePickaxe([...route, landing]);
      await policy.reportScouting?.('Replaced a worn stone pickaxe. Returning to the known quarry stairs.');
    }
    await policy.stationCompanionAtQuarry?.(route[0]);
    const retraced = await reenterQuarry(action, route, landing);
    const nextLanding = route[retraced.length] ?? landing;
    if (retraced.length && String(feet(await action('observe'))) === String(nextLanding)) {
      stairs.push(...retraced);
      quarryLanding = nextLanding;
    } else {
      await leaveQuarry(action, retraced, policy);
      await policy.releaseQuarryCompanion?.();
      quarryLanding = undefined;
    }
    if (quarryLanding) {
      for (const [x, y, z] of [...stairs, quarryLanding]) {
        protectedGround.add(`${x},${y - 1},${z}`);
        knownQuarrySteps.add(`${x},${y},${z}`);
      }
    }
    await policy.saveQuarry?.(stairs, quarryLanding);
  };
  if (policy.resumeQuarry?.length) {
    const player = await action('observe');
    const landing = policy.resumeQuarryLanding;
    if (landing && player?.onGround && player.health >= 14 && feet(player).join(',') === landing.join(',')) {
      stairs.push(...policy.resumeQuarry);
      quarryLanding = landing;
      for (const [x, y, z] of [...stairs, landing]) {
        protectedGround.add(`${x},${y - 1},${z}`);
        knownQuarrySteps.add(`${x},${y},${z}`);
      }
    } else if (policy.reenterQuarry && landing) {
      const here = player?.onGround && !player.inWater ? String(feet(player)) : undefined;
      const lowerStair = policy.resumeQuarry.slice(1).some(pos => String(pos) === here);
      await reopenQuarry(policy.resumeQuarry, landing, here && !lowerStair ? player : undefined);
    } else {
      const route = policy.resumeQuarry;
      const here = player?.onGround && !player.inWater ? String(feet(player)) : undefined;
      const stair = route.findIndex(pos => String(pos) === here);
      if (stair >= 0) {
        await leaveQuarry(action, route.slice(0, stair), policy);
      } else if (landing || player?.position?.y < route[0][1]) {
        await leaveQuarry(action, route, policy);
      }
      await policy.saveQuarry?.([]);
    }
  }
  if (policy.returningAfterCare) {
    await leaveQuarry(action, stairs, policy);
    stairs.length = 0;
    await policy.saveQuarry?.([]);
    await policy.returnAfterCare();
  }
  const startingStock = await action('get_inventory');
  const resumedWithIron = stairs.length > 0
    && (count(startingStock, IRON_INGOT) > 0 || count(startingStock, RAW_IRON) > 0);
  let plan = ironKitPlan(startingStock, policy);
  if (!plan.recipes.length && !plan.requiredOre) {
    await leaveQuarry(action, stairs, policy);
    if (stairs.length) await policy.saveQuarry?.([]);
    return;
  }
  const rejectedSteps = new Set();
  const mined = new Set();
  const drops = new Set([RAW_IRON, COAL]);
  let misses = 0;
  let quarries = 0;
  let nextSleepCheck = 0;
  let nextCoverCheck = 0;
  let nextMealAttempt = 0;
  let nextCompanionCheck = 0;
  let blockedCaveSteps = 0;
  let highlandSearch = 0;
  let movingToFreshGround = policy.scoutNewGround ? 8 : 0;
  const foodAttempts = forageAttempts();
  let foodSighting;
  let exhaustedQuarries = policy.exhaustedQuarries ?? [];
  let bringFirstIronHome = policy.bringFirstIronHome;
  let productiveQuarry = policy.productiveQuarry;
  let lastProgress = 0;
  for (let attempt = 0; attempt < MAX_IRON_TURNS && attempt - lastProgress < MAX_STALLED_IRON_TURNS; attempt++) {
    const inventory = await action('get_inventory');
    if (bringFirstIronHome && count(inventory, RAW_IRON)) {
      const route = stairs.length && quarryLanding ? { stairs: [...stairs], landing: quarryLanding } : undefined;
      await leaveQuarry(action, stairs, policy);
      stairs.length = 0;
      await policy.saveQuarry?.([]);
      productiveQuarry = await bringFirstIronHome(route);
      bringFirstIronHome = undefined;
      continue;
    }
    const wanted = new Set();
    const { requiredOre } = plan;
    if (count(inventory, RAW_IRON) < requiredOre) {
      wanted.add('minecraft:iron_ore');
      wanted.add('minecraft:deepslate_iron_ore');
    }
    if (wanted.size && !count(inventory, COAL) && !count(inventory, CHARCOAL)) wanted.add('minecraft:coal_ore');
    if (!wanted.size) break;
    const picks = inventory.slots.filter(stack => [IRON_PICKAXE, STONE_PICKAXE].includes(stack.id));
    const usablePicks = picks.filter(pick => durability(pick) > PICKAXE_EXIT_RESERVE);
    const preferredPick = usablePicks.find(pick => pick.id === IRON_PICKAXE) ?? usablePicks[0];
    const usable = Boolean(preferredPick);
    if (usable && (inventory.mainHand?.id !== preferredPick.id || durability(inventory.mainHand) <= 8)) {
      await hold(action, preferredPick.id);
    }
    const player = await action('observe');
    if (!stairs.length && await retreatFromNearbyMob(action, player, visited, rejectedSteps)) continue;
    if (!stairs.length && isBedtime(player) && player.gameTime >= nextSleepCheck) {
      nextSleepCheck = player.gameTime + 300;
      if (await sleepOnOverworldRoute(action, player)) {
        await policy.reportScouting?.('Slept until daylight before continuing the iron search with Mushroom.');
        continue;
      }
    }
    if (!stairs.length && policy.campCompanionCanWait && await craftCampIronPickaxe(
      action, craft, { bed, table }, player, inventory, policy.campCompanionCanWait, visited, policy,
    )) {
      await policy.reportScouting?.('Crafted an iron pickaxe at camp from the ore we brought back.');
      plan = ironKitPlan(await action('get_inventory'), policy);
      lastProgress = attempt + 1;
      misses = 0;
      continue;
    }
    if (!stairs.length && policy.fillCampBucket && await craftCampIronBucket(
      action, craft, { bed, table }, player, inventory, policy.campCompanionCanWait, visited, policy,
    )) {
      await policy.fillCampBucket();
      plan = ironKitPlan(await action('get_inventory'), policy);
      lastProgress = attempt + 1;
      misses = 0;
      continue;
    }
    if (policy.checkCompanion && player.gameTime >= nextCompanionCheck) {
      nextCompanionCheck = player.gameTime + 40;
      const dogStatus = await policy.checkCompanion(player, !stairs.length, inventory);
      if (dogStatus === 'regrouped') continue;
      if (dogStatus === 'care') {
        const quarryEntrance = stairs[0];
        // A carried meal can avoid sending the player up the quarry and back to the same dog.
        const localReturn = stairs.length && dogMealCount(inventory) > 0
          ? await policy.tendCompanion({ inQuarry: true, quarryEntrance }) : undefined;
        if (localReturn === false) continue;
        const paused = stairs.length && quarryLanding ? { stairs: [...stairs], landing: quarryLanding } : undefined;
        if (stairs.length) {
          await leaveQuarry(action, stairs, policy);
          stairs.length = 0;
          // Regrouping for a meal can lead back down the quarry. Keep the exit
          // route until care finishes, with no mining landing to resume from.
          await policy.saveQuarry?.(paused ? [...paused.stairs, paused.landing] : []);
        }
        const careOutcome = localReturn ?? await policy.tendCompanion({ quarryEntrance });
        if (careOutcome === true) {
          if (paused) {
            const afterCare = await action('observe');
            if (afterCare?.inWorld && !afterCare.dead && afterCare.onGround && !afterCare.inWater) {
              const here = String(feet(afterCare));
              const stair = [...paused.stairs, paused.landing].findIndex(pos => String(pos) === here);
              if (stair > 0) {
                await policy.reportScouting?.('Retracing the known quarry stairs after feeding Mushroom below the entrance.');
                await leaveQuarry(action, paused.stairs.slice(0, stair), policy);
              }
            }
            await policy.saveQuarry?.([]);
          }
          await policy.returnAfterCare();
        } else if (paused) {
          await policy.saveQuarry?.(paused.stairs, paused.landing, true);
          if (careOutcome === 'deferred') {
            pausedForProvisions = paused;
          } else {
            await policy.reportScouting?.('Mushroom ate and it is safe to continue. Returning to the known quarry stairs.');
            await reopenQuarry(paused.stairs, paused.landing);
          }
        }
        continue;
      }
    }
    if (!stairs.length && player.health < 8 && player.gameTime >= nextCoverCheck) {
      // A scouting turn can begin while an arrow's knockback is still settling.
      if (player.inWorld && !player.dead && !player.onGround && !player.inWater
          && !player.threats?.some(threat => threat.distance <= 18)) {
        await action('stop');
        await setTimeout(250);
        continue;
      }
      nextCoverCheck = player.gameTime + 300;
      if ((player.food >= 18 || !policy.reserveCompanionMeal) && await recoverUnderCover(action, player)) continue;
      if (isBedtime(player) && await takeCover(action)) {
        for (let watch = 0; watch < 24; watch++) {
          await setTimeout(500);
          const resting = await action('observe');
          if (!resting?.inWorld || resting.dead || !isBedtime(resting) || resting.health >= 8
              || resting.threats?.some(threat => threat.distance < 5)) break;
        }
        continue;
      }
    }
    const meal = mealForWork(inventory, player);
    if (player.food < 20 && (player.food <= 16 || player.health < 14) && meal && player.gameTime >= nextMealAttempt) {
      if (await eatExpeditionMeal(action, player, meal)) continue;
      nextMealAttempt = player.gameTime + 100;
    }
    const needsForage = needsFood(player, meal);
    const ingots = count(inventory, IRON_INGOT);
    const rawIron = count(inventory, RAW_IRON);
    const shield = ingots + rawIron > 0 && plan.recipes.find(([item]) => item === SHIELD);
    const atCamp = !stairs.length && Math.hypot(...feet(player).map((axis, index) => axis - bed[index])) <= 6;
    const canWork = player.onGround && !player.inWater && player.health >= 14
      && !player.threats?.some(threat => threat.distance <= 8);
    const pickaxe = !shield && readyIronPickaxe(inventory, plan.recipes);
    if (pickaxe && !atCamp && !triedPickaxeReturn && policy.returnForIronPickaxe
        && canWork && player.food >= 15 && !isBedtime(player)) {
      triedPickaxeReturn = true;
      const entrance = stairs[0];
      await leaveQuarry(action, stairs, policy);
      stairs.length = 0;
      await policy.saveQuarry?.([]);
      await policy.returnForIronPickaxe(entrance);
      continue;
    }
    const earlyRecipe = shield ? !needsForage && shield : atCamp && player.food >= 14 && pickaxe;
    if (earlyRecipe && canWork && (!stairs.length || resumedWithIron || misses >= 6)) {
      if (stairs.length) {
        await leaveQuarry(action, stairs, policy);
        stairs.length = 0;
        await policy.saveQuarry?.([]);
        continue;
      }
      const ore = shield ? Math.min(requiredOre, rawIron) : Math.max(0, earlyRecipe[1] - ingots);
      const workbench = !shield && table && (await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' }))
        ?.cells?.some(block => block.b === 'minecraft:crafting_table') ? table : undefined;
      await craftIronKit(action, craft, [earlyRecipe], ore, inventory, visited, true, workbench,
        { ...policy, furnaceToward: table });
      if (!shield) await policy.reportScouting?.('Crafted an iron pickaxe at camp from the ore we brought back.');
      plan = ironKitPlan(await action('get_inventory'), policy);
      lastProgress = attempt + 1;
      misses = 0;
      continue;
    }
    if (needsForage) {
      if (stairs.length) {
        await leaveQuarry(action, stairs, policy);
        stairs.length = 0;
        await policy.saveQuarry?.([]);
        continue;
      }
      foodSighting = await seekExpeditionFood(action, player, visited, rejectedSteps, foodAttempts, undefined, foodSighting);
      continue;
    }
    if (pausedForProvisions) {
      const route = pausedForProvisions;
      pausedForProvisions = undefined;
      await reopenQuarry(route.stairs, route.landing);
      continue;
    }
    if (productiveQuarry && policy.approachProductiveQuarry && !stairs.length
        && inventory.slots.some(stack => stack.slot === 40 && stack.id === SHIELD && durability(stack) > 0)
        && player.onGround && !player.inWater && player.health >= 16 && player.food >= 16
        && dogMealCount(inventory) >= 1 && !isBedtime(player)) {
      if (await policy.approachProductiveQuarry(productiveQuarry)) {
        await reopenQuarry(productiveQuarry.stairs, productiveQuarry.landing);
        if (stairs.length) await policy.reportScouting?.('Retraced the supported stairs into the quarry that yielded iron.');
      }
      await policy.forgetProductiveQuarry?.();
      productiveQuarry = undefined;
      continue;
    }
    if (usable) {
      const before = mined.size;
      const collected = await mineVisible(action, bed, mined, wanted, drops, protectedGround,
        { chooseMiningTarget: policy.chooseMiningTarget, stairs, triedDrops,
          saveQuarry: async (steps, landing) => {
            quarryLanding = landing;
            await policy.saveQuarry?.(steps, landing);
          } });
      if (collected) lastProgress = attempt + 1;
      if (collected || (stairs.length && mined.size > before)) {
        // A broken ore block can open a route to its drop on the next scan.
        misses = 0;
        continue;
      }
    }
    misses++;
    if (stairs.length && quarryLanding && !usable && count(inventory, COBBLESTONE) >= 3) {
      const route = [...stairs];
      await leaveQuarry(action, route, policy);
      stairs.length = 0;
      await policy.saveQuarry?.(route, quarryLanding, true);
      await reopenQuarry(route, quarryLanding);
      continue;
    }
    const needsTool = !usable || (!madeBackup && picks.length < 2 && picks.every(pick => durability(pick) < 90));
    if (!stairs.length && needsTool && (misses >= 8 || !usable) && count(inventory, COBBLESTONE) >= 3) {
      if (await makePickaxe([], !usable)) continue;
    }
    const here = feet(player);
    let scoutDownhill = false;
    if (!stairs.length && highlandSearch < 48) {
      const highland = here[1] - IRON_PROSPECTING_Y >= MAX_IRON_QUARRY_STEPS;
      // A crest can be short enough for the stair limit but too high for the
      // carried tools to reach even the upper part of the usual ore range.
      // Three cuts per step is the solid-rock worst case.
      const wear = usablePicks.reduce((total, pick) => total + durability(pick) - PICKAXE_EXIT_RESERVE, 0);
      const shortOnWear = here[1] > 64 && usable && wear < 3 * (here[1] - SHALLOW_PROSPECTING_Y);
      const supplies = shortOnWear && quarryCraftingSupplies(inventory);
      const canMakeSpare = supplies && count(inventory, COBBLESTONE) >= 3 && supplies.wood >= supplies.planksNeeded;
      scoutDownhill = highland || shortOnWear && !canMakeSpare;
    }
    if (scoutDownhill && highlandSearch === 0) {
      await policy.reportScouting?.('The staircase is too long for the terrain or carried picks. Looking for dry ground downhill.');
    }
    const fallback = misses >= 12 ? 'quarry' : 'scout';
    const work = movingToFreshGround || scoutDownhill ? 'scout' : policy.chooseWork && misses >= 8 && !stairs.length
      ? await policy.chooseWork(player, { material: 'iron', missedStone: misses,
        rawIron: count(inventory, RAW_IRON), needed: requiredOre, hasCoal: count(inventory, COAL) > 0 }, fallback)
      : fallback;
    let openedBlockedQuarry = false;
    const atIronLevel = here[1] === IRON_PROSPECTING_Y;
    const branchSteps = atIronLevel ? stairs.filter(([, y]) => y === IRON_PROSPECTING_Y).length : 0;
    const branchAtIronLevel = atIronLevel && stairs.length > 0 && branchSteps < MAX_IRON_BRANCH_STEPS;
    const rejectedEntrance = !stairs.length && work === 'quarry'
      && await repeatedQuarryEntrance(action, here, exhaustedQuarries);
    if (rejectedEntrance) {
      movingToFreshGround = 8;
      misses = 0;
      await policy.reportScouting?.('The previous quarry footing is unchanged. Looking for a different opening.');
    }
    if (!rejectedEntrance && usable && stairs.length < MAX_IRON_QUARRY_STEPS
        && (here[1] > IRON_PROSPECTING_Y || branchAtIronLevel) && (stairs.length || work === 'quarry')) {
      const opening = stairs.length === 0;
      const stepsToIron = Math.min(MAX_IRON_QUARRY_STEPS, here[1] - IRON_PROSPECTING_Y);
      // A stair through solid rock can require three cuts. Keep the last eight uses for getting out.
      if (opening && player.onGround && !player.inWater && !madeBackup && usablePicks.length === 1
          && durability(usablePicks[0]) - PICKAXE_EXIT_RESERVE < 3 * stepsToIron && count(inventory, COBBLESTONE) >= 3) {
        const { wood, planksNeeded } = quarryCraftingSupplies(inventory);
        if (wood >= planksNeeded) {
          const area = await action('get_blocks', { center: here, size: [7, 7, 7], format: 'json' });
          const firstStair = area && quarryStep(area.cells, here, bed, stairs, { protectedGround });
          if (firstStair && await makePickaxe([here, firstStair.landing], false)) {
            await policy.reportScouting?.('Made a spare stone pickaxe before starting the deep quarry.');
            continue;
          }
        }
      }
      if (opening) await policy.stationCompanionAtQuarry?.(here);
      const descent = await descendQuarry(action, player, bed, stairs, protectedGround,
        { level: branchAtIronLevel, waterBypass: !opening && !atIronLevel,
          preferIron: !opening && count(inventory, RAW_IRON) < requiredOre });
      if (Array.isArray(descent)) {
        if (opening) await policy.reportScouting?.('Started a supported staircase after scouting for exposed iron.');
        if (branchAtIronLevel && branchSteps === 0) {
          await policy.reportScouting?.('Opened a level branch to prospect for iron while keeping the return stairs.');
        }
        if (!opening && !branchAtIronLevel && descent[1] === here[1]) {
          await policy.reportScouting?.('Cut a dry turn around the water to keep the quarry stairs usable.');
        }
        quarryLanding = descent;
        const step = String(descent);
        if (!knownQuarrySteps.has(step)) {
          knownQuarrySteps.add(step);
          lastProgress = attempt + 1;
        }
        await policy.saveQuarry?.(stairs, quarryLanding);
        continue;
      }
      openedBlockedQuarry = descent === 'blocked';
      if (opening && !stairs.length) await policy.releaseQuarryCompanion?.();
    }
    if (stairs.length || openedBlockedQuarry) {
      const entrance = stairs[0] ?? here;
      const blockedAt = feet(await action('observe'));
      const footing = await quarryFooting(action, blockedAt);
      await leaveQuarry(action, stairs, policy);
      if (footing) {
        exhaustedQuarries = [...exhaustedQuarries.filter(attempt => String(attempt.entrance) !== String(entrance)),
          { entrance, blockedAt, footing }].slice(-6);
        await policy.saveExhaustedQuarries?.(exhaustedQuarries);
      }
      stairs.length = 0;
      await policy.saveQuarry?.([]);
      quarries++;
      if (quarries >= 3) break;
      misses = 0;
      movingToFreshGround = 8;
      await policy.reportScouting?.('Quarry exit reached. Looking for exposed ore in fresh terrain.');
    }
    const scout = await action('observe');
    visited.push(feet(scout));
    const terrain = scoutDownhill ? 'downhill' : movingToFreshGround ? 'stone' : 'iron';
    const moved = await stepOut(action, scout, visited, undefined, terrain, rejectedSteps);
    if (scoutDownhill) highlandSearch++;
    if (movingToFreshGround) movingToFreshGround--;
    if (moved) blockedCaveSteps = 0;
    else if (++blockedCaveSteps >= 2) {
      blockedCaveSteps = 0;
      misses = 0;
      movingToFreshGround = 8;
      await policy.reportScouting?.('Two blocked approaches. Looking for a different opening.');
    }
  }
  const route = stairs.length && quarryLanding ? { stairs: [...stairs], landing: quarryLanding } : undefined;
  await leaveQuarry(action, stairs, policy);
  await policy.saveQuarry?.([]);
  const materials = await action('get_inventory');
  if (bringFirstIronHome && count(materials, RAW_IRON)) await bringFirstIronHome(route);
  if (count(materials, RAW_IRON) < plan.requiredOre) {
    throw new ExpeditionStall('Could not earn enough reachable iron ore for the expedition kit');
  }
  await craftIronKit(action, craft, plan.recipes, plan.requiredOre, materials, visited,
    policy.endBuckets || policy.reserveIgnitionIron,
    undefined, { ...policy, furnaceToward: table });
}

function readyIronPickaxe(inventory, recipes) {
  const ingots = count(inventory, IRON_INGOT);
  const raw = count(inventory, RAW_IRON);
  return recipes.find(([item, cost]) => item === IRON_PICKAXE && ingots + raw >= cost
    && (ingots >= cost || count(inventory, FURNACE)));
}

function carriedIronFuel(inventory, ore, reservedPlanks = 0) {
  const coalNeeded = Math.ceil(ore / 8);
  if (count(inventory, COAL) >= coalNeeded) return COAL;
  if (count(inventory, CHARCOAL) >= coalNeeded) return CHARCOAL;
  const planks = inventory.slots.filter(stack => stack.id.endsWith('_planks'));
  const fuelNeeded = planksForIron(ore);
  if (planks.reduce((total, stack) => total + stack.count, 0) < reservedPlanks + fuelNeeded) return;
  return planks.find(stack => stack.count >= fuelNeeded)?.id;
}

async function craftCampIronItem(action, craft, { bed, table }, player, inventory, companionCanWait, visited, item) {
  if (!table || !player?.onGround || player.inWater || !(player.health >= 14 && player.food >= 12)
      || player.threats?.some(threat => threat.distance <= 8)
      || Math.hypot(...feet(player).map((axis, index) => axis - bed[index])) > 6) return false;
  const ore = Math.max(0, 3 - count(inventory, IRON_INGOT));
  if (ore && (count(inventory, RAW_IRON) < ore || !count(inventory, FURNACE)
      || !carriedIronFuel(inventory, ore))) return false;
  if (!await companionCanWait?.(player)) return false;
  const workbench = await action('get_blocks', { center: table, size: [1, 1, 1], format: 'json' });
  if (!workbench?.cells?.some(block => block.b === 'minecraft:crafting_table')) return false;
  await craftIronKit(action, craft, [[item, 3]], ore, inventory, visited, true, table);
  return true;
}

function hasIronPreparationPickaxe(inventory, { deferIronPickaxe = false } = {}) {
  return count(inventory, IRON_PICKAXE) > 0 || Boolean(deferIronPickaxe && usablePortalPickaxe(inventory));
}

export async function craftCampIronPickaxe(action, craft, camp, player, inventory, companionCanWait, visited = [],
    policy) {
  if (!count(inventory, SHIELD) || hasIronPreparationPickaxe(inventory, policy)
      || count(inventory, 'minecraft:stick') < 2) return false;
  return craftCampIronItem(action, craft, camp, player, inventory, companionCanWait, visited, IRON_PICKAXE);
}

export async function craftCampIronBucket(action, craft, camp, player, inventory, companionCanWait, visited = [],
    policy) {
  if (!count(inventory, SHIELD) || !hasIronPreparationPickaxe(inventory, policy)
      || count(inventory, 'minecraft:bucket') || count(inventory, 'minecraft:water_bucket')) return false;
  return craftCampIronItem(action, craft, camp, player, inventory, companionCanWait, visited, 'minecraft:bucket');
}

export function ironOreAlreadyEarned(inventory, policy = {}) {
  if (!inventory?.slots) return false;
  const buckets = count(inventory, 'minecraft:bucket') + count(inventory, 'minecraft:water_bucket');
  const hasIgnition = !policy.reserveIgnitionIron
    || count(inventory, 'minecraft:flint_and_steel') > 0
    || count(inventory, 'minecraft:fire_charge') > 0
    || count(inventory, IRON_INGOT) > 0;
  return hasIronPreparationPickaxe(inventory, policy) && count(inventory, SHIELD) > 0 && buckets >= 1 && hasIgnition;
}

function ironKitPlan(inventory, policy) {
  const { reserveIgnitionIron, makeExpeditionSword, endBuckets } = policy;
  const buckets = count(inventory, 'minecraft:bucket') + count(inventory, 'minecraft:water_bucket');
  const missingBuckets = Math.max(0, (endBuckets ? 2 : 1) - buckets);
  const recipes = IRON_RECIPES.flatMap(recipe => {
    const [item] = recipe;
    if (item === 'minecraft:bucket') return Array.from({ length: missingBuckets }, () => recipe);
    if (item === IRON_PICKAXE && hasIronPreparationPickaxe(inventory, policy)) return [];
    return endBuckets || count(inventory, item) ? [] : [recipe];
  });
  const needsIgnitionIngot = reserveIgnitionIron && !count(inventory, 'minecraft:flint_and_steel')
    && !count(inventory, 'minecraft:fire_charge');
  let ingots = recipes.reduce((amount, [, cost]) => amount + cost, Number(Boolean(needsIgnitionIngot)));
  if (makeExpeditionSword && !durableExpeditionSword(inventory)) {
    const carriedIron = count(inventory, IRON_INGOT) + count(inventory, RAW_IRON);
    if (carriedIron < ingots + 2 && count(inventory, COBBLESTONE) >= 2) {
      recipes.push([STONE_SWORD, 0]);
    } else {
      recipes.push([IRON_SWORD, 2]);
      ingots += 2;
    }
  }
  return { recipes, requiredOre: Math.max(0, ingots - count(inventory, IRON_INGOT)) };
}

async function placeIronFurnace(action, toward, avoidColumns) {
  const visited = [];
  const rejected = new Set();
  const rejectedClimbs = new Set();
  for (let attempt = 0; attempt < 4; attempt++) {
    const furnace = await placeBeside(action, FURNACE, { required: false, avoidColumns });
    if (furnace) return furnace;
    const player = await action('observe');
    if (attempt === 3 || !safeCompanionWait(player) || isBedtime(player)) break;
    const here = feet(player);
    const [x, y, z] = here;
    const anchor = toward && Math.hypot(...here.map((n, axis) => n - toward[axis])) <= 12
      ? toward : [x, y + 3, z];
    const nearby = await action('get_entities', { type: DOG, radius: 8 });
    const dog = nearby?.entities.find(entity => entity.type === DOG && entity.health > 0);
    const stayNear = dog && { pos: dog.pos, distance: 6 };
    visited.push(here);
    if (await stepOut(action, player, visited, anchor, 'uphill', rejected,
      undefined, undefined, 35, { stayNear })) continue;
    const grounded = await action('observe');
    if (!safeCompanionWait(grounded) || isBedtime(grounded)) break;
    if (String(feet(grounded)) !== String(here)) continue;
    if (dog?.distance > 4.5 || !await cutScoutingFoothold(action, grounded,
      { anchor, rejectedClimbs, protectedDog: dog?.pos })) break;
  }
  throw new ExpeditionStall('Could not reach dry footing with room for the iron furnace');
}

async function openIronFurnace(action, toward) {
  const avoidColumns = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const furnace = await placeIronFurnace(action, toward, avoidColumns);
    const opened = await action('interact_block', { pos: furnace });
    if (opened?.screenOpened === 'FurnaceScreen' || (await action('get_container'))?.type === FURNACE) return furnace;
    const player = await action('observe');
    if (!player?.inWorld || player.dead || !player.onGround || player.inWater || player.screen
        || player.threats?.some(threat => threat.distance <= 6)) break;
    const hit = await aimAtBlock(action, { at: furnace });
    if (hit?.block === FURNACE && String(hit.pos) === String(furnace)) {
      const reopened = await action('interact_block', { pos: furnace });
      if (reopened?.screenOpened === 'FurnaceScreen' || (await action('get_container'))?.type === FURNACE) return furnace;
    }

    // A local placement prediction can be rolled back by the integrated server.
    const tile = await action('get_blocks', { center: furnace, size: [1, 1, 1], format: 'json' });
    if (!tile?.cells || tile.stats?.unloadedChunks || tile.cells.some(block => block.b === FURNACE)) break;
    let stock = await action('get_inventory') ?? { slots: [] };
    for (let check = 0; check < 10 && !count(stock, FURNACE); check++) {
      await setTimeout(200);
      stock = await action('get_inventory') ?? { slots: [] };
    }
    if (!count(stock, FURNACE)) break;
    avoidColumns.push(furnace);
  }
  throw new ExpeditionStall('Could not open the placed iron furnace');
}

async function craftIronKit(action, craft, recipes, ore, inventory, visited, packFurnace, workbench,
  { packFieldWorkbench, restockIronWood, furnaceToward = workbench } = {}) {
  const hasShieldRecipe = recipes.some(([item]) => item === SHIELD);
  const carriedWorkbench = count(inventory, 'minecraft:crafting_table') > 0;
  const sticks = recipes.reduce((total, [item]) => total + (
    item === IRON_PICKAXE ? 2 : Number(item === IRON_SWORD || item === STONE_SWORD)), 0);
  const needsSticks = count(inventory, 'minecraft:stick') < sticks;
  const shieldPlanks = hasShieldRecipe ? 6 : 0;
  const stickPlanks = needsSticks ? 2 : 0;
  const { wood } = quarryCraftingSupplies(inventory);
  if (restockIronWood && recipes.length && !workbench && !carriedWorkbench && wood < shieldPlanks + stickPlanks + 4) {
    workbench = await openNearbyExpeditionTable(action, { tryShelterExit: true });
    if (workbench) await action('stop', { closeScreen: true });
  }
  const placeWorkbench = recipes.length && !workbench;
  const recipePlanks = shieldPlanks + 4 * Number(placeWorkbench && !carriedWorkbench);
  const reservedPlanks = recipePlanks + stickPlanks;
  const fuelAtStart = ore ? carriedIronFuel(inventory, ore, reservedPlanks) : undefined;
  const planksNeeded = reservedPlanks + Number(ore > 0 && !fuelAtStart);
  if (restockIronWood && wood < planksNeeded) {
    await restockIronWood(planksNeeded);
  }
  await ensurePlanks(action, craft, planksNeeded);
  if (needsSticks) await craft('minecraft:stick', 4);
  const preparedInventory = ore ? await action('get_inventory') : inventory;
  const fuel = ore ? carriedIronFuel(preparedInventory, ore, recipePlanks) : undefined;
  const needsCharcoal = ore > 0 && !fuel;
  if (needsCharcoal) {
    assert.ok(await ensureLog(action, (await action('get_inventory')).slots), 'Could not collect a reachable log for charcoal');
  }
  let furnace;
  if (ore) {
    furnace = await openIronFurnace(action, furnaceToward);
    if (needsCharcoal) await makeExpeditionCharcoal(action, { pos: furnace });
    await smeltExpeditionIron(action, ore, fuel ?? CHARCOAL, furnace);
    await action('stop', { closeScreen: true });
    if (packFurnace && hasShieldRecipe) {
      assert.ok(await recoverPlacedFurnace(action, furnace), 'Could not pack the furnace after smelting the first iron');
      furnace = undefined;
    }
  }
  if (recipes.length) {
    if (placeWorkbench) {
      if (!carriedWorkbench) await craft('minecraft:crafting_table', 1);
      workbench = await placeBeside(action, 'minecraft:crafting_table', {
        replaceTable: async () => {
          const needed = shieldPlanks + 4;
          if (restockIronWood && quarryCraftingSupplies(await action('get_inventory')).wood < needed) {
            await restockIronWood(needed);
          }
          if (quarryCraftingSupplies(await action('get_inventory')).wood < needed) return false;
          await ensurePlanks(action, craft, needed);
          await craft('minecraft:crafting_table', 1);
          return true;
        },
      });
    }
    await openCampTable(action, workbench, visited);
    for (const [item] of recipes) {
      await craft(item, 1);
    }
    await action('stop', { closeScreen: true });
    if (hasShieldRecipe) await equipExpeditionShield(action);
    if (placeWorkbench) await packFieldWorkbench?.(workbench);
  }
  if (packFurnace && furnace) {
    assert.ok(await recoverPlacedFurnace(action, furnace), 'Could not pack the furnace after crafting with the earned iron');
  }
}

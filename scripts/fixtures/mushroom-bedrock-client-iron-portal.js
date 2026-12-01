import { BlockPermutation, BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const CAMP_MAT = "mushroom_yorkie:camp_mat";
const FIELD_GUIDE = "mushroom_yorkie:field_guide";
const HOME_GOAL = "mushroom_yorkie:home_goal";
const STATE = "qa_client_iron_portal";
const COURSE = typeof SWITCH_PORTAL_COURSE === "undefined" ? "repair" : SWITCH_PORTAL_COURSE;
const CASTING = COURSE === "casting";
const BUCKETS = new Set(["minecraft:bucket", "minecraft:water_bucket", "minecraft:lava_bucket"]);
const DRY_SUPPORT = new Set([
  "minecraft:grass_block", "minecraft:cobblestone", "minecraft:obsidian", "minecraft:netherrack",
]);
let staging = false;
let rejoin = false;
let castItemUsed;

function frameCells(x, bottom, z) {
  return Array.from({ length: 5 }, (_, row) =>
    (row === 0 || row === 4 ? [0, 1] : [-1, 2]).map(dz => ({ x, y: bottom + row, z: z + dz }))).flat();
}

function blockAt(dimension, location) {
  try {
    return dimension.getBlock(location);
  } catch {
    return undefined;  // A destination chunk can still be loading.
  }
}

function dryFooting(entity) {
  const { dimension, location } = entity;
  const feet = blockAt(dimension, location);
  const support = blockAt(dimension, { ...location, y: location.y - 1 });
  const open = feet?.isAir || (feet?.typeId === CAMP_MAT && !feet.isWaterlogged);
  return Boolean(open && DRY_SUPPORT.has(support?.typeId) && !support.isWaterlogged && !entity.isInWater);
}

function inventoryEvidence(player) {
  const inv = player.getComponent("minecraft:inventory").container;
  const bucketItems = [];
  for (let slot = 0; slot < inv.size; slot++) {
    const stack = inv.getItem(slot);
    if (BUCKETS.has(stack?.typeId)) bucketItems.push({ item: stack.typeId, amount: stack.amount });
  }
  const singleBucket = bucketItems.reduce((count, stack) => count + stack.amount, 0) === 1;
  return {
    held: inv.getItem(player.selectedSlotIndex)?.typeId ?? null,
    singleBucket,
    waterBucket: singleBucket && bucketItems[0].item === "minecraft:water_bucket",
  };
}

async function stageNether(x, floor, z) {
  const nether = world.getDimension("nether");
  const px = Math.floor(x / 8), pz = Math.floor(z / 8);
  const from = { x: px - 6, y: floor, z: pz - 6 };
  const to = { x: px + 6, y: floor + 5, z: pz + 6 };
  await world.tickingAreaManager.createTickingArea(STATE + "_nether", { dimension: nether, from, to });
  nether.fillBlocks(new BlockVolume(from, to), "minecraft:air");
  nether.fillBlocks(new BlockVolume(from, { ...to, y: floor }), "minecraft:netherrack");
  for (const block of frameCells(px, floor, pz)) nether.setBlockType(block, "minecraft:obsidian");
  nether.fillBlocks(new BlockVolume({ x: px, y: floor + 1, z: pz }, { x: px, y: floor + 3, z: pz + 1 }),
    BlockPermutation.resolve("minecraft:portal", { portal_axis: "z" }));
}

function readState() {
  const raw = world.getDynamicProperty(STATE);
  return typeof raw === "string" ? JSON.parse(raw) : {};
}

function saveState(state) {
  world.setDynamicProperty(STATE, JSON.stringify(state));
}

async function stageClientPortalWorld(player) {
  const home = world.getDimension("overworld");
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z);
  const floor = 110;
  const from = { x: x - 6, y: floor, z: z - 6 };
  const to = { x: x + 22, y: floor, z: z + 6 };
  await world.tickingAreaManager.createTickingArea(STATE, { dimension: home, from, to: { ...to, y: floor + 6 } });
  home.fillBlocks(new BlockVolume(from, { ...to, y: floor + 6 }), "minecraft:air");
  home.fillBlocks(new BlockVolume(from, to), "minecraft:grass_block");
  home.fillBlocks(new BlockVolume({ x: x + 5, y: floor, z: z - 5 }, { x: x + 9, y: floor, z: z + 5 }), "minecraft:water");
  home.fillBlocks(new BlockVolume({ x: x + 5, y: floor, z: z - 1 }, { x: x + 9, y: floor, z }), "minecraft:cobblestone");

  const portal = { x: x + 17, y: floor + (CASTING ? 1 : 0), z };
  if (CASTING) {
    // Reachable surface reservoirs and dry separation. The player builds
    // and clears the mold and places every frame cell using the one bucket.
    home.fillBlocks(new BlockVolume({ x: x + 11, y: floor, z: z - 5 },
      { x: x + 16, y: floor, z: z - 3 }), "minecraft:lava");
    home.setBlockType({ x: x + 13, y: floor, z: z + 4 }, "minecraft:water");
  } else {
    for (const block of frameCells(portal.x, portal.y, portal.z)) {
      home.setBlockType(block, "minecraft:obsidian");
    }
    if (COURSE === "repair") home.setBlockType({ ...portal, y: portal.y + 4 }, "minecraft:air");
  }
  await stageNether(portal.x, portal.y, portal.z);

  const start = { x: x + 0.5, y: floor + 1, z: z + 0.5 };
  player.teleport(start, { dimension: home, rotation: { x: 10, y: -90 } });
  player.setSpawnPoint({ ...start, dimension: home });
  const dog = home.spawnEntity(DOG, { x: x - 1.5, y: floor + 1, z: z + 0.5 });
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Could not tame client expedition dog");
  dog.nameTag = "Mushroom";

  const inv = player.getComponent("minecraft:inventory").container;
  inv.setItem(0, new ItemStack("minecraft:iron_pickaxe", 1));
  inv.setItem(1, new ItemStack("minecraft:water_bucket", 1));
  if (CASTING) {
    inv.setItem(2, new ItemStack("minecraft:cobblestone", 64));
    inv.setItem(4, new ItemStack(CAMP_MAT));
    inv.setItem(5, new ItemStack(FIELD_GUIDE));
  }
  if (COURSE === "repair") inv.setItem(2, new ItemStack("minecraft:obsidian", 2));
  inv.setItem(3, new ItemStack("minecraft:flint_and_steel", 1));
  inv.setItem(4, new ItemStack("minecraft:shield", 1));
  inv.setItem(5, new ItemStack("mushroom_yorkie:camp_mat", 1));
  inv.setItem(6, new ItemStack("mushroom_yorkie:field_guide", 1));

  const state = {
    owner: player.id,
    dog: dog.id,
    portalLanding: { x: x + 14, y: floor + 1, z },
    portal,
    campSite: CASTING ? { x: x + 14, y: floor + 1, z: z + 4 } : undefined,
    baselineHealth: dog.getComponent("minecraft:health").currentValue,
    castCells: [],
    phase: "filled-bucket",
  };
  saveState(state);
  console.warn("MUSHROOM_CLIENT_IRON_PORTAL_START " + JSON.stringify(state));
  player.sendMessage(CASTING
    ? `Mushroom QA: Cross the causeway, then park Mushroom on the Camp Mat at ${x + 14}, ${floor + 1}, ${z + 4} before casting.`
    : "Mushroom QA: Cross the dry causeway with Mushroom, then "
      + (COURSE === "repair" ? "repair and light" : "light") + " the portal and enter.");
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.showCoordinates = true;
  world.setTimeOfDay(2000);
  console.warn("MUSHROOM_CLIENT_IRON_PORTAL_WORLD_READY");
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn) return;
  const state = readState();
  if (state.owner === player.id && state.phase === "nether") rejoin = true;
});

world.afterEvents.playerInteractWithBlock.subscribe(({ block, player, beforeItemStack }) => {
  if (!CASTING || beforeItemStack?.typeId !== "minecraft:lava_bucket") return;
  const state = readState();
  const dog = state.dog && world.getEntity(state.dog);
  if (state.owner === player.id && dryFooting(player) && inventoryEvidence(player).singleBucket
      && castingCamp(dog, state, world.getDimension("overworld"))) {
    castItemUsed = { tick: system.currentTick, block: block.location };
  }
});

world.afterEvents.entityDie.subscribe(({ deadEntity }) => {
  if (CASTING && deadEntity.id === readState().dog) {
    console.warn("MUSHROOM_TEST_FAIL The original Mushroom died in the casting course");
  }
}, { entityTypes: [DOG] });

function castingCamp(dog, state, home) {
  const site = state.campSite;
  return CASTING && site && dog?.isValid && dog.dimension.id === home.id && dryFooting(dog)
    && dog.getComponent("minecraft:health")?.currentValue === state.baselineHealth
    && dog.getProperty(HOME_GOAL) === "camp" && blockAt(home, site)?.typeId === CAMP_MAT
    && Math.hypot(dog.location.x - site.x - 0.5, dog.location.z - site.z - 0.5) < 1.5;
}

function recordCasting(player, state, inventory, campVerified) {
  if (!campVerified || !inventory.singleBucket || !dryFooting(player) || !castItemUsed
      || system.currentTick - castItemUsed.tick > 80) return;
  const { x, y, z } = state.portal;
  const home = player.dimension;
  const added = frameCells(x, y, z).filter(block => {
    const key = `${block.x},${block.y},${block.z}`;
    const target = castItemUsed.block;
    return !state.castCells.includes(key)
      && Math.abs(target.x - block.x) + Math.abs(target.y - block.y) + Math.abs(target.z - block.z) <= 1
      && blockAt(home, block)?.typeId === "minecraft:obsidian";
  });
  // A single verified native lava placement may produce one frame cell.
  if (added.length !== 1) return;
  const [block] = added;
  state.castCells.push(`${block.x},${block.y},${block.z}`);
  saveState(state);
  console.warn("MUSHROOM_CLIENT_PORTAL_CAST_CELL " + JSON.stringify({
    cell: block, count: state.castCells.length, singleBucket: inventory.singleBucket,
  }));
  castItemUsed = undefined;
}

function approachesClear(dimension, { x, y, z }) {
  return [-1, 1].every(dx => [0, 1].every(dz => [1, 2].every(dy =>
    blockAt(dimension, { x: x + dx, y: y + dy, z: z + dz })?.isAir)));
}

function observeDryCauseway(player, dog, state) {
  const { x, z } = state.portal;
  const onCauseway = entity => entity.location.x >= x - 12 && entity.location.x < x - 7;
  if (state.leftDryPath || !onCauseway(player) || !dryFooting(player)
      || !onCauseway(dog) || Math.abs(dog.location.z - z) > 5
      || dog.location.y >= state.portalLanding.y - 0.25) return;
  state.leftDryPath = true;
  saveState(state);
  console.warn("MUSHROOM_CLIENT_PORTAL_DRY_PATH_FAILED " + JSON.stringify({
    dog: dog.id, tick: system.currentTick, playerPosition: player.location, dogPosition: dog.location,
    dogInWater: dog.isInWater,
  }));
}

system.runInterval(() => {
  const players = world.getAllPlayers();
  if (players.length !== 1) return;
  const [player] = players;
  if (player.getGameMode() !== GameMode.Survival) return;
  const state = readState();
  if (!state.phase) {
    if (!staging) {
      staging = true;
      stageClientPortalWorld(player).catch(err => console.warn("MUSHROOM_TEST_FAIL " + err));
    }
    return;
  }
  if (player.id !== state.owner || !state.portal) return;
  const dog = world.getEntity(state.dog);
  const health = dog?.getComponent("minecraft:health");
  if (!dog?.isValid || !(health?.currentValue > 0)
      || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== state.owner) return;
  const inventory = inventoryEvidence(player);
  const home = world.getDimension("overworld");
  const nether = world.getDimension("nether");
  const campVerified = castingCamp(dog, state, home);
  const { x, y, z } = state.portal;
  const portalLit = blockAt(home, { x, y: y + 1, z })?.typeId === "minecraft:portal";
  if (player.dimension.id === home.id) {
    if (dog.dimension.id === home.id) observeDryCauseway(player, dog, state);
    if (campVerified && !state.parkConfirmed) {
      state.parkConfirmed = true;
      saveState(state);
      console.warn("MUSHROOM_CLIENT_PORTAL_CAST_PARKED " + JSON.stringify({
        dog: dog.id, position: dog.location, health: health.currentValue,
      }));
      player.sendMessage("Mushroom QA: Mushroom is parked safely. Cast all ten frame blocks with the one bucket.");
    }
    recordCasting(player, state, inventory, campVerified);
    if (portalLit && !state.ignited && inventory.waterBucket
        && (!CASTING || (state.castCells.length === 10 && approachesClear(home, state.portal)))) {
      state.ignited = true;
      saveState(state);
      console.warn("MUSHROOM_CLIENT_PORTAL_READY " + JSON.stringify({
        dog: dog.id, castCells: state.castCells.length, singleWaterBucket: true,
      }));
    }
  }
  const view = player.getBlockFromViewDirection({ maxDistance: 6, includeLiquidBlocks: true })?.block;
  console.warn("MUSHROOM_CLIENT_PORTAL_STATE " + JSON.stringify({
    tick: system.currentTick, dog: dog.id, position: player.location, rotation: player.getRotation(),
    dimension: player.dimension.id, dogDimension: dog.dimension.id, dogPosition: dog.location,
    playerDry: dryFooting(player), dogDry: dryFooting(dog), playerInWater: player.isInWater, dogInWater: dog.isInWater,
    dogHealth: health.currentValue, castCampReady: Boolean(campVerified), inventory,
    portalLit: portalLit || state.ignited === true,
    aimedAt: view ? { block: view.typeId, location: view.location } : null,
  }));
  const reached = player.dimension.id === nether.id && dog.dimension.id === nether.id
    && dryFooting(player) && dryFooting(dog) && inventory.waterBucket;
  if (reached && (state.phase !== "nether" || rejoin)) {
    const reopened = state.phase === "nether";
    if ((!reopened && state.phase !== "portal-site") || !state.ignited) return;
    const livingDogs = [home, nether].flatMap(dimension => dimension.getEntities({ type: DOG }))
      .filter(candidate => candidate.getComponent("minecraft:is_tamed")?.tamedToPlayerId === state.owner
        && candidate.getComponent("minecraft:health")?.currentValue > 0);
    if (livingDogs.length !== 1 || livingDogs[0].id !== dog.id) return;
    state.phase = "nether";
    saveState(state);
    rejoin = false;
    const marker = reopened ? "REOPEN_VERIFIED" : "NETHER_VERIFIED";
    console.warn("MUSHROOM_CLIENT_IRON_PORTAL_" + marker + " " + JSON.stringify({
      dog: dog.id, owner: state.owner, health: health.currentValue, position: player.location,
      dogPosition: dog.location, dimension: nether.id, playerDry: true, dogDry: true,
      inventory, castCells: state.castCells.length,
      campaign_progress: { stage: "expedition", phase: "nether", firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true },
    }));
    player.sendMessage("Mushroom QA: NETHER " + (reopened ? "REOPEN" : "CROSSING") + " VERIFIED");
  } else if (state.phase === "filled-bucket"
      && player.dimension.id === home.id && dog.dimension.id === home.id
      && Math.hypot(player.location.x - state.portalLanding.x, player.location.z - state.portalLanding.z) <= 2.5
      && Math.hypot(dog.location.x - player.location.x, dog.location.z - player.location.z) <= 6
      && dryFooting(player) && dryFooting(dog) && inventory.waterBucket) {
    state.phase = "portal-site";
    saveState(state);
    console.warn("MUSHROOM_CLIENT_IRON_PORTAL_SITE_VERIFIED " + JSON.stringify({
      dog: dog.id,
      campaign_progress: { stage: "expedition", phase: "portal-site", firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true },
    }));
    player.sendMessage("Mushroom QA: PORTAL SITE VERIFIED");
  }
}, 10);

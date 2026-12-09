import { BlockVolume, ItemStack, system, world } from "@minecraft/server";

const CASE = typeof SWITCH_COMPANION_CASE === "undefined" ? "stay" : SWITCH_COMPANION_CASE;
const SEED = typeof SWITCH_COMPANION_SEED === "undefined" ? 0 : SWITCH_COMPANION_SEED;
const PREFIX = "mushroom_yorkie:";
const Y = 105;
const FEEDS = CASE === "feed" || CASE === "rescue";
const STARTING_HEALTH = 5 + SEED % 4;
let staging = false;
let ownerId;
let dogId;
let suppliesId;
let rescueExit;
let interactions = 0;
let setupStep = "starting";

async function stage(player) {
  const dimension = player.dimension;
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z);
  const from = { x: x - 10, y: Y - 1, z: z - 5 };
  const to = { x: x + 13, y: Y + 3, z: z + 5 };
  setupStep = "loading deck";
  await world.tickingAreaManager.createTickingArea("switch_companion", { dimension, from, to });
  setupStep = "building deck";
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:air");
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: Y - 1 }), "minecraft:grass_block");
  if (FEEDS) {
    // Keep Mushroom in reach while the retail client finishes loading.
    for (const side of [-1, 1]) {
      dimension.fillBlocks(new BlockVolume({ x: x, y: Y, z: z + side },
        { x: x + 3, y: Y, z: z + side }), "minecraft:oak_fence");
    }
    dimension.setBlockType({ x: x + 3, y: Y, z }, "minecraft:oak_fence");
    const exit = (CASE === "rescue" ? [-1, 0, 1] : [0]).map(offset => ({ x: x - 1, y: Y, z: z + offset }));
    for (const block of exit) dimension.setBlockType(block, "minecraft:oak_fence");
    if (CASE === "rescue") rescueExit = exit;
  }
  if (CASE === "rescue") {
    dimension.fillBlocks(new BlockVolume({ x: x - 8, y: Y - 1, z: z - 1 },
      { x: x - 2, y: Y - 1, z: z + 1 }), "minecraft:packed_ice");
    dimension.fillBlocks(new BlockVolume({ x: x - 8, y: Y - 1, z: z + 2 },
      { x: x - 2, y: Y - 1, z: z + 5 }), "minecraft:air");
    dimension.fillBlocks(new BlockVolume({ x: x - 8, y: Y, z: z - 2 },
      { x: x - 2, y: Y + 1, z: z - 2 }), "minecraft:snow");
    const supplies = new ItemStack("minecraft:bread", 1);
    supplies.nameTag = "Lost camp supplies";
    suppliesId = dimension.spawnItem(supplies, { x: x - 8.5, y: Y, z: z + 0.5 }).id;
  }
  player.teleport({ x: x + 0.5, y: Y, z: z + 0.5 }, { rotation: { x: 30, y: -90 } });
  setupStep = "spawning dog";
  const dog = dimension.spawnEntity(PREFIX + "mushroom_yorkie", { x: x + 2.5, y: Y, z: z + 0.5 });
  await system.waitTicks(5);
  setupStep = "taming dog";
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Could not tame the fixture dog");
  dog.nameTag = "Mushroom";
  setupStep = "staging inventory";
  const inventory = player.getComponent("minecraft:inventory").container;
  inventory.clearAll();
  player.selectedSlotIndex = 0;
  if (FEEDS) {
    dog.getComponent("minecraft:health").setCurrentValue(STARTING_HEALTH);
    inventory.setItem(0, new ItemStack("minecraft:cooked_beef", CASE === "rescue" ? 2 : 3));
    if (CASE === "rescue") {
      inventory.setItem(1, new ItemStack(SEED % 2 ? "minecraft:lead" : "minecraft:torch", 1));
    }
  }
  setupStep = "aiming at the dog";
  const head = player.getHeadLocation();
  const target = dog.location;
  const horizontal = Math.hypot(target.x - head.x, target.z - head.z);
  player.teleport(player.location, { rotation: {
    x: Math.atan2(head.y - target.y - 0.22, horizontal) * 180 / Math.PI,
    y: Math.atan2(head.x - target.x, target.z - head.z) * 180 / Math.PI,
  } });
  ownerId = player.id;
  dogId = dog.id;
  player.sendMessage(CASE === "rescue" ? "Mushroom QA: Heal Mushroom, then collect the food at the end of the icy ledge."
    : CASE === "feed" ? "Mushroom QA: Give Mushroom one piece of beef."
    : "Mushroom QA: Ask Mushroom to stay, walk away, then come back and release him.");
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.gameRules.showCoordinates = true;
  world.setTimeOfDay(2100);
  console.warn("MUSHROOM_SWITCH_COMPANION_READY " + CASE);
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn || staging) return;
  staging = true;
  stage(player).catch(error => console.warn("MUSHROOM_SWITCH_COMPANION_SETUP_ERROR " + setupStep + ": " + error + (error.stack ? "\n" + error.stack : "")));
});

world.afterEvents.playerInteractWithEntity.subscribe(({ player, target }) => {
  if (player.id === ownerId && target.id === dogId) interactions++;
});

system.runInterval(() => {
  if (!ownerId || !dogId) return;
  const owner = world.getEntity(ownerId);
  const dog = world.getEntity(dogId);
  if (!owner?.isValid) return;
  if (!dog?.isValid) {
    console.warn("MUSHROOM_SWITCH_COMPANION_STATE " + JSON.stringify({
      tick: system.currentTick, scenario: CASE, seed: SEED, owner: owner.id, dog: null, dogHealth: 0,
    }));
    return;
  }
  const bag = owner.getComponent("minecraft:inventory").container;
  const held = bag.getItem(owner.selectedSlotIndex);
  let supplies = false;
  if (CASE === "rescue") {
    for (let i = 0; i < bag.size; i++) {
      if (bag.getItem(i)?.nameTag === "Lost camp supplies") {
        supplies = true;
        break;
      }
    }
  }
  const health = dog.getComponent("minecraft:health");
  if (rescueExit && interactions > 0 && held?.typeId === "minecraft:cooked_beef" && held.amount === 1
      && health.currentValue === STARTING_HEALTH + 4) {
    // Open the original ledge route only after the player actually feeds Mushroom.
    for (const block of rescueExit) owner.dimension.setBlockType(block, "minecraft:air");
    rescueExit = undefined;
  }
  const droppedSupplies = suppliesId && world.getEntity(suppliesId);
  console.warn("MUSHROOM_SWITCH_COMPANION_STATE " + JSON.stringify({
    tick: system.currentTick, scenario: CASE, seed: SEED, owner: owner.id, dog: dog.id,
    position: owner.location, head: owner.getHeadLocation(), rotation: owner.getRotation(), dogPosition: dog.location,
    aim: owner.getEntitiesFromViewDirection({ maxDistance: 3 })[0]?.entity.id ?? null,
    food: held?.typeId === "minecraft:cooked_beef" ? held.amount : 0,
    held: held?.typeId ?? null, dogHealth: health.currentValue, maxHealth: health.effectiveMax,
    sitting: dog.getProperty(PREFIX + "ordered_sit"), interactions, supplies,
    suppliesPosition: droppedSupplies?.isValid ? droppedSupplies.location : null,
    rescueExitOpen: CASE === "rescue" && !rescueExit,
  }));
}, 5);

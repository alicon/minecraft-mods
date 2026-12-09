import { BlockVolume, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const STATE_KEY = "mushroomqa:switch_expedition_state";
// Replaced by prepare-switch-expedition-checkpoint.py at install time:
const TARGET_MILESTONE = typeof SWITCH_TARGET_MILESTONE === "string" ? SWITCH_TARGET_MILESTONE : "iron-pickaxe";

function readState() {
  const raw = world.getDynamicProperty(STATE_KEY);
  return typeof raw === "string" ? JSON.parse(raw) : null;
}

function saveState(state) {
  world.setDynamicProperty(STATE_KEY, JSON.stringify(state));
}

function campaignSummary(phase, hasPickaxe, hasBucket) {
  if (phase === "portal-site" || phase === "nether") {
    return { stage: "expedition", phase, firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true };
  }
  return {
    stage: "expedition",
    phase: phase === "stone" ? "stone" : "iron",
    firstIronHome: phase !== "stone",
    earnedIronPickaxe: Boolean(hasPickaxe),
    hasWaterBucket: Boolean(hasBucket),
  };
}

async function stageSwitchCheckpoint(player) {
  const dim = world.getDimension("overworld");
  const base = { x: Math.floor(player.location.x), y: 84, z: Math.floor(player.location.z) };
  const from = { x: base.x - 8, y: base.y - 1, z: base.z - 8 };
  const to = { x: base.x + 24, y: base.y + 6, z: base.z + 8 };
  await world.tickingAreaManager.createTickingArea("switch_expedition", { dimension: dim, from, to });

  dim.fillBlocks(new BlockVolume(from, { ...to, y: base.y - 1 }), "minecraft:grass_block");
  dim.fillBlocks(new BlockVolume({ ...from, y: base.y }, to), "minecraft:air");
  // Safe camp workbench & furnace
  dim.setBlockType({ x: base.x + 2, y: base.y, z: base.z - 2 }, "minecraft:crafting_table");
  dim.setBlockType({ x: base.x + 3, y: base.y, z: base.z - 2 }, "minecraft:furnace");
  // Shallow 2-wide dry bridge across water toward a repairable ruined portal
  dim.fillBlocks(new BlockVolume({ x: base.x + 8, y: base.y - 1, z: base.z - 6 }, { x: base.x + 11, y: base.y - 1, z: base.z + 6 }), "minecraft:water");
  dim.fillBlocks(new BlockVolume({ x: base.x + 8, y: base.y - 1, z: base.z - 1 }, { x: base.x + 11, y: base.y - 1, z: base.z }), "minecraft:cobblestone");
  dim.fillBlocks(new BlockVolume({ x: base.x + 18, y: base.y - 1, z: base.z - 1 }, { x: base.x + 18, y: base.y + 3, z: base.z + 2 }), "minecraft:obsidian");
  dim.fillBlocks(new BlockVolume({ x: base.x + 18, y: base.y, z: base.z }, { x: base.x + 18, y: base.y + 2, z: base.z + 1 }), "minecraft:air");

  const spawn = { x: base.x + 0.5, y: base.y, z: base.z + 0.5 };
  player.teleport(spawn, { dimension: dim, rotation: { x: 8, y: -90 } });
  player.setSpawnPoint({ ...spawn, dimension: dim });

  const dog = dim.spawnEntity(DOG, { x: base.x - 1.5, y: base.y, z: base.z + 0.5 });
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Could not tame Switch checkpoint dog");
  dog.nameTag = "Mushroom";

  const inv = player.getComponent("minecraft:inventory").container;
  inv.setItem(0, new ItemStack("mushroom_yorkie:field_guide", 1));
  inv.setItem(1, new ItemStack("minecraft:cooked_beef", 8));
  inv.setItem(2, new ItemStack("minecraft:cobblestone", 32));
  if (TARGET_MILESTONE === "stone") {
    inv.setItem(3, new ItemStack("minecraft:stone_pickaxe", 1));
    inv.setItem(4, new ItemStack("minecraft:raw_iron", 6));
    inv.setItem(5, new ItemStack("minecraft:coal", 4));
  } else {
    inv.setItem(3, new ItemStack("minecraft:iron_pickaxe", 1));
    inv.setItem(4, new ItemStack("minecraft:shield", 1));
    inv.setItem(5, new ItemStack("mushroom_yorkie:camp_mat", 1));
    inv.setItem(6, new ItemStack(TARGET_MILESTONE === "iron-pickaxe" ? "minecraft:bucket" : "minecraft:water_bucket", 1));
    inv.setItem(7, new ItemStack("minecraft:flint_and_steel", 1));
  }

  const state = {
    owner: player.id,
    dog: dog.id,
    initialMilestone: TARGET_MILESTONE,
    currentMilestone: TARGET_MILESTONE,
    portalLanding: { x: base.x + 15, y: base.y, z: base.z },
  };
  saveState(state);
  console.warn("MUSHROOM_SWITCH_EXPEDITION_STAGED " + JSON.stringify(state));
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.showCoordinates = true;
  world.setTimeOfDay(1500);
  console.warn("MUSHROOM_SWITCH_EXPEDITION_READY " + TARGET_MILESTONE);
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn || readState()) return;
  stageSwitchCheckpoint(player).catch(error => console.warn("MUSHROOM_SWITCH_EXPEDITION_ERROR " + error));
});

system.runInterval(() => {
  const state = readState();
  if (!state) return;
  const player = world.getEntity(state.owner);
  const dog = world.getEntity(state.dog);
  if (!player?.isValid || !dog?.isValid) return;
  const inv = player.getComponent("minecraft:inventory")?.container;
  let hasPickaxe = false;
  let hasWaterBucket = false;
  if (inv) {
    for (let slot = 0; slot < inv.size; slot++) {
      const id = inv.getItem(slot)?.typeId;
      if (id === "minecraft:iron_pickaxe") hasPickaxe = true;
      if (id === "minecraft:water_bucket") hasWaterBucket = true;
    }
  }
  if (player.dimension.id === "minecraft:nether" && dog.dimension.id === "minecraft:nether") {
    state.currentMilestone = "nether";
  } else if (hasWaterBucket
      && Math.hypot(player.location.x - state.portalLanding.x, player.location.z - state.portalLanding.z) <= 3
      && Math.hypot(dog.location.x - player.location.x, dog.location.z - player.location.z) <= 6
      && !dog.isInWater) {
    state.currentMilestone = "portal-site";
  } else if (hasWaterBucket && hasPickaxe && state.currentMilestone !== "portal-site" && state.currentMilestone !== "nether") {
    state.currentMilestone = "filled-bucket";
  } else if (hasPickaxe && state.currentMilestone === "stone") {
    state.currentMilestone = "iron-pickaxe";
  }
  saveState(state);
  const restored = campaignSummary(
    state.initialMilestone,
    state.initialMilestone !== "stone",
    state.initialMilestone === "filled-bucket" || state.initialMilestone === "portal-site",
  );
  const current = campaignSummary(state.currentMilestone, hasPickaxe, hasWaterBucket);
  console.warn("MUSHROOM_SWITCH_EXPEDITION_STATE " + JSON.stringify({
    tick: system.currentTick,
    player: player.name,
    position: player.location,
    dimension: player.dimension.id,
    timeOfDay: world.getTimeOfDay(),
    dog: {
      id: dog.id,
      position: dog.location,
      inWater: dog.isInWater,
      health: dog.getComponent("minecraft:health")?.currentValue ?? 0,
    },
    campaign_progress: {
      mode: "restore",
      restored,
      saved: [current],
    },
  }));
}, 20);

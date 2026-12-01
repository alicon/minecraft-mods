import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const STATE = "qa_client_iron_portal";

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

  // Unlit ruined portal missing 1 obsidian at top-left
  home.fillBlocks(new BlockVolume({ x: x + 17, y: floor, z: z - 1 }, { x: x + 17, y: floor + 4, z: z + 2 }), "minecraft:obsidian");
  home.fillBlocks(new BlockVolume({ x: x + 17, y: floor + 1, z }, { x: x + 17, y: floor + 3, z: z + 1 }), "minecraft:air");
  home.setBlockType({ x: x + 17, y: floor + 4, z }, "minecraft:air");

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
  inv.setItem(2, new ItemStack("minecraft:obsidian", 2));
  inv.setItem(3, new ItemStack("minecraft:flint_and_steel", 1));
  inv.setItem(4, new ItemStack("minecraft:shield", 1));
  inv.setItem(5, new ItemStack("mushroom_yorkie:camp_mat", 1));
  inv.setItem(6, new ItemStack("mushroom_yorkie:field_guide", 1));

  const state = {
    owner: player.id,
    dog: dog.id,
    portalLanding: { x: x + 14, y: floor + 1, z },
    phase: "filled-bucket",
  };
  saveState(state);
  console.warn("MUSHROOM_CLIENT_IRON_PORTAL_START " + JSON.stringify(state));
  player.sendMessage("Mushroom QA: Cross the two-wide causeway with Mushroom, repair and light the portal, and enter.");
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.setTimeOfDay(2000);
  console.warn("MUSHROOM_CLIENT_IRON_PORTAL_WORLD_READY");
});

system.runInterval(() => {
  const players = world.getAllPlayers();
  if (players.length !== 1) return;
  const [player] = players;
  if (player.getGameMode() !== GameMode.Survival) return;
  const state = readState();
  if (!state.phase) {
    stageClientPortalWorld(player).catch(err => console.warn("MUSHROOM_TEST_FAIL " + err));
    return;
  }
  const dog = world.getEntity(state.dog);
  if (!dog?.isValid) return;
  if (player.dimension.id === "minecraft:nether" && dog.dimension.id === "minecraft:nether" && state.phase !== "nether") {
    state.phase = "nether";
    saveState(state);
    console.warn("MUSHROOM_CLIENT_IRON_PORTAL_NETHER_VERIFIED " + JSON.stringify({
      dog: dog.id,
      campaign_progress: { stage: "expedition", phase: "nether", firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true },
    }));
    player.sendMessage("Mushroom QA: IRON TO NETHER CROSSING VERIFIED");
  } else if (state.phase === "filled-bucket"
      && Math.hypot(player.location.x - state.portalLanding.x, player.location.z - state.portalLanding.z) <= 2.5
      && Math.hypot(dog.location.x - player.location.x, dog.location.z - player.location.z) <= 6
      && !dog.isInWater) {
    state.phase = "portal-site";
    saveState(state);
    console.warn("MUSHROOM_CLIENT_IRON_PORTAL_SITE_VERIFIED " + JSON.stringify({
      dog: dog.id,
      campaign_progress: { stage: "expedition", phase: "portal-site", firstIronHome: true, earnedIronPickaxe: true, hasWaterBucket: true },
    }));
    player.sendMessage("Mushroom QA: PORTAL SITE VERIFIED");
  }
}, 10);

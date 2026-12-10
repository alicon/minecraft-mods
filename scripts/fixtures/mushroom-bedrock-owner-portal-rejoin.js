import { BlockPermutation, BlockVolume, system, world } from "@minecraft/server";

const OWNER = "PicklesBot";
const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const STAY = "mushroom_yorkie:ordered_sit";
const JOURNEY = "mushroom_qa:portal_owner_rejoin";
let home;
let nether;

async function waitFor(condition, description, ticks) {
  for (let tick = 0; tick < ticks; tick += 2) {
    if (condition()) return;
    await system.waitTicks(2);
  }
  throw new Error(description());
}

async function preparePortal(dimension, x, z) {
  const y = 101;
  const from = { x: x - 5, y: y - 1, z: z - 5 };
  const to = { x: x + 5, y: y + 4, z: z + 5 };
  await world.tickingAreaManager.createTickingArea("owner_portal_" + dimension.id.split(":")[1], { dimension, from, to });
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: y - 1 }), "minecraft:stone");
  dimension.fillBlocks(new BlockVolume({ ...from, y }, to), "minecraft:air");
  dimension.fillBlocks(new BlockVolume({ x: x - 1, y: y - 1, z }, { x: x + 2, y: y + 3, z }), "minecraft:obsidian");
  dimension.fillBlocks(new BlockVolume({ x, y, z }, { x: x + 1, y: y + 2, z }),
    BlockPermutation.resolve("minecraft:portal", { portal_axis: "x" }));
}

function sameDog(owner, id) {
  const owned = [home, nether, world.getDimension("the_end")].flatMap(dimension => dimension.getEntities({ type: YORKIE }))
    .filter(dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner);
  const dog = owned[0];
  if (owned.length !== 1 || dog.id !== id || dog.getComponent("minecraft:health").currentValue !== 20) {
    throw new Error(`Expected one full-health original dog for the owner; saw ${owned.map(candidate => candidate.id).join()}`);
  }
  return dog;
}

function evidence(player, dog) {
  const distance = Math.hypot(player.location.x - dog.location.x, player.location.y - dog.location.y,
    player.location.z - dog.location.z);
  return { ownerId: player.id, dogId: dog.id, ownerDimension: player.dimension.id,
    dogDimension: dog.dimension.id, sitting: dog.getProperty(STAY), distance,
    health: dog.getComponent("minecraft:health").currentValue };
}

async function firstCrossing(player) {
  const start = player.location;
  const dog = home.spawnEntity(YORKIE, { ...start, x: start.x + 1.5 });
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("The real client could not own the fixture dog");
  await waitFor(() => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id,
    () => "The dog did not record the real owner's identity", 50);
  sameDog(player.id, dog.id);
  await waitFor(() => player.dimension.id === nether.id || home.getBlock(player.location)?.typeId === "minecraft:portal",
    () => "Forward input did not reach the portal from " + JSON.stringify(start) + " to " + JSON.stringify(player.location), 120);
  await waitFor(() => player.dimension.id === nether.id,
    () => "The real client did not cross the native Nether portal at " + JSON.stringify(player.location), 260);
  await waitFor(() => {
    const original = world.getEntity(dog.id);
    return original?.dimension.id === nether.id && evidence(player, original).distance <= 4.5;
  }, () => "The native portal crossing did not bring the following dog near the owner", 160);
  const original = sameDog(player.id, dog.id);
  const result = evidence(player, original);
  if (result.sitting) throw new Error("The portal changed the dog's follow order");
  player.setDynamicProperty(JOURNEY, original.id);
  world.setDynamicProperty(JOURNEY, JSON.stringify(result));
  console.warn("MUSHROOM_OWNER_PORTAL " + JSON.stringify(result));
}

async function onRejoin(player, saved) {
  const before = JSON.parse(saved);
  const persistedDog = player.getDynamicProperty(JOURNEY);
  if (player.id !== before.ownerId || persistedDog !== before.dogId) {
    throw new Error("The reconnect changed player identity or saved player data " + JSON.stringify({
      expectedOwner: before.ownerId, actualOwner: player.id, expectedDog: before.dogId,
      savedPlayerDog: persistedDog ?? null, actualDimension: player.dimension.id,
    }));
  }
  await waitFor(() => world.getEntity(before.dogId)?.isValid, () => "The rejoined owner never loaded the original dog", 120);
  const dog = sameDog(player.id, before.dogId);
  const result = evidence(player, dog);
  if (result.ownerDimension !== nether.id || result.dogDimension !== nether.id || result.sitting || result.distance > 4.5) {
    throw new Error("Rejoin changed the saved owner dimension or the dog's follow state");
  }
  console.warn("MUSHROOM_OWNER_REJOIN " + JSON.stringify(result));
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    home = world.getDimension("overworld");
    nether = world.getDimension("nether");
    world.gameRules.doMobSpawning = false;
    const saved = world.getDynamicProperty(JOURNEY);
    if (!saved) {
      await preparePortal(home, 64, 64);
      await preparePortal(nether, 8, 8);
      world.gameRules.spawnRadius = 0;
      world.setDefaultSpawnLocation({ x: 64, y: 101, z: 61 });
    }
    world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
      if (!initialSpawn || player.name !== OWNER) return;
      system.run(async () => {
        try {
          if (saved) await onRejoin(player, saved);
          else await firstCrossing(player);
        } catch (error) {
          console.warn("MUSHROOM_TEST_FAIL " + String(error));
        }
      });
    });
    console.warn("MUSHROOM_OWNER_READY");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

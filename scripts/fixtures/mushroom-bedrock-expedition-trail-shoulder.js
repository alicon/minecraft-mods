import { BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const HOME = "mushroom_yorkie:home_goal";
const at = (x, z, y = 231) => ({ x: x + 240, y, z: z + 32 });
const START = at(4.5, 8.5);
const EDGE = at(6, 8.5);

async function waitFor(dog, condition, message, ticks) {
  for (let elapsed = 0; elapsed < ticks; elapsed += 2) {
    if (condition()) return;
    await system.waitTicks(2);
  }
  throw new Error(message + ": " + JSON.stringify({
    position: dog.location,
    velocity: dog.getVelocity(),
    home: dog.getProperty(HOME),
  }));
}

async function verifyNearbyWaterEdge(fill, dog, owner) {
  fill(6, 8, 9, 9);
  fill(6, 10, 9, 11, "minecraft:water");
  dog.teleport(at(7.5, 9.52));
  owner.teleport(at(7.5, 8.55));
  await system.waitTicks(4);
  dog.applyImpulse({ x: 0, y: 0, z: 0.23 });
  await waitFor(dog, () => dog.getProperty(HOME) === "trail",
    "Mushroom did not brake beside water while the owner was nearby on the two-wide bridge", 16);
  for (let tick = 0; tick < 20; tick++) {
    if (dog.location.z >= at(0, 10).z || dog.location.y < START.y || dog.isInWater) {
      throw new Error("Mushroom left the dry bridge beside his nearby owner: " + JSON.stringify(dog.location));
    }
    await system.waitTicks(1);
  }
  console.warn("MUSHROOM_EXPEDITION_NEARBY_WATER_EDGE_PASS " + dog.id);
  // Match the grounded edge position observed on the retail Switch.
  dog.teleport(at(7.72, 10.08));
  owner.teleport(at(11.5, 8.55));
  await waitFor(dog, () => dog.location.z < at(0, 10).z && dog.location.x >= at(9.5, 8.5).x
    && dog.location.y >= START.y && !dog.isInWater,
    "Mushroom did not step back onto the deck and continue to the far bank", 120);
  console.warn("MUSHROOM_EXPEDITION_WATER_EDGE_RESUME_PASS " + dog.id);
}

async function verifyWestboundEntrance(fill, dog, owner) {
  fill(6, 3, 9, 13, "minecraft:water");
  fill(6, 8, 9, 9);
  // Reopen the dry trail hold at the off-axis east-bank footing captured on Switch.
  dog.teleport(at(10.93, 5.9));
  owner.teleport(at(4.02, 8.5));
  dog.triggerEvent("mushroom_yorkie:home_trail");
  for (let tick = 0; tick < 180; tick++) {
    if (dog.location.y < START.y - 0.02 || dog.isInWater) {
      throw new Error("Mushroom left the dry westbound route: " + JSON.stringify(dog.location));
    }
    if (dog.location.x < at(6, 0).x) {
      console.warn("MUSHROOM_EXPEDITION_WESTBOUND_ENTRANCE_PASS " + dog.id);
      return;
    }
    await system.waitTicks(1);
  }
  throw new Error("Mushroom stayed on the wrong bank beside the westbound entrance: " + JSON.stringify({
    position: dog.location, home: dog.getProperty(HOME),
  }));
}

async function verifyIceLedge(fill, dog, owner) {
  fill(6, 3, 9, 13, "minecraft:air");
  fill(6, 8, 8, 9, "minecraft:packed_ice");
  owner.teleport(at(4.15, 8.46));
  // Match the off-axis westbound approach observed in the Switch rescue.
  dog.teleport(at(10.41, 10.20));
  dog.triggerEvent("mushroom_yorkie:home_idle");
  await system.waitTicks(4);
  dog.applyImpulse({ x: -0.18, y: 0, z: 0 });
  await waitFor(dog, () => dog.getProperty(HOME) === "trail",
    "Mushroom did not brake before the disconnected ice ledge", 30);
  for (let tick = 0; tick < 30; tick++) {
    if (dog.location.x < at(10, 0).x || dog.location.y < START.y - 0.02) {
      throw new Error("Mushroom left the bank before the ice ledge was connected");
    }
    await system.waitTicks(1);
  }
  fill(9, 8, 9, 9, "minecraft:packed_ice");
  for (let tick = 0; tick < 180; tick++) {
    if (dog.location.y < START.y - 0.02 || dog.isInWater) {
      throw new Error("Mushroom left the supported ice ledge");
    }
    if (dog.location.x < at(6, 0).x) {
      console.warn("MUSHROOM_EXPEDITION_ICE_LEDGE_PASS " + dog.id);
      return;
    }
    await system.waitTicks(1);
  }
  throw new Error("Mushroom stayed on the wrong bank beside the connected ice ledge: " + JSON.stringify({
    position: dog.location, home: dog.getProperty(HOME),
  }));
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    await world.tickingAreaManager.createTickingArea("expedition_trail_shoulder_fixture", {
      dimension, from: at(1, 1, 228), to: at(15, 15, 237),
    });
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(1000);
    const fill = (x1, z1, x2, z2, type = "minecraft:stone") => {
      dimension.fillBlocks(new BlockVolume(at(x1, z1, 230), at(x2, z2, 230)), type);
    };
    fill(1, 3, 5, 13);
    fill(10, 3, 15, 13);
    fill(6, 7, 9, 9, "minecraft:air");
    fill(6, 9, 9, 9);
    const owner = spawnSimulatedPlayer({ dimension, ...START, z: START.z - 2 }, "TrailShoulderOwner", GameMode.Survival);
    const dog = dimension.spawnEntity(YORKIE, START);
    const id = dog.id;
    await system.waitTicks(4);
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Fixture dog did not tame");
    dog.teleport(at(5.36, 8.5));
    owner.teleport(START);
    await system.waitTicks(4);
    owner.teleport(at(11.5, 8.5));
    dog.applyImpulse({ x: 0.22, y: 0, z: 0 });
    await waitFor(dog, () => dog.getProperty(HOME) === "trail",
      "Mushroom did not brake before the unsupported trail beside a solid shoulder", 16);
    if (dog.location.x >= EDGE.x || dog.location.y < EDGE.y) {
      throw new Error("Mushroom left the bank beside the shoulder");
    }
    fill(6, 8, 9, 8);
    await waitFor(dog, () => dog.getProperty(HOME) === "idle" && dog.location.x >= at(9.5, 8.5).x,
      "Mushroom did not take the supported trail after the drop was filled", 120);
    await verifyNearbyWaterEdge(fill, dog, owner);
    await verifyWestboundEntrance(fill, dog, owner);
    await verifyIceLedge(fill, dog, owner);
    if (dog.id !== id || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id
      || dog.getComponent("minecraft:health")?.currentValue <= 0) {
      throw new Error("The original living dog or owner record changed on the trail");
    }
    console.warn("MUSHROOM_EXPEDITION_TRAIL_SHOULDER_PASS " + id);
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

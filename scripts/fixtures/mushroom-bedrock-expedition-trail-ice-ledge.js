import { BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const HOME = "mushroom_yorkie:home_goal";
const point = (x, z, y = 231) => ({ x: x + 240, y, z: z + 64 });
// Match the observed bank, dog position, and player position from the rescue run.
const observedDog = point(14.4, 270.3);
const observedPlayer = point(6.74, 269.43);

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    await world.tickingAreaManager.createTickingArea("ledge_follow", {
      dimension, from: point(5, 263, 227), to: point(28, 273, 237),
    });
    const fill = (x1, z1, x2, z2, type, y1 = 230, y2 = y1) => dimension.fillBlocks(
      new BlockVolume(point(x1, z1, y1), point(x2, z2, y2)), type);
    fill(5, 263, 28, 273, "minecraft:air", 227, 234);
    fill(5, 263, 28, 273, "minecraft:grass_block");
    fill(7, 267, 12, 269, "minecraft:packed_ice");
    fill(13, 267, 13, 269, "minecraft:air");
    fill(7, 270, 13, 273, "minecraft:air");
    fill(7, 266, 13, 266, "minecraft:snow", 231, 232);
    fill(15, 267, 18, 267, "minecraft:oak_fence", 231);
    fill(15, 269, 18, 269, "minecraft:oak_fence", 231);
    dimension.setBlockType(point(18, 268), "minecraft:oak_fence");
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(2100);
    const owner = spawnSimulatedPlayer({ dimension, ...point(15.5, 268.5) }, "LedgeOwner", GameMode.Survival);
    const dog = dimension.spawnEntity(DOG, observedDog);
    await system.waitTicks(5);
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Could not tame original dog");
    dog.getComponent("minecraft:health").setCurrentValue(11);
    dog.teleport(observedDog);
    owner.teleport(observedPlayer);
    const original = dog.id;
    for (let tick = 0; tick < 30; tick++) {
      await system.waitTicks(1);
      if (dog.location.x < point(14, 270).x || dog.location.y < 230.98) {
        throw new Error("Mushroom left the bank before the ice ledge was connected: " + JSON.stringify(dog.location));
      }
    }
    console.warn("MUSHROOM_ICE_LEDGE_BANK_HELD " + JSON.stringify({ dog: original, location: dog.location }));
    fill(13, 267, 13, 269, "minecraft:packed_ice");
    for (let tick = 0; tick < 280; tick++) {
      await system.waitTicks(1);
      const location = dog.location;
      if (dog.id !== original || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id
          || dog.getComponent("minecraft:health").currentValue !== 11 || location.y < 230.98 || dog.isInWater) {
        throw new Error("Dog left the safe ledge: " + JSON.stringify({ location, tick }));
      }
      const distance = Math.hypot(location.x - observedPlayer.x, location.z - observedPlayer.z);
      if (distance < 4.5) {
        console.warn("MUSHROOM_ICE_LEDGE_FOLLOW_PASS " + JSON.stringify({ dog: original, location, distance, tick }));
        return;
      }
      if (tick % 40 === 0) console.warn("MUSHROOM_ICE_LEDGE_TRACE "
        + JSON.stringify({ tick, location, ground: dog.isOnGround, velocity: dog.getVelocity(), home: dog.getProperty(HOME) }));
    }
    throw new Error("Original Mushroom did not cross the open rescue ledge: " + JSON.stringify(dog.location));
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

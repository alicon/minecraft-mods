import { BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const HOME = "mushroom_yorkie:home_goal";
const point = (x, z, y = 231) => ({ x: x + 240, y, z: z + 64 });

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    await world.tickingAreaManager.createTickingArea("eastbound_water_edge", {
      dimension, from: point(1, 1, 228), to: point(17, 16, 237),
    });
    const fill = (x1, z1, x2, z2, type) => dimension.fillBlocks(
      new BlockVolume(point(x1, z1, 230), point(x2, z2, 230)), type);
    dimension.fillBlocks(new BlockVolume(point(1, 1), point(17, 16, 234)), "minecraft:air");
    fill(1, 3, 6, 13, "minecraft:stone");
    fill(7, 3, 11, 13, "minecraft:water");
    fill(7, 8, 11, 9, "minecraft:stone");
    fill(12, 3, 16, 13, "minecraft:stone");
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(1000);
    const owner = spawnSimulatedPlayer({ dimension, ...point(10.5, 9.5) }, "EastboundOwner", GameMode.Survival);
    const dog = dimension.spawnEntity(DOG, point(5.5, 9.5));
    await system.waitTicks(5);
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Dog did not tame");
    const originalDog = dog.id;
    // At running speed the center crosses the water one tick before the paws lose the bank.
    // Start on consecutive tick phases so a skipped check cannot hide the slip (#181).
    const running = { position: point(6.930, 10.376), velocity: { x: .30, y: 0, z: .10 } };
    for (const trial of [
      { position: point(6.898, 10.376), velocity: { x: .22, y: 0, z: .06 } },
      { position: point(6.930, 10.376), velocity: { x: .20, y: 0, z: .10 } },
      { position: point(6.975, 10.376), velocity: { x: .20, y: 0, z: .15 } },
      running, { ...running, settle: 5 },
    ]) {
      dog.teleport(trial.position);
      dog.triggerEvent("mushroom_yorkie:home_idle");
      await system.waitTicks(trial.settle ?? 4);
      if (!dog.isOnGround || dog.isInWater) throw new Error("Failed to stage dry and grounded west-bank dog");
      const history = [];
      dog.applyImpulse(trial.velocity);
      for (let i = 0; i < 40; i++) {
        await system.waitTicks(1);
        history.push({ tick: i, at: dog.location, ground: dog.isOnGround, home: dog.getProperty(HOME), velocity: dog.getVelocity() });
        if (dog.isInWater || dog.location.y < 230.98) {
          console.warn("MUSHROOM_EASTBOUND_TRACE " + JSON.stringify(history.slice(-5)));
          throw new Error("Dry eastbound approach entered the water: " + JSON.stringify(trial));
        }
      }
      if (dog.id !== originalDog || dog.getComponent("minecraft:health")?.currentValue !== 20) {
        throw new Error("The original dog or its health changed");
      }
    }
    // Even if Mushroom stopped just short of the bank, move beyond his four-block follow radius.
    owner.teleport(point(16.5, 9.5));
    await followAcross(dog, originalDog, owner);

    // The failed #181 world had Mushroom braked on the dry bridge with the owner six blocks ahead.
    // Slide toward the side of the bridge while the next step toward the owner stays dry.
    const entrance = point(7.307, 9.740);
    owner.teleport(point(6.5, 9.5));
    dog.teleport(entrance);
    dog.clearVelocity();
    dog.triggerEvent("mushroom_yorkie:home_idle");
    await system.waitTicks(6);
    dog.teleport(entrance);
    dog.clearVelocity();
    owner.teleport(point(13.5, 9.5));
    dog.applyImpulse({ x: 0.04, y: 0, z: 0.12 });
    await followAcross(dog, originalDog, owner);
    console.warn("MUSHROOM_EASTBOUND_WATER_EDGE_PASS");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

async function followAcross(dog, originalDog, owner) {
  for (let tick = 0; tick < 160; tick++) {
    await system.waitTicks(1);
    if (dog.isInWater || dog.location.y < 230.98 || dog.id !== originalDog
      || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id
      || dog.getComponent("minecraft:health")?.currentValue !== 20) {
      throw new Error("The original dog left the dry route when following to the east bank");
    }
    if (dog.location.x >= point(12.4, 9.5).x) return;
  }
  throw new Error("The original dog did not resume following to the east bank: " + JSON.stringify({
    at: dog.location, home: dog.getProperty(HOME), owner: owner.location,
  }));
}

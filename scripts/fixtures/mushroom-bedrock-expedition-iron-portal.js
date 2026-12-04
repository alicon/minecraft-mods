import { BlockPermutation, BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";

async function until(predicate, reason, ticks = 260) {
  for (let i = 0; i < ticks; i += 2) {
    if (predicate()) return;
    await system.waitTicks(2);
  }
  throw new Error(reason());
}

function buildIronToPortalCourse(home, nether) {
  // Quarry landing (y=97) -> 2-wide stairs up to surface (y=101) -> 2-wide dry causeway over water -> ruined portal
  const min = { x: 48, y: 95, z: 54 };
  const max = { x: 76, y: 106, z: 72 };
  home.fillBlocks(new BlockVolume(min, { ...max, y: 100 }), "minecraft:stone");
  home.fillBlocks(new BlockVolume({ ...min, y: 101 }, max), "minecraft:air");

  // Carve quarry staircase from x=52 (y=97) up to x=56 (y=101), 2 blocks wide (z=63..64)
  for (let step = 0; step <= 4; step++) {
    const sx = 52 + step;
    const sy = 97 + step;
    home.fillBlocks(new BlockVolume({ x: sx, y: sy, z: 63 }, { x: sx, y: 105, z: 64 }), "minecraft:air");
    home.fillBlocks(new BlockVolume({ x: sx, y: sy - 1, z: 63 }, { x: sx, y: sy - 1, z: 64 }), "minecraft:cobblestone");
  }
  // Quarry bottom landing at x=50..51, y=97, z=63..64
  home.fillBlocks(new BlockVolume({ x: 50, y: 97, z: 63 }, { x: 51, y: 105, z: 64 }), "minecraft:air");

  // Lake inlet across x=60..63, z=58..69 at y=100, crossed by a 2-wide cobblestone causeway at z=63..64
  home.fillBlocks(new BlockVolume({ x: 60, y: 100, z: 58 }, { x: 63, y: 100, z: 69 }), "minecraft:water");
  home.fillBlocks(new BlockVolume({ x: 60, y: 100, z: 63 }, { x: 63, y: 100, z: 64 }), "minecraft:cobblestone");

  // Dry portal site at x=69, y=101, z=63..64 (portal frame along z-axis at x=71)
  home.fillBlocks(new BlockVolume({ x: 71, y: 100, z: 62 }, { x: 71, y: 104, z: 65 }), "minecraft:obsidian");
  home.fillBlocks(new BlockVolume({ x: 71, y: 101, z: 63 }, { x: 71, y: 103, z: 64 }), "minecraft:air");

  // Matching Nether arrival platform
  nether.fillBlocks(new BlockVolume({ x: 4, y: 99, z: 4 }, { x: 14, y: 100, z: 14 }), "minecraft:netherrack");
  nether.fillBlocks(new BlockVolume({ x: 4, y: 101, z: 4 }, { x: 14, y: 105, z: 14 }), "minecraft:air");
  nether.fillBlocks(new BlockVolume({ x: 9, y: 100, z: 7 }, { x: 9, y: 104, z: 10 }), "minecraft:obsidian");
  nether.fillBlocks(new BlockVolume({ x: 9, y: 101, z: 8 }, { x: 9, y: 103, z: 9 }),
    BlockPermutation.resolve("minecraft:portal", { portal_axis: "z" }));

  return {
    quarryStart: { x: 50.5, y: 97, z: 63.5 },
    surfaceTop: { x: 57.5, y: 101, z: 63.5 },
    portalLanding: { x: 68.5, y: 101, z: 63.5 },
    portalEntry: { x: 71.5, y: 101, z: 63.5 },
  };
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(2000);
    const home = world.getDimension("overworld");
    const nether = world.getDimension("nether");
    await world.tickingAreaManager.createTickingArea("iron_portal_overworld",
      { dimension: home, from: { x: 48, y: 95, z: 54 }, to: { x: 76, y: 106, z: 72 } });
    await world.tickingAreaManager.createTickingArea("iron_portal_nether",
      { dimension: nether, from: { x: 4, y: 99, z: 4 }, to: { x: 14, y: 105, z: 14 } });

    const course = buildIronToPortalCourse(home, nether);
    const player = spawnSimulatedPlayer({ ...course.quarryStart, dimension: home }, "IronExpedition", GameMode.Survival);
    const dog = home.spawnEntity(YORKIE, { x: 51.5, y: 97, z: 64.2 });
    await system.waitTicks(5);
    if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Could not tame quarry companion");
    const dogId = dog.id;
    const inv = player.getComponent("minecraft:inventory").container;
    inv.setItem(0, new ItemStack("minecraft:iron_pickaxe", 1));
    inv.setItem(1, new ItemStack("minecraft:water_bucket", 1));
    inv.setItem(2, new ItemStack("minecraft:shield", 1));
    inv.setItem(3, new ItemStack("minecraft:flint_and_steel", 1));
    inv.setItem(4, new ItemStack("mushroom_yorkie:camp_mat", 1));

    // 1. Climb quarry stairs to surface
    player.moveToLocation(course.surfaceTop);
    await until(() => Math.hypot(player.location.x - course.surfaceTop.x, player.location.z - course.surfaceTop.z) < 1.2,
      () => "Player did not finish climbing quarry stairs: " + JSON.stringify(player.location));
    player.stopMoving();
    await until(() => {
      const seen = world.getEntity(dogId);
      return seen && seen.location.y >= 100.5 && Math.hypot(seen.location.x - player.location.x, seen.location.z - player.location.z) <= 5;
    }, () => "Mushroom did not ascend the quarry stairs with the player");

    // 2. Cross 2-wide dry causeway over water to dry portal landing
    player.moveToLocation(course.portalLanding);
    await until(() => Math.hypot(player.location.x - course.portalLanding.x, player.location.z - course.portalLanding.z) < 1.2,
      () => "Player did not reach the dry portal landing: " + JSON.stringify(player.location));
    player.stopMoving();
    await until(() => {
      const seen = world.getEntity(dogId);
      const under = seen && home.getBlock({ x: Math.floor(seen.location.x), y: Math.floor(seen.location.y) - 1, z: Math.floor(seen.location.z) });
      return seen && !seen.isInWater && under && under.typeId !== "minecraft:water"
        && Math.hypot(seen.location.x - player.location.x, seen.location.z - player.location.z) <= 5.5;
    }, () => "Mushroom did not stay dry across the causeway to the portal site");

    // 3. Open portal and cross together
    home.fillBlocks(new BlockVolume({ x: 71, y: 101, z: 63 }, { x: 71, y: 103, z: 64 }),
      BlockPermutation.resolve("minecraft:portal", { portal_axis: "z" }));
    console.warn("MUSHROOM_EXPEDITION_IRON_PORTAL_PASS " + dogId);

    player.moveToLocation(course.portalEntry);
    await until(() => player.dimension.id === nether.id,
      () => "Simulated player did not enter the Nether from the staged portal site");
    player.stopMoving();
    await until(() => world.getEntity(dogId)?.dimension.id === nether.id,
      () => "Original Mushroom did not arrive in the Nether after the iron-to-portal route");
    player.disconnect();
    console.warn("MUSHROOM_EXPEDITION_IRON_NETHER_CROSSING_PASS " + dogId);
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

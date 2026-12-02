import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const prepared = "qa_switch_guide_prepared";
const guide = "mushroom_yorkie:field_guide";

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  console.warn("MUSHROOM_SWITCH_GUIDE_WORLD_READY");
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn || player.hasTag(prepared)) return;
  system.run(() => {
    if (!player.isValid || player.hasTag(prepared)) return;
    const dimension = player.dimension;
    const x = Math.floor(player.location.x);
    const z = Math.floor(player.location.z);
    const floor = 220;
    const inventory = player.getComponent("minecraft:inventory")?.container;
    if (!inventory) throw new Error("Switch Field Guide fixture requires a player inventory");
    dimension.fillBlocks(new BlockVolume({ x: x - 3, y: floor, z: z - 3 },
      { x: x + 3, y: floor, z: z + 4 }), "minecraft:grass_block");
    const start = { x: x + 0.5, y: floor + 1, z: z + 0.5 };
    player.teleport(start, { dimension, facingLocation: { ...start, z: z + 3 } });
    player.setGameMode(GameMode.Survival);
    inventory.setItem(0, new ItemStack(guide));
    inventory.setItem(1);
    player.selectedSlotIndex = 0;
    player.addTag(prepared);
  });
});

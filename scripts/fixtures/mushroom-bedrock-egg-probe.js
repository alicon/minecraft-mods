import { BlockVolume, Direction, GameMode, ItemStack, ItemTypes, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const CREATIVE_EGG = `${YORKIE}_spawn_egg`;
const ADOPTION_EGG = "mushroom_yorkie:adoption_tag";
const GUIDE = "mushroom_yorkie:field_guide";

async function useAt(player, floor) {
  player.lookAtBlock(floor);
  await system.waitTicks(2);
  player.useItemInSlotOnBlock(player.selectedSlotIndex, floor, Direction.Up);
  await system.waitTicks(2);
  player.stopUsingItem();
  player.stopInteracting();
}

function inventory(player) {
  return player.getComponent("minecraft:inventory").container;
}

function eggAmount(player, egg) {
  const stack = inventory(player).getItem(player.selectedSlotIndex);
  return stack?.typeId === egg ? stack.amount : 0;
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    world.gameRules.doMobSpawning = false;
    // The sleep-adoption fixture leaves beds on its platform at this height.
    const from = { x: 25, y: 230, z: 25 };
    const to = { x: 39, y: 234, z: 39 };
    await world.tickingAreaManager.createTickingArea("mushroom_egg_test", { dimension, from, to });
    dimension.fillBlocks(new BlockVolume({ ...from, y: from.y + 1 }, to), "minecraft:air");
    dimension.fillBlocks(new BlockVolume(from, { ...to, y: from.y }), "minecraft:grass_block");
    const players = [
      { name: "CreativeEgg", mode: GameMode.Creative, egg: CREATIVE_EGG, z: 28, expectedAmount: 1 },
      { name: "SurvivalEgg", mode: GameMode.Survival, egg: ADOPTION_EGG, z: 34, expectedAmount: 0 },
    ].map(({ name, mode, egg, z, expectedAmount }) => {
      if (!ItemTypes.get(egg)) {
        const packItems = ItemTypes.getAll().filter(({ id }) => id.startsWith("mushroom_yorkie:"));
        throw new Error(`Missing item ${egg}. Registered Mushroom items: ${packItems.map(({ id }) => id).join(", ")}`);
      }
      const player = spawnSimulatedPlayer({ dimension, x: 28.5, y: 231, z: z + 0.5 }, name, mode);
      return { player, egg, floor: { x: 30, y: 230, z }, expectedAmount };
    });
    await system.waitTicks(5);
    const dogs = () => dimension.getEntities({ type: YORKIE, location: from, volume: { x: 14, y: 4, z: 14 } });
    const existingDogIds = new Set(dogs().map((pet) => pet.id));
    const newDogs = () => dogs().filter((pet) => !existingDogIds.has(pet.id));
    const ownedDogs = (player) => newDogs().filter((pet) =>
      pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id);
    for (const { player, egg, floor, expectedAmount } of players) {
      player.setItem(new ItemStack(egg), 0, true);
      await useAt(player, floor);
      const survival = player.getGameMode() === GameMode.Survival;
      if (!survival) {
        await useAt(player, { ...floor, x: floor.x + 1 });
      }
      const items = inventory(player);
      const itemTypes = () => Array.from({ length: items.size }, (_, slot) => items.getItem(slot)?.typeId);
      // Native input and the custom tame callback finish on separate ticks.
      const adopted = () => ownedDogs(player).length === 1 && eggAmount(player, egg) === expectedAmount
        && (!survival || itemTypes().includes(GUIDE));
      for (let tick = 0; tick < 60 && !adopted(); tick += 2) await system.waitTicks(2);
      if (!adopted()) {
        const owners = newDogs().map((pet) => pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId ?? "wild");
        throw new Error(`${player.name} expected one owned dog and ${expectedAmount} egg after first use.`
          + ` Held ${inventory(player).getItem(player.selectedSlotIndex)?.typeId}.`
          + ` Dog owners: ${owners.join(", ")}. Expected owner: ${player.id}.`);
      }
      if (survival && itemTypes().includes(egg)) {
        throw new Error("Survival adoption should consume the egg.");
      }
    }
    const originalDogIds = new Set(newDogs().map((pet) => pet.id));
    if (originalDogIds.size !== 2) {
      throw new Error(`Two players should spawn exactly two dogs, even with repeated Creative input. Spawned ${originalDogIds.size}.`);
    }
    for (const { player, egg, floor } of players) {
      player.setItem(new ItemStack(egg), 1, true);
      player.selectedSlotIndex = 1;
      await useAt(player, { ...floor, x: floor.x + 1 });
    }
    await system.waitTicks(8);
    if (newDogs().length !== originalDogIds.size || newDogs().some((pet) => !originalDogIds.has(pet.id))
      || players.some(({ player, egg }) => eggAmount(player, egg) !== 1)) {
      throw new Error("Using another egg should preserve both dogs and both eggs.");
    }
    for (const { player } of players) {
      if (ownedDogs(player).length !== 1) {
        throw new Error(`${player.name} should still have one owned dog.`);
      }
    }
    console.warn("MUSHROOM_EGG_PASS");
    for (const { player } of players) {
      player.disconnect();
    }
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

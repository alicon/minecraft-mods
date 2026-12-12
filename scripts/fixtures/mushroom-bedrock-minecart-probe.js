import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { dismountMinecartRider } from "./minecart-exit.js";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const TREAT = "mushroom_yorkie:yorkie_treat";
const SIT = "mushroom_yorkie:ordered_sit";
const at = (x, z, y = 241) => ({ x: 640 + x, y, z });

async function use(actor, target, stack) {
  actor.stopInteracting();
  actor.getComponent("minecraft:inventory").container.setItem(actor.selectedSlotIndex, stack);
  await system.waitTicks(4);
  const accepted = actor.interactWithEntity(target);
  await system.waitTicks(8);
  return accepted;
}

function aboard(dog, cart) {
  return dog.getComponent("minecraft:riding")?.entityRidingOn.id === cart.id;
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = at(1, 2, 240);
    const to = at(18, 16, 245);
    await world.tickingAreaManager.createTickingArea("mushroom_minecart_fixture", { dimension, from, to });
    dimension.fillBlocks(new BlockVolume(from, { ...to, y: 240 }), "minecraft:stone");
    for (let x = 4; x <= 13; x++) dimension.getBlock(at(x, 8)).setType("minecraft:rail");
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(1000);

    for (const sitting of [true, false]) {
      const tag = sitting ? "Stay" : "Follow";
      const owner = spawnSimulatedPlayer({ dimension, ...at(9.5, 10.5) }, "CartOwner" + tag, GameMode.Survival);
      const guest = spawnSimulatedPlayer({ dimension, ...at(9.5, 7.5) }, "CartGuest" + tag, GameMode.Survival);
      const dog = dimension.spawnEntity(YORKIE, at(10.5, 10.5));
      if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Could not tame the cart fixture dog");
      const original = dog.id;
      // On a fresh server a simulated player can accept a click during its
      // first second without changing the order. Let it spawn before asking once.
      await system.waitTicks(20);
      const accepted = sitting ? await use(owner, dog) : undefined;
      if (dog.getProperty(SIT) !== sitting) {
        throw new Error("The test started with the wrong sit order " + JSON.stringify({
          id: original, owner: owner.id, tamedTo: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId,
          expected: sitting, actual: dog.getProperty(SIT), accepted, dogAt: dog.location, ownerAt: owner.location,
        }));
      }
      const cart = dimension.spawnEntity("minecraft:minecart", at(9.5, 8.5));
      if (!cart.getComponent("minecraft:rideable")?.addRider(dog)) throw new Error("The cart refused its dog rider");
      await system.waitTicks(8);
      if (!aboard(dog, cart)) throw new Error("The test never kept the original rider seated");

      await use(guest, dog);
      if (!aboard(dog, cart) || dog.getProperty(SIT) !== sitting) {
        throw new Error("The guest changed the original dog's order or ride");
      }
      const health = dog.getComponent("minecraft:health");
      health.setCurrentValue(17);
      await use(owner, dog, new ItemStack(TREAT, 2));
      const remaining = owner.getComponent("minecraft:inventory").container.getItem(owner.selectedSlotIndex)?.amount;
      if (!aboard(dog, cart) || remaining !== 1 || health.currentValue !== 20) {
        throw new Error("Feeding a dog in a minecart did not preserve the ride and consume one treat");
      }
      console.warn("MUSHROOM_MINECART_CONTROL_PASS " + tag);

      if (await dismountMinecartRider(guest, dog, cart)) throw new Error("A guest moved the dog from the cart");
      const exited = await dismountMinecartRider(owner, dog, cart);
      if (!exited || aboard(dog, cart) || dog.getProperty(SIT) !== sitting) {
        throw new Error("The owner could not dismount the dog while preserving the sit order: "
          + JSON.stringify({ exited, aboard: aboard(dog, cart), sit: dog.getProperty(SIT), expectedSit: sitting }));
      }
      // #1517: reproduce the short stroll back onto the rail seen in the Follow failure.
      if (!sitting) {
        for (let tick = 0; tick < 18; tick++) {
          const v = dog.getVelocity();
          dog.applyImpulse({ x: -v.x, y: 0, z: -0.085 - v.z });
          await system.waitTicks(1);
          if (aboard(dog, cart)) throw new Error("A short stroll put Mushroom back on the rail");
        }
      }
      await system.waitTicks(sitting ? 80 : 62);
      const ending = { riderOf: dog.getComponent("minecraft:riding")?.entityRidingOn?.typeId ?? null,
        id: dog.id, location: dog.location, cart: cart.location, owner: owner.location, inWater: dog.isInWater,
        grounded: dog.isOnGround, health: health.currentValue, sitting: dog.getProperty(SIT),
        owned: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id };
      if (ending.riderOf || ending.id !== original || ending.inWater || !ending.grounded
        || ending.health !== 20 || ending.sitting !== sitting || !ending.owned) {
        throw new Error("The original dog did not stay safely on foot with the same order and owner " + JSON.stringify(ending));
      }
      console.warn("MUSHROOM_MINECART_OWNER_EXIT " + tag);
      if (!sitting) {
        dog.teleport(at(14.5, 10.5));
        await system.waitTicks(8);
        if (!cart.getComponent("minecraft:rideable")?.addRider(dog)) throw new Error("Could not offer a new ride");
        await system.waitTicks(8);
        if (!aboard(dog, cart)) throw new Error("A previous exit prevented a later ride");
        console.warn("MUSHROOM_MINECART_NEW_RIDE");
      }
      cart.remove();
      dog.remove();
      owner.disconnect();
      guest.disconnect();
    }
    console.warn("MUSHROOM_MINECART_PASS");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

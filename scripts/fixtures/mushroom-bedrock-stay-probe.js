import { BlockPermutation, BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const SITTING = "mushroom_yorkie:ordered_sit";
const SAVED = "mushroom_carry_probe";
const WALKING = "mushroom_yorkie:walking_after_stay";

function expect(condition, failure) {
  if (!condition) {
    throw new Error(failure);
  }
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 25, y: 222, z: 5 };
    const to = { x: 79, y: 236, z: 15 };
    await world.tickingAreaManager.createTickingArea("mushroom_stay_test", { dimension, from, to });
    const saved = world.getDynamicProperty(SAVED);
    if (saved) {
      const { dog, health } = JSON.parse(saved);
      await system.waitTicks(20);
      const dogs = dimension.getEntities({ type: YORKIE, location: { x: 73, y: 231, z: 10 }, maxDistance: 8 });
      expect(dogs.length === 1 && dogs[0].id === dog && dogs[0].getProperty(SITTING)
        // Simulated owners have a new id each server boot. The old owner is offline.
        && dogs[0].getComponent("minecraft:is_tamed")
        && dogs[0].getComponent("minecraft:health").currentValue === health && dogs[0].isOnGround,
        "The carried dog was lost, duplicated or changed on reopen");
      console.warn("MUSHROOM_CARRY_REOPENED");
      return;
    }
    const fill = (x1, y1, z1, x2, y2, z2, type) =>
      dimension.fillBlocks(new BlockVolume({ x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 }), type);
    fill(25, 231, 5, 79, 236, 15, "minecraft:air");
    fill(25, 230, 5, 79, 230, 15, "minecraft:grass_block");
    fill(29, 231, 8, 38, 233, 12, "minecraft:stone");
    fill(30, 231, 9, 37, 232, 11, "minecraft:air");
    const setDoor = (open) => {
      for (const upper of [false, true]) {
        dimension.getBlock({ x: 38, y: upper ? 232 : 231, z: 10 }).setPermutation(
          BlockPermutation.resolve("minecraft:wooden_door", { direction: 0, open_bit: open, upper_block_bit: upper }),
        );
      }
    };
    setDoor(false);
    world.setTimeOfDay(1000);
    const start = { x: 35.5, y: 231, z: 10.5 };
    const owner = spawnSimulatedPlayer({ dimension, x: 34, y: 231, z: 10.5 }, "MushroomDaycareOwner", GameMode.Survival);
    const pet = dimension.spawnEntity(YORKIE, start, { spawnEvent: "minecraft:entity_spawned" });
    const moveOwner = (x, y = 231) => owner.teleport({ x, y, z: 10.5 });
    const stays = (why) => expect(pet.getProperty(SITTING) && pet.location.x < 38 && !pet.getProperty(WALKING), why);
    await system.waitTicks(5);
    expect(pet.getComponent("minecraft:tameable").tame(owner), "Taming failed");
    await system.waitTicks(5);
    // Taming delivers the Field Guide. Stay and Follow use an empty hand.
    const inventory = owner.getComponent("minecraft:inventory").container;
    const empty = Array.from({ length: 9 }, (_, slot) => slot).find(slot => !inventory.getItem(slot));
    expect(empty !== undefined, "Stay needs an empty hotbar slot");
    owner.selectedSlotIndex = empty;
    await system.waitTicks(2);
    expect(!inventory.getItem(owner.selectedSlotIndex), "Stay requires an empty hand");
    owner.interactWithEntity(pet);
    await system.waitTicks(6);
    expect(pet.getProperty(SITTING), "Initial native sit did not register");
    moveOwner(70.5);
    await system.waitTicks(55);
    stays("Pet stopped sitting with the daycare door closed");
    setDoor(true);
    moveOwner(64.5);
    await system.waitTicks(55);
    stays("Pet stopped sitting when the owner was within 32 blocks");
    pet.triggerEvent("mushroom_yorkie:equip_harness");
    await system.waitTicks(2);
    const holder = dimension.spawnEntity("minecraft:armor_stand", { ...start, x: 34.5 });
    pet.getComponent("minecraft:leashable").leashTo(holder);
    expect(pet.getComponent("minecraft:leashable").isLeashed, "Test could not attach a leash");
    moveOwner(70.5);
    await system.waitTicks(55);
    stays("Leashed pet stopped sitting");
    pet.getComponent("minecraft:leashable").unleash();
    holder.remove();
    await system.waitTicks(2);
    let previous = pet.location;
    let crossedExit = false;
    for (let ticks = 0; ticks < 800; ticks++) {
      await system.waitTicks(1);
      const position = pet.location;
      expect(Math.hypot(position.x - previous.x, position.y - previous.y, position.z - previous.z) < 2,
        "The Yorkie teleported while leaving the daycare");
      const tamed = pet.getComponent("minecraft:is_tamed");
      expect(!tamed || tamed.tamedToPlayerId === owner.id, "The original owner was lost");
      previous = position;
      crossedExit ||= position.x > 38.5;
      if (ticks % 80 === 0) {
        console.warn(`MUSHROOM_STAY_POSITION ${ticks} ${JSON.stringify(position)} ${pet.getProperty(WALKING)}`);
      }
      if (crossedExit && position.x > 67 && !pet.getProperty(WALKING)) {
        break;
      }
    }
    expect(crossedExit && pet.location.x > 67 && !pet.getProperty(SITTING) && !pet.getProperty(WALKING),
      `Pet did not walk out and catch up. Current state ${JSON.stringify(pet.location)} sitting=${pet.getProperty(SITTING)} walking=${pet.getProperty(WALKING)}`);
    expect(pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id, "The original owner was lost");
    owner.teleport({ ...pet.location, x: pet.location.x + 1.5 });
    await system.waitTicks(4);
    owner.interactWithEntity(pet);
    await system.waitTicks(6);
    expect(pet.getProperty(SITTING), "Owner could not use the native sit interaction again");
    // Carry the same dog over an edge too steep for a walking step.
    fill(64, 231, 7, 69, 234, 13, "minecraft:stone");
    const top = { x: 67.5, y: 235, z: 10.5 };
    pet.teleport(top);
    moveOwner(66.5, top.y);
    const guest = spawnSimulatedPlayer({ dimension, x: 67.5, y: top.y, z: 12 }, "MushroomCarryGuest", GameMode.Survival);
    await system.waitTicks(6);
    guest.isSneaking = true;
    guest.interactWithEntity(pet);
    await system.waitTicks(6);
    expect(pet.getProperty(SITTING) && Math.abs(pet.location.y - top.y) < 0.1,
      "A guest took the owner's Yorkie");
    guest.disconnect();
    const dogId = pet.id;
    const health = pet.getComponent("minecraft:health").currentValue;
    const inArms = () => pet.id === dogId && pet.getProperty(SITTING)
      && pet.location.y - owner.location.y > 0.45 && pet.location.y - owner.location.y < 1.65
      && Math.hypot(pet.location.x - owner.location.x, pet.location.z - owner.location.z) < 1.1;
    owner.isSneaking = true;
    await system.waitTicks(2);
    owner.interactWithEntity(pet);
    await system.waitTicks(6);
    expect(inArms(), "Crouch and Use did not lift the sitting Yorkie");
    owner.isSneaking = false;
    await system.waitTicks(3);
    // A dog cannot be dropped into thin air. A failed set-down can be retried after walking.
    fill(64, 234, 7, 69, 234, 13, "minecraft:air");
    fill(66, 234, 10, 66, 234, 10, "minecraft:stone");
    owner.isSneaking = true;
    await system.waitTicks(5);
    expect(inArms(), "Mushroom was set down on an unsupported edge");
    owner.isSneaking = false;
    fill(64, 234, 7, 69, 234, 13, "minecraft:stone");
    await system.waitTicks(3);
    owner.moveToLocation({ x: 74.5, y: 231, z: 10.5 });
    let airborne = false;
    for (let step = 0; step < 100; step++) {
      await system.waitTicks(1);
      if (!owner.isOnGround && owner.location.y < 234.9) {
        airborne = true;
        expect(inArms(), "Mushroom fell out of the owner's arms");
      }
      if (owner.isOnGround && owner.location.y < 232 && owner.location.x > 73) break;
    }
    owner.stopMoving();
    await system.waitTicks(4);
    expect(airborne && owner.location.y < 232 && inArms(), "Mushroom was left behind at the edge");
    owner.isSneaking = true;
    await system.waitTicks(8);
    expect(pet.location.y === 231 && pet.isOnGround && pet.getProperty(SITTING),
      "Crouching on the lower path did not set Mushroom down safely");
    owner.isSneaking = false;
    expect(pet.id === dogId && pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id
      && pet.getComponent("minecraft:health").currentValue === health, "Carrying changed the dog, owner or health");
    await system.waitTicks(3);
    owner.interactWithEntity(pet);
    await system.waitTicks(6);
    expect(!pet.getProperty(SITTING), "Set-down broke the ordinary follow command");
    owner.interactWithEntity(pet);
    await system.waitTicks(6);
    owner.isSneaking = true;
    await system.waitTicks(2);
    owner.interactWithEntity(pet);
    await system.waitTicks(4);
    expect(inArms(), "Could not pick the same dog up again");
    expect(pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id, "Owner changed on pickup");
    // Leave halfway off the next cliff. He must wait on the last safe tile, not fall onto the lower path.
    fill(76, 225, 5, 79, 230, 15, "minecraft:air");
    fill(76, 224, 5, 79, 224, 15, "minecraft:stone");
    owner.isSneaking = false;
    owner.moveToLocation({ x: 78.5, y: 225, z: 10.5 });
    for (let i = 0; i < 60 && owner.location.y > 230; i++) await system.waitTicks(1);
    expect(!owner.isOnGround && owner.location.y <= 230 && inArms(), "Disconnect test never left the cliff");
    owner.disconnect();
    await system.waitTicks(20);
    expect(pet.getProperty(SITTING) && pet.isOnGround && pet.location.y === 231 && pet.location.x < 76,
      "Mushroom was stranded when his owner disconnected");
    world.setDynamicProperty(SAVED, JSON.stringify({ dog: dogId, health }));
    world.tickingAreaManager.removeTickingArea("mushroom_stay_test");
    console.warn("MUSHROOM_CARRY_PASS");
    console.warn("MUSHROOM_STAY_WALK_PASS");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

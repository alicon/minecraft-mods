import { BlockVolume, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const SIT = "mushroom_yorkie:ordered_sit";
const at = (x, y, z) => ({ x: 416 + x, y, z });
const bank = at(10.5, 234, 8.5);
const water = at(9.2, 233.4, 8.5);

async function keepSwimming(dog, message) {
  await system.waitTicks(3);
  if (!dog.isInWater) throw new Error("The blocked bank test did not start in water");
  for (let tick = 0; tick < 40; tick++) {
    if (dog.location.x >= 426 && dog.isOnGround && !dog.isInWater) throw new Error(message);
    await system.waitTicks(1);
  }
}

async function settleOnBank(dog, owner, original, health, scenario) {
  let settled = 0;
  for (let tick = 0; tick < 160; tick++) {
    const p = dog.location;
    if (!dog.isInWater && dog.isOnGround && p.x >= 426 && Math.hypot(p.x - bank.x, p.z - bank.z) < 2) {
      if (++settled === 8) {
        if (dog.id !== original || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id
            || dog.getComponent("minecraft:health").currentValue !== health) {
          throw new Error(`The original dog lost its owner or health after ${scenario}`);
        }
        return;
      }
    } else {
      settled = 0;
    }
    await system.waitTicks(1);
  }
  throw new Error(`The original dog did not settle on the dry bank after ${scenario}: `
    + JSON.stringify({ position: dog.location, wet: dog.isInWater, owner: owner.location, velocity: dog.getVelocity() }));
}

async function verifyWetDismount(dog, owner, original, health) {
  owner.getComponent("minecraft:inventory").container.setItem(owner.selectedSlotIndex, undefined);
  owner.interactWithEntity(dog);
  await system.waitTicks(12);
  if (!dog.getProperty(SIT)) throw new Error("The dog did not accept the sit order on shore");

  const cart = dog.dimension.spawnEntity("minecraft:minecart", at(9.5, 232.85, 8.5));
  const seats = cart.getComponent("minecraft:rideable");
  if (!seats.addRider(dog)) throw new Error("The fixture could not mount the dog in the submerged cart");
  await system.waitTicks(4);
  if (!dog.isInWater || dog.getComponent("minecraft:riding")?.entityRidingOn.id !== cart.id) {
    throw new Error("The cart did not hold the original dog in water");
  }
  if (dog.getProperty(SIT)) throw new Error("Mushroom retained his sit order underwater");
  seats.ejectRider(dog);
  cart.remove();
  await system.waitTicks(1);
  if (!dog.isInWater || dog.getComponent("minecraft:riding")) {
    throw new Error("The dismount did not put the original dog in open water");
  }
  await settleOnBank(dog, owner, original, health, "a wet dismount");
  console.warn("MUSHROOM_EXPEDITION_WET_DISMOUNT_PASS " + dog.id);
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    await world.tickingAreaManager.createTickingArea("expedition_bank_fixture", {
      dimension, from: at(1, 230, 5), to: at(15, 239, 11),
    });
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(1000);
    dimension.fillBlocks(new BlockVolume(at(1, 230, 5), at(15, 230, 11)), "minecraft:stone");
    dimension.fillBlocks(new BlockVolume(at(1, 231, 5), at(9, 233, 11)), "minecraft:water");
    dimension.fillBlocks(new BlockVolume(at(10, 231, 5), at(15, 233, 11)), "minecraft:stone");
    const owner = spawnSimulatedPlayer({ dimension, ...bank }, "BankOwner", GameMode.Survival);
    const dog = dimension.spawnEntity(YORKIE, water);
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Fixture dog did not tame");
    const id = dog.id;
    const health = dog.getComponent("minecraft:health").currentValue;
    owner.setGameMode(GameMode.Creative);
    await keepSwimming(dog, "The bank assist pulled the dog after a Creative owner");

    owner.setGameMode(GameMode.Survival);
    const barrier = new BlockVolume(at(10, 234, 7), at(10, 235, 9));
    dimension.fillBlocks(barrier, "minecraft:stone");
    owner.teleport(at(11.4, 234, 8.5));
    dog.teleport(at(9.72, 233.4, 8.5));
    dog.clearVelocity();
    await keepSwimming(dog, "The bank assist moved the dog through a solid wall");

    dimension.fillBlocks(barrier, "minecraft:air");
    owner.teleport(bank);
    dog.teleport(water);
    dog.clearVelocity();
    await system.waitTicks(3);
    if (!dog.isInWater || !owner.isOnGround) {
      throw new Error("The bank fixture must begin with the dog wet and the owner on land");
    }
    await settleOnBank(dog, owner, id, health, "swimming");
    await verifyWetDismount(dog, owner, id, health);
    console.warn("MUSHROOM_EXPEDITION_BANK_PASS " + dog.id);
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

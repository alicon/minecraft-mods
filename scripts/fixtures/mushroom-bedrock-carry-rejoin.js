import { BlockVolume, system, world } from "@minecraft/server";

// The fixture makes a meadow and tames one dog. Both clients send ordinary Use, crouch and walk inputs.
const DOG = "mushroom_yorkie:mushroom_yorkie";
const RECORD = "mushroom_qa:carry_visit";
const seated = dog => dog.getProperty("mushroom_yorkie:ordered_sit");
const health = dog => dog.getComponent("minecraft:health").currentValue;
const ownerId = dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function visit(dimension, previous) {
  let owner, guest;
  for (let i = 0; i < 400; i++) {
    const pair = world.getAllPlayers();
    owner = pair.find(player => player.name === "PicklesBot");
    guest = pair.find(player => player.name === "PoppyGuest");
    if (owner?.isOnGround && guest?.isOnGround) break;
    await system.waitTicks(1);
  }
  check(owner?.isOnGround && guest?.isOnGround && owner.id !== guest.id, "Need two distinct players on firm ground");
  const start = owner.location;
  let dog;
  if (previous) {
    dog = world.getEntity(previous.dog);
    check(previous.owner === owner.id && previous.guest === guest.id && dog?.isValid, "Family changed on rejoin");
  } else {
    dog = dimension.spawnEntity(DOG, { ...start, z: start.z + 1.5 });
    await system.waitTicks(4);
    check(dog.getComponent("minecraft:tameable")?.tame(owner), "Taming failed");
  }
  await system.waitTicks(3);
  const family = { owner: owner.id, guest: guest.id, dog: dog.id, health: health(dog) };
  check(ownerId(dog) === owner.id && family.health > 0, "Wrong owner or missing dog");
  if (previous) {
    check(seated(dog) && dog.isOnGround && family.health === previous.health, "Dog changed across the restart");
  }
  let guestTried = false, ownerTried = false;
  world.beforeEvents.playerInteractWithEntity.subscribe(({ player, target, itemStack }) => {
    if (target.id !== family.dog || itemStack || !player.isSneaking || !seated(target)) return;
    if (player.id === family.guest) guestTried = true;
    if (player.id === family.owner && (previous || guestTried)) ownerTried = true;
  });

  let ticks = 0, walked = 0, lowered = false;
  for (let i = 0; i < 200 && owner.isValid; i++) {
    check(guest.isValid && dog.isValid && ownerId(dog) === family.owner && health(dog) === family.health,
      "Guest left, dog hurt or ownership changed");
    const at = owner.location;
    const pet = dog.location;
    if (pet.y > at.y + 0.42) {
      check(ownerTried && seated(dog) && Math.hypot(pet.x - at.x, pet.z - at.z) < 1.5,
        "Unexpected pickup or dog separated from owner");
      ticks++;
      walked = Math.max(walked, at.z - start.z);
    } else if (ticks) {
      check(previous, "Dog dropped before disconnect");
      if (seated(dog) && dog.isOnGround && Math.abs(at.y - pet.y) < 0.1) lowered = true;
      if (lowered && !seated(dog)) return { ...family, ticks, followed: true };
    }
    await system.waitTicks(1);
  }
  check(!previous && !owner.isValid && guest.isValid && ticks >= 20 && walked >= 2,
    "Guest did not witness the owner walk and disconnect with the dog");
  await system.waitTicks(6);
  check(dog.isValid && seated(dog) && dog.isOnGround && Math.abs(dog.location.y - start.y) < 0.1
    && health(dog) === family.health, "Dog stranded after disconnect");
  const receipt = { ...family, ticks, walked, guestTried };
  world.setDynamicProperty(RECORD, JSON.stringify(receipt));
  return receipt;
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 79, y: 100, z: 79 };
    await world.tickingAreaManager.createTickingArea("paired_carry", { dimension, from, to });
    const saved = world.getDynamicProperty(RECORD);
    if (!saved) {
      world.gameRules.doMobSpawning = false;
      world.gameRules.spawnRadius = 0;
      dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 64, y: 101, z: 61 });
    }
    console.warn("CARRY_READY");
    const result = await visit(dimension, saved && JSON.parse(saved));
    console.warn("CARRY_VISIT " + JSON.stringify(result));
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

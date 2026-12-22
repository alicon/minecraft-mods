import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const NS = "mushroom_yorkie:";
const CHASE = NS + "woodland_chase";
const CUE = NS + "woodland_cue";
const GUIDE = NS + "field_guide";
const PAWS = NS + "leave_it_paws";
const FIXTURE_PUP = "mushroom_woodland_fixture:pup";
const FIXTURE_PROGRESS = "mushroom_woodland_fixture:paws";
const FIXTURE_SQUIRREL = "mushroom_woodland_fixture:squirrel";
const TREE_FLOOR = 231;
const TREE_X = 44.5;
const TREE_Z = 67.5;

function expect(condition, description) {
  if (!condition) throw new Error(description);
}

async function waitFor(predicate, message, ticks = 120) {
  for (let count = 0; count < ticks; count++) {
    if (predicate()) return;
    await system.waitTicks(1);
  }
  throw new Error(typeof message === "function" ? message() : message);
}

function measurePursuit(dogStart, squirrelStart, dog, squirrel) {
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  // A squirrel can travel sideways without gaining much distance from the original dog position.
  const squirrelTravel = distance(squirrelStart, squirrel);
  const dogGain = distance(dogStart, squirrel) - distance(dog, squirrel);
  return { squirrelTravel, dogGain, progress: Math.min(squirrelTravel, dogGain) };
}

async function awaitPerch(squirrel, minY = 235) {
  let highestY = TREE_FLOOR;
  await waitFor(() => {
    const { x, y, z } = squirrel.location;
    highestY = Math.max(highestY, y);
    return y >= minY && Math.hypot(x - TREE_X, z - TREE_Z) < 2.5 && squirrel.isOnGround;
  }, () => "Squirrel did not reach a tree perch from below " + JSON.stringify({
    highestY, position: squirrel.location,
  }), 300);
  console.warn("MUSHROOM_SQUIRREL_TREE_PERCHED " + JSON.stringify({ highestY, position: squirrel.location }));
  return highestY;
}

async function awaitGround(squirrel) {
  await waitFor(() => squirrel.location.y < TREE_FLOOR + 1 && squirrel.isOnGround,
    () => "Squirrel did not return from its perch " + JSON.stringify(squirrel.location), 480);
}

function spawnAtTree(dimension) {
  return dimension.spawnEntity(NS + "squirrel", { x: TREE_X - 4, y: TREE_FLOOR, z: TREE_Z });
}

async function checkSquirrelTree(dimension) {
  const point = (x, y, z) => ({ x, y, z });
  const fill = (a, b, type) => dimension.fillBlocks(new BlockVolume(a, b), type);
  fill(point(36, 231, 60), point(52, 239, 74), "minecraft:air");
  fill(point(36, 230, 60), point(52, 230, 74), "minecraft:grass_block");
  fill(point(44, 231, 67), point(44, 235, 67), "minecraft:oak_log");
  fill(point(44, 236, 66), point(46, 236, 68), "minecraft:oak_leaves");
  const squirrel = spawnAtTree(dimension);
  const health = squirrel.getComponent("minecraft:health").currentValue;
  const highestY = await awaitPerch(squirrel);
  await awaitGround(squirrel);
  expect(squirrel.getComponent("minecraft:health").currentValue === health, "Tree descent hurt the squirrel");
  console.warn("MUSHROOM_SQUIRREL_TREE_PASS " + JSON.stringify({ highestY, landing: squirrel.location, health }));
  squirrel.remove();

  const blockedFaces = [[43, 67], [45, 67], [44, 66], [44, 68]];
  for (const [x, z] of blockedFaces) dimension.setBlockType(point(x, 234, z), "minecraft:stone");
  const blocked = spawnAtTree(dimension);
  for (let tick = 0; tick < 140; tick++) {
    expect(blocked.location.y < 233 && blocked.getProperty(NS + "tree_pose") === "ground",
      "Squirrel climbed toward a blocked perch");
    await system.waitTicks(1);
  }
  expect(blocked.getComponent("minecraft:health").currentValue === health, "Blocked tree hurt the squirrel");
  blocked.remove();
  for (const [x, z] of blockedFaces) dimension.setBlockType(point(x, 234, z), "minecraft:air");
  console.warn("MUSHROOM_SQUIRREL_BLOCKED_TREE_PASS");
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const at = (x, z = 43.5, y = 231) => ({ x, y, z });
    await world.tickingAreaManager.createTickingArea("mushroom_woodland_test", {
      dimension, from: at(32, 36, 230), to: at(95, 52, 236),
    });
    await world.tickingAreaManager.createTickingArea("mushroom_squirrel_tree_test", {
      dimension, from: at(36, 60, 230), to: at(52, 74, 248),
    });
    const savedId = world.getDynamicProperty(FIXTURE_PUP);
    if (typeof savedId === "string") {
      await waitFor(() => world.getEntity(savedId)?.isValid, "The training dog was missing on reopen");
      const dog = world.getEntity(savedId);
      expect(dog.getDynamicProperty(PAWS) === world.getDynamicProperty(FIXTURE_PROGRESS)
        && dog.getProperty(CUE) === "none" && !dog.getProperty(CHASE),
        "Reload lost training history or restored an incomplete cue");
      const squirrelId = world.getDynamicProperty(FIXTURE_SQUIRREL);
      await waitFor(() => world.getEntity(squirrelId)?.isValid, "The perched squirrel was missing on reopen");
      const squirrel = world.getEntity(squirrelId);
      const reloadedY = squirrel.location.y;
      expect(reloadedY > TREE_FLOOR + 9, "Squirrel was already on the ground when the perched save reopened");
      await awaitGround(squirrel);
      const squirrelHealth = squirrel.getComponent("minecraft:health");
      expect(squirrelHealth.currentValue === squirrelHealth.effectiveMax, "Reloaded squirrel was hurt on descent");
      console.warn("MUSHROOM_SQUIRREL_TREE_REOPENED " + JSON.stringify({ squirrelId, reloadedY, landing: squirrel.location }));
      console.warn("MUSHROOM_WOODLAND_REOPENED");
      return;
    }
    const fill = (a, b, type) => dimension.fillBlocks(new BlockVolume(a, b), type);
    fill(at(32, 36), at(95, 52, 236), "minecraft:air");
    fill(at(32, 36, 230), at(95, 52, 230), "minecraft:grass_block");
    world.setTimeOfDay(1000);
    await checkSquirrelTree(dimension);
    const owner = spawnSimulatedPlayer({ dimension, ...at(49.5) }, "WoodlandOwner", GameMode.Survival);
    const pup = dimension.spawnEntity(NS + "mushroom_yorkie", at(45.5), { spawnEvent: "minecraft:entity_spawned" });
    await system.waitTicks(6);
    expect(pup.getComponent("minecraft:tameable").tame(owner), "Could not tame Mushroom");
    await system.waitTicks(4);
    const squirrel = dimension.spawnEntity(NS + "squirrel", at(41.5));
    const squirrelHealth = squirrel.getComponent("minecraft:health").currentValue;
    await waitFor(() => pup.getProperty(CHASE),
      () => "Mushroom never started the visible chase " + JSON.stringify({ pup: pup.location, squirrel: squirrel.location }));
    const dogStart = pup.location;
    const squirrelStart = squirrel.location;
    // #2343: by timeout the chase can be over and the dog already back at the owner.
    const started = system.currentTick;
    let best, lastActive;
    await waitFor(() => {
      if (!pup.getProperty(CHASE)) return false;
      const dog = pup.location;
      const target = squirrel.location;
      const movement = measurePursuit(dogStart, squirrelStart, dog, target);
      lastActive = { tick: system.currentTick - started, pup: dog, squirrel: target,
        onGround: pup.isOnGround, ...movement };
      if (!best || movement.progress > best.progress) best = lastActive;
      return movement.progress > 0.4;
    }, () => "Dog and squirrel failed to move along the chase " + JSON.stringify({
      dogStart, squirrelStart, best, lastActive, owner: owner.location,
      pup: pup.location, squirrel: squirrel.location, chasing: pup.getProperty(CHASE),
    }));
    expect(squirrel.getComponent("minecraft:health").currentValue === squirrelHealth, "Play chase hurt the squirrel");
    owner.teleport(at(71.5));
    await waitFor(() => !pup.getProperty(CHASE), "A distant owner did not end the chase", 24);
    squirrel.remove();
    owner.teleport(at(57, 47.5));
    await waitFor(() => Math.hypot(pup.location.x - 57, pup.location.z - 47.5) < 4,
      () => "Native following did not resume: " + JSON.stringify(pup.location), 200);
    expect(pup.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id, "Chase changed the owner");
    console.warn("MUSHROOM_WOODLAND_CHASE_PASS");

    owner.teleport(at(65));
    pup.teleport(at(65));
    await system.waitTicks(130);
    const blocked = dimension.spawnEntity(NS + "squirrel", chaseStart(at, pup));
    await waitFor(() => pup.getProperty(CHASE), "Mushroom never began the second chase");
    pup.teleport(at(65.2));
    blocked.teleport(at(69));
    fill(at(66, 36), at(66, 52, 234), "minecraft:stone");
    await waitFor(() => !pup.getProperty(CHASE), "Chase failed to give up at a blocked trail", 90);
    expect(pup.location.x < 66, "Mushroom crossed a solid wall during a chase");
    expect(blocked.getComponent("minecraft:health").currentValue === squirrelHealth, "Blocked play hurt the squirrel");
    fill(at(66, 36), at(66, 52, 234), "minecraft:air");
    blocked.remove();
    await practice(dimension, at, owner, pup);
    world.setDynamicProperty(FIXTURE_PUP, pup.id);
    world.setDynamicProperty(FIXTURE_PROGRESS, pup.getDynamicProperty(PAWS));
    owner.disconnect();
    dimension.fillBlocks(new BlockVolume(at(44, 66, 236), at(46, 68, 236)), "minecraft:air");
    dimension.fillBlocks(new BlockVolume(at(44, 67, TREE_FLOOR), at(44, 67, 242)), "minecraft:spruce_log");
    dimension.fillBlocks(new BlockVolume(at(44, 66, 243), at(46, 68, 244)), "minecraft:spruce_leaves");
    const savedSquirrel = spawnAtTree(dimension);
    await awaitPerch(savedSquirrel, 245);
    world.setDynamicProperty(FIXTURE_SQUIRREL, savedSquirrel.id);
    console.warn("MUSHROOM_WOODLAND_PASS");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});


// The dog can follow the owner during the cooldown. Start the next chase
// four blocks from where Mushroom is standing when the squirrel appears.
function chaseStart(at, pup) {
  const { x, z } = pup.location;
  return at(x + (x <= 91 ? 4 : -4), z);
}

function pawCount(pup) {
  return JSON.parse(pup.getDynamicProperty(PAWS) ?? "[]").length;
}

async function cue(player, slot = 3) {
  player.selectedSlotIndex = slot;
  player.isSneaking = true;
  player.lookAtLocation({ ...player.location, y: player.location.y + 6, z: player.location.z + 0.4 });
  await system.waitTicks(2);
  const used = player.useItemInSlot(slot);
  await system.waitTicks(4);
  player.isSneaking = false;
  return used;
}

async function practice(dimension, at, owner, pup) {
  const inventory = owner.getComponent("minecraft:inventory").container;
  const found = Array.from({ length: inventory.size }, (_, slot) => inventory.getItem(slot))
    .findIndex((stack) => stack?.typeId === GUIDE);
  expect(found >= 0, "Taming did not give the owner a Field Guide");
  if (found !== 3) {
    inventory.setItem(3, inventory.getItem(found));
    inventory.setItem(found, undefined);
  }
  inventory.setItem(4, new ItemStack(NS + "yorkie_treat", 6));
  const guest = spawnSimulatedPlayer({ dimension, ...at(36, 40.5) }, "WoodlandGuest", GameMode.Survival);
  guest.getComponent("minecraft:inventory").container.setItem(3, new ItemStack(GUIDE));
  owner.teleport(at(40));
  pup.teleport(at(38));
  await system.waitTicks(130);
  const first = dimension.spawnEntity(NS + "squirrel", chaseStart(at, pup));
  await waitFor(() => pup.getProperty(CHASE), () =>
    "First training chase did not start " + JSON.stringify({ dog: pup.location, squirrel: first.location }));
  await cue(guest);
  expect(pup.getProperty(CUE) === "none" && pawCount(pup) === 0, "A guest used the owner's training cue");

  const rehearse = async (expected) => {
    await waitFor(() => pup.getProperty(CHASE), "A training chase did not start");
    const used = await cue(owner);
    await waitFor(() => pup.getProperty(CUE) === "reward", () =>
      `Guide did not call him back: use=${used}, cue=${pup.getProperty(CUE)}, dog=${JSON.stringify(pup.location)}`);
    if (pawCount(pup) === 0) {
      guest.teleport({ ...pup.location, z: pup.location.z + 1.4 });
      const guestInventory = guest.getComponent("minecraft:inventory").container;
      guestInventory.setItem(4, new ItemStack(NS + "yorkie_treat", 2));
      guest.selectedSlotIndex = 4;
      await system.waitTicks(2);
      guest.interactWithEntity(pup);
      await system.waitTicks(4);
      expect(guestInventory.getItem(4)?.amount === 1 && pawCount(pup) === 0 && pup.getProperty(CUE) === "reward",
        "A guest could not feed normally during a lesson or changed the owner's training");
    }
    const health = pup.getComponent("minecraft:health");
    health.setCurrentValue(16);
    const beforeCue = pup.getProperty(CUE);
    owner.selectedSlotIndex = 4;
    await system.waitTicks(2);
    const originalCount = inventory.getItem(4).amount;
    const fed = owner.interactWithEntity(pup);
    await waitFor(() => pup.getProperty(CUE) === "none" && pawCount(pup) === expected,
      () => `Native feed did not award expected progress: used=${fed}, paws=${pawCount(pup)}, stack=${inventory.getItem(4)?.amount}, cue=${beforeCue}->${pup.getProperty(CUE)}, health=${health.currentValue}`, 24);
    await waitFor(() => health.currentValue === 19, "The training treat did not heal three points", 24);
    expect(inventory.getItem(4)?.amount === originalCount - 1, "The training reward did not consume exactly one treat");
  };

  await rehearse(1);
  console.warn("MUSHROOM_WOODLAND_ONE_PAW");
  first.teleport(chaseStart(at, pup));
  await rehearse(1);
  const firstId = first.id;
  first.remove();
  const second = dimension.spawnEntity(NS + "squirrel", chaseStart(at, pup));
  await rehearse(2);
  console.warn("MUSHROOM_WOODLAND_TWO_PAWS");
  const secondId = second.id;
  second.remove();
  guest.disconnect();

  owner.teleport(at(74, 48));
  pup.teleport(at(73.5, 48));
  await system.waitTicks(5);
  await cue(owner);
  await waitFor(() => pup.getProperty(CUE) === "heel", "Two paws did not unlock the heel cue");
  const third = dimension.spawnEntity(NS + "squirrel", at(78, 44));
  await system.waitTicks(12);
  owner.moveToLocation(at(80, 48), { speed: 0.4 });
  await waitFor(() => owner.location.x >= 79, "Owner could not walk the heel trail");
  await cue(owner);
  await waitFor(() => pup.getProperty(CUE) === "none" && pawCount(pup) === 3, () =>
    `Field heel did not earn the third paw, dog=${JSON.stringify(pup.location)}, owner=${JSON.stringify(owner.location)}`);
  const stamps = JSON.parse(pup.getDynamicProperty(PAWS));
  expect(stamps[0].squirrel === firstId && stamps[1].squirrel === secondId && stamps[2].squirrel === third.id,
    "Training did not retain the distinct practice stories");
  third.remove();
  const freePlay = dimension.spawnEntity(NS + "squirrel", chaseStart(at, pup));
  await waitFor(() => pup.getProperty(CHASE), "Free-play chase did not resume after release", 150);
  freePlay.remove();
  await waitFor(() => !pup.getProperty(CHASE), "Chase did not finish after the target left");
  console.warn("MUSHROOM_WOODLAND_TRAINING_PASS");
}

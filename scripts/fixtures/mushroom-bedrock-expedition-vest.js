import { BlockVolume, EntityDamageCause, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const MUSHROOM = "mushroom_yorkie:";
const YORKIE = MUSHROOM + "mushroom_yorkie";
const PADDED = MUSHROOM + "padded_vest";
const PLATED = MUSHROOM + "plated_vest";
const KIND = MUSHROOM + "vest_kind";
const CRACKED = MUSHROOM + "vest_cracked";
const SAVED_DOG = "vest_saved_dog";
const SAVED_OWNER = "vest_saved_owner";
const SAVED_AT = "vest_saved_at";

// Adoption leaves a real dog at the old origin across server restarts (#3143).
// Keep the full first course in its own chunk, including the waiting player.
function vestPoint(x, y, z) {
  return { x, y, z: z + 64 };
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function inventory(player) {
  return player.getComponent("minecraft:inventory").container;
}

function lookAtDog(player, dog) {
  player.lookAtLocation({ ...dog.location, y: dog.location.y + 0.23 });
}

function seesDog(player, dog) {
  return player.getEntitiesFromViewDirection({ maxDistance: 3 })[0]?.entity.id === dog.id;
}

function offset(player) {
  return player.name === "VestOwner" ? -1.5 : 1.5;
}

async function aim(players, dog, item, obstruction) {
  for (const player of players) {
    player.stopInteracting();
    player.teleport({ ...dog.location, z: dog.location.z + offset(player) });
    player.selectedSlotIndex = 0;
    inventory(player).setItem(0, typeof item === "string" ? new ItemStack(item) : item);
  }
  await system.waitTicks(3);
  if (obstruction) {
    const [player] = players;
    // Reproduce #1621 during the solo repair, after testing both players' same-tick input.
    function lineUp(axis) {
      const start = dog.location;
      player.teleport({ ...start, [axis]: start[axis] - 2 });
      obstruction.teleport({ ...start, [axis]: start[axis] - 1 });
    }
    lineUp("z");
    // #1707: the first ray can still be empty after both players reach their marks.
    let first;
    for (let tick = 0; tick < 8 && first?.id !== obstruction.id; tick++) {
      // If the ray stays empty, line up from the side for the remaining four ticks.
      if (tick === 4 && !first) lineUp("x");
      // Correct drift, but let a guest already in the repair line settle while the ray updates.
      const from = player.location;
      const to = dog.location;
      const guest = obstruction.location;
      const x = (from.x + to.x) / 2;
      const z = (from.z + to.z) / 2;
      if (Math.hypot(guest.x - x, guest.y - from.y, guest.z - z) > 0.25) {
        obstruction.teleport({ x, y: from.y, z });
      }
      lookAtDog(player, dog);
      await system.waitTicks(1);
      first = player.getEntitiesFromViewDirection({ maxDistance: 3 })[0]?.entity;
    }
    expect(first?.id === obstruction.id, "The guest did not block the repair sightline: " + JSON.stringify({
      first: first?.id ?? null, type: first?.typeId ?? null,
      owner: player.location, guest: obstruction.location, dog: dog.location,
    }));
    console.warn("MUSHROOM_EXPEDITION_VEST_BLOCKED " + JSON.stringify({
      first: first.typeId, held: inventory(player).getItem(0)?.typeId, dog: dog.id,
    }));
  }
  await acquireDog(players, dog);
}

async function acquireDog(players, dog) {
  // Track the moving dog together. Re-aiming only the second player leaves the first ray stale.
  for (const [dx, dz] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
    const current = dog.location;
    for (const player of players) {
      const distance = offset(player);
      player.teleport({ ...current, x: current.x + dx * distance, z: current.z + dz * distance });
    }
    // A guest or a moving paw can leave the crosshair clear for just one frame after a turn.
    let consecutive = 0;
    for (let tick = 0; tick < 3; tick++) {
      for (const player of players) lookAtDog(player, dog);
      await system.waitTicks(1);
      consecutive = players.every(player => seesDog(player, dog)) ? consecutive + 1 : 0;
      if (consecutive === 2) {
        if (dz !== 1) console.warn("MUSHROOM_EXPEDITION_VEST_ALTERNATE_ANGLE " + players.map(p => p.name).join(","));
        return;
      }
    }
  }
  throw new Error("The player's crosshair missed the dog: " + JSON.stringify({
    dog: dog.location, id: dog.id,
    actors: players.map(player => ({
      name: player.name, at: player.location,
      viewHits: player.getEntitiesFromViewDirection({ maxDistance: 3 }).map(({ entity }) => ({
        type: entity.typeId, id: entity.id, at: entity.location,
      })),
    })),
  }));
}

async function offerTogether(owner, guest, dog) {
  await aim([owner, guest], dog, PADDED);
  expect(seesDog(owner, dog) && seesDog(guest, dog), "Both crosshairs must reach the dog in the same tick");
  const tick = system.currentTick;
  const guestUsed = guest.interact();
  const ownerUsed = owner.interact();
  return { tick, guestUsed, ownerUsed };
}

async function use(player, dog, item, { obstruction, bystander } = {}) {
  // #3064: a guest beside the dog can block native Use even when the ray sees only the dog.
  // Keep the waiting player on the far half of the fenced test floor for each solo turn.
  if (bystander) bystander.teleport(vestPoint(dog.location.x < 8.5 ? 12.5 : 4.5, 231, 8.5));
  await aim([player], dog, item, obstruction);
  const offered = inventory(player).getItem(0);
  let used;
  for (let attempt = 0; attempt < 2; attempt++) {
    used = player.interact();
    const missed = used === false && !seesDog(player, dog);
    if (used === false) console.warn("MUSHROOM_EXPEDITION_VEST_REFUSAL " + JSON.stringify({
      tick: system.currentTick, actor: player.name, at: player.location, dog: dog.location, missed,
      held: offered?.typeId, damage: offered?.getComponent?.("minecraft:durability")?.damage,
    }));
    await system.waitTicks(6);
    player.stopInteracting();
    if (!missed) break;
    // Follow a moving Yorkie once, without restocking the item or repeating an on-target refusal.
    expect(attempt === 0, "The second vest input missed the dog");
    const held = inventory(player).getItem(0);
    expect(player.selectedSlotIndex === 0 && held && held.typeId === offered?.typeId && held.amount === offered.amount,
      "A missed vest input changed the held item");
    console.warn("MUSHROOM_EXPEDITION_VEST_REAIM " + held.typeId);
    await acquireDog([player], dog);
  }
  console.warn("MUSHROOM_EXPEDITION_VEST_USE " + JSON.stringify({
    used, held: inventory(player).getItem(0)?.typeId, vest: dog.getProperty(KIND),
    owner: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId, actor: player.id,
  }));
}

function buildVestFloor(dimension, from, to) {
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: from.y }), "minecraft:stone");
  // The dog can wander between impacts. Falling off this platform also spends vest wear.
  const y = from.y + 1;
  for (const x of [from.x, to.x]) {
    dimension.fillBlocks(new BlockVolume({ x, y, z: from.z }, { x, y, z: to.z }), "minecraft:oak_fence");
  }
  for (const z of [from.z, to.z]) {
    dimension.fillBlocks(new BlockVolume({ x: from.x, y, z }, { x: to.x, y, z }), "minecraft:oak_fence");
  }
}

async function damage(dog, amount, cause, expected) {
  const health = dog.getComponent("minecraft:health");
  health.setCurrentValue(health.effectiveMax);
  if (cause === EntityDamageCause.projectile) {
    const arrow = dog.dimension.spawnEntity("minecraft:arrow", { ...dog.location, y: dog.location.y + 4 });
    dog.applyDamage(amount, { damagingProjectile: arrow });
    arrow.remove();
  } else {
    dog.applyDamage(amount, { cause });
  }
  await system.waitTicks(3);
  const observed = health.effectiveMax - health.currentValue;
  expect(Math.abs(observed - expected) < 0.01,
    "Expected " + expected + " " + cause + " damage, observed " + observed);
  await system.waitTicks(20);
  health.setCurrentValue(health.effectiveMax);
}

async function reopen() {
  const id = world.getDynamicProperty(SAVED_DOG);
  for (let i = 0; i < 100; i++) {
    const dog = world.getEntity(id);
    if (dog?.isValid) {
      const owner = dog.getComponent("minecraft:is_tamed");
      const savedOwner = world.getDynamicProperty(SAVED_OWNER);
      const recordedOwner = world.getDynamicProperty(MUSHROOM + "owner_of_yorkie_" + id);
      expect(owner && recordedOwner === savedOwner && (!owner.tamedToPlayerId || owner.tamedToPlayerId === savedOwner),
        "The reopened Yorkie changed owner: " + JSON.stringify({ recordedOwner, current: owner?.tamedToPlayerId }));
      expect(dog.getProperty(KIND) === "plated" && dog.getProperty(CRACKED), "The reopened vest lost its appearance");
      expect(dog.getDynamicProperty(MUSHROOM + "expedition_vest") === "plated:64", "The reopened vest lost exact wear");
      await damage(dog, 10, EntityDamageCause.entityAttack, 10);
      console.warn("MUSHROOM_EXPEDITION_VEST_REOPENED " + id);
      return;
    }
    await system.waitTicks(2);
  }
  throw new Error("Saved dog did not load");
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = vestPoint(1, 230, 1);
    const to = vestPoint(15, 236, 15);
    // The wearer can wander into a neighboring chunk before shutdown (#1574).
    const saved = world.getDynamicProperty(SAVED_AT);
    const area = saved ? {
      from: { x: Math.floor(saved.x) - 2, y: from.y, z: Math.floor(saved.z) - 2 },
      to: { x: Math.floor(saved.x) + 2, y: to.y, z: Math.floor(saved.z) + 2 },
    } : { from, to };
    await world.tickingAreaManager.createTickingArea("mushroom_vest", { dimension, ...area });
    if (world.getDynamicProperty(SAVED_DOG)) return await reopen();
    world.gameRules.doMobSpawning = false;
    world.setTimeOfDay(1000);
    buildVestFloor(dimension, from, to);
    const owner = spawnSimulatedPlayer({ dimension, ...vestPoint(8.5, 231, 7.5) }, "VestOwner", GameMode.Survival);
    const guest = spawnSimulatedPlayer({ dimension, ...vestPoint(8.5, 231, 10.5) }, "VestGuest", GameMode.Survival);
    const dog = dimension.spawnEntity(YORKIE, vestPoint(8.5, 231, 9));
    await system.waitTicks(6);
    expect(dog.getComponent("minecraft:tameable")?.tame(owner), "Taming did not register");
    await system.waitTicks(6);
    await use(owner, dog, PADDED);
    expect(inventory(owner).getItem(0)?.typeId === PADDED && dog.getProperty(KIND) === "none",
      "An unharnessed dog accepted the vest");
    await use(owner, dog, MUSHROOM + "yorkie_harness");
    for (let tick = 0; tick < 30 && !dog.getProperty(MUSHROOM + "wearing_harness"); tick += 2) {
      await system.waitTicks(2);
    }
    expect(dog.getProperty(MUSHROOM + "wearing_harness"), "Owner could not attach the harness: " + JSON.stringify({
      item: inventory(owner).getItem(0)?.typeId, dog: dog.location,
      wearing: dog.getProperty(MUSHROOM + "wearing_harness"), leashable: dog.hasComponent("minecraft:leashable"),
    }));
    await use(guest, dog, PADDED);
    expect(inventory(guest).getItem(0)?.typeId === PADDED && dog.getProperty(KIND) === "none",
      "The guest equipped the owner's dog");
    const { tick, guestUsed, ownerUsed } = await offerTogether(owner, guest, dog);
    await system.waitTicks(6);
    owner.stopInteracting();
    guest.stopInteracting();
    const ownerHeld = inventory(owner).getItem(0)?.typeId;
    const guestHeld = inventory(guest).getItem(0)?.typeId;
    const vest = dog.getProperty(KIND);
    expect(!ownerHeld && guestHeld === PADDED && vest === "padded",
      "Same-tick attempts should equip only the owner's vest: "
      + JSON.stringify({ tick, guestUsed, ownerUsed, ownerHeld, guestHeld, vest }));
    await damage(dog, 10, EntityDamageCause.entityAttack, 7);
    await damage(dog, 5, EntityDamageCause.lava, 5);
    await use(owner, dog, "minecraft:leather", { obstruction: guest });
    expect(!inventory(owner).getItem(0), "Padded wear should use one leather for repair");
    await damage(dog, 10, EntityDamageCause.projectile, 7);
    await use(owner, dog, "minecraft:armadillo_scute", { bystander: guest });
    expect(dog.getProperty(KIND) === "plated" && !inventory(owner).getItem(0), "One scute should add plates");
    await damage(dog, 10, EntityDamageCause.entityAttack, 5);
    await use(guest, dog, "minecraft:shears");
    expect(dog.getProperty(KIND) === "plated", "The guest removed the owner's vest");
    await use(owner, dog, "minecraft:shears", { bystander: guest });
    const returned = Array.from({ length: inventory(owner).size }, (_, slot) => inventory(owner).getItem(slot))
      .find(item => item?.typeId === PLATED);
    expect(dog.getProperty(KIND) === "none" && returned?.getComponent("minecraft:durability")?.damage === 8,
      "Shears should return the plated vest with eight wear");
    inventory(owner).clearAll();
    await use(owner, dog, returned, { bystander: guest });
    expect(dog.getProperty(KIND) === "plated", "The returned vest should equip with its wear");
    for (let impact = 0; impact < 11; impact++) await damage(dog, 10, EntityDamageCause.entityAttack, 5);
    expect(dog.getProperty(CRACKED), "Cracked state did not become visible");
    await damage(dog, 10, EntityDamageCause.entityAttack, 9);
    await damage(dog, 10, EntityDamageCause.entityAttack, 10);
    expect(dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id, "The original Yorkie changed owner");
    // Exercise the cross-chunk lookup on every run, even if the dog stayed beside the owner.
    const landing = { x: 24.5, y: 231, z: 24.5 };
    const corner = { x: 20, y: 230, z: 20 };
    const far = { x: 28, y: 236, z: 28 };
    await world.tickingAreaManager.createTickingArea("mushroom_vest_save", { dimension, from: corner, to: far });
    buildVestFloor(dimension, corner, far);
    owner.teleport({ ...landing, z: landing.z - 2 });
    dog.teleport(landing);
    await system.waitTicks(3);
    expect(dog.location.x >= 16 && dog.location.z >= 16, "Save did not exercise a different chunk");
    world.setDynamicProperty(SAVED_AT, dog.location);
    world.setDynamicProperty(SAVED_DOG, dog.id);
    world.setDynamicProperty(SAVED_OWNER, owner.id);
    console.warn("MUSHROOM_EXPEDITION_VEST_PASS " + dog.id + " at " + JSON.stringify(dog.location));
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

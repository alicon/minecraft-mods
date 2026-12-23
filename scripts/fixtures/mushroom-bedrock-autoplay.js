import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const NAMESPACE = "mushroom_yorkie:";
const YORKIE = NAMESPACE + "mushroom_yorkie";
export const TREAT = NAMESPACE + "yorkie_treat";
const HARNESS = NAMESPACE + "yorkie_harness";
const LEAD = "minecraft:lead";
export const FLOOR = 230;
export const pause = (ticks) => system.waitTicks(ticks);
export const ownerOf = (pet) => pet.getComponent("minecraft:is_tamed")?.tamedToPlayerId;
const holderOf = (pet) => pet.getComponent("minecraft:leashable")?.leashHolder?.id;
export const prop = (pet, name) => pet.getProperty(NAMESPACE + name);
export const bag = (player) => player.getComponent("minecraft:inventory").container;

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export async function until(predicate, message, ticks = 100) {
  for (let elapsed = 0; elapsed < ticks; elapsed += 2) {
    if (predicate()) return;
    await pause(2);
  }
  throw new Error(typeof message === "function" ? message() : message);
}

async function interact(actor, pet, item, count = 1, raycast = false) {
  actor.stopInteracting();
  actor.selectedSlotIndex = 0;
  if (item) {
    actor.setItem(new ItemStack(item, count), 0, true);
  } else {
    bag(actor).setItem(0);
  }
  await pause(3);
  if (!raycast) {
    const accepted = actor.interactWithEntity(pet);
    await pause(1);
    actor.stopInteracting();
    return accepted;
  }

  // SimulatedPlayer.interact() uses the head ray, so aim with the GameTest
  // head controller at the center of the Yorkie's 0.46-block collider.
  const originalHolder = holderOf(pet);
  let firstHit;
  let missed = 0;
  let sideSteps = 0;
  let bearing;
  for (let tick = 0; tick < 40; tick++) {
    const target = pet.location;
    actor.lookAtLocation({ ...target, y: target.y + 0.23 });
    await pause(1);
    const [hit] = actor.getEntitiesFromViewDirection({ maxDistance: 4 });
    firstHit = hit?.entity;
    if (firstHit?.id !== pet.id) {
      if (firstHit && sideSteps < 3 && tick % 6 === 5) {
        // A guest's own dog can follow them into the lane. Move off the
        // blocked sightline before issuing any native interaction.
        const from = actor.location;
        const dx = target.x - from.x;
        const dz = target.z - from.z;
        const length = Math.hypot(dx, dz);
        if (length > 0.25) {
          bearing ??= { x: dx / length, z: dz / length };
          const step = sideSteps++;
          const offset = [1.8, 1.0, -1.1][step];
          const ahead = [0.65, -1.5, -1.35][step];
          actor.moveToLocation({ x: target.x - (bearing.x * ahead + bearing.z * offset),
            y: from.y, z: target.z - (bearing.z * ahead - bearing.x * offset) });
          await pause(12);
          actor.stopMoving();
        }
      }
      continue;
    }
    const accepted = actor.interact();
    await pause(1);
    actor.stopInteracting();
    if (accepted || holderOf(pet) !== originalHolder || (item && itemCount(actor, item) !== count)) {
      if (missed || sideSteps) {
        console.warn("MUSHROOM_PLAY_INPUT_RETRY " + JSON.stringify({ tick: system.currentTick, missed, sideSteps }));
      }
      return accepted;
    }
    // A rejected simulator input can be retried only when it had no effect.
    // Success is still checked independently through the native lead and inventory.
    ++missed;
  }
  throw new Error("input: could not interact at the crosshair " + JSON.stringify({
    action: item ?? "release", eye: actor.getHeadLocation(), dog: pet.location,
    direction: actor.getViewDirection(), headRotation: actor.headRotation, velocity: pet.getVelocity(),
    targetId: pet.id, hit: firstHit?.typeId, hitId: firstHit?.id, goal: prop(pet, "home_goal"),
    rejectedInputs: missed, sideSteps,
  }));
}

export function itemCount(actor, type, label = undefined) {
  const inventory = bag(actor);
  let total = 0;
  for (let slot = 0; slot < inventory.size; ++slot) {
    const stack = inventory.getItem(slot);
    if (stack?.typeId === type && (label === undefined || stack.nameTag === label)) total += stack.amount;
  }
  return total;
}

async function placePair(pair) {
  const { actor, pet, origin } = pair;
  actor.stopMoving();
  if (actor.isFlying) actor.stopFlying();
  actor.setGameMode(GameMode.Survival);
  actor.teleport(origin);
  pet.teleport({ ...origin, x: origin.x + 1.5 });
  pet.clearVelocity();
  bag(actor).clearAll();
  await pause(3);
  if (prop(pet, "ordered_sit")) {
    await interact(actor, pet);
    await until(() => !prop(pet, "ordered_sit"), "owner could not tell a sitting pet to stand");
  }
}

export async function startPair(dimension, x, tag) {
  const origin = { x, y: FLOOR + 1, z: 6.5 };
  const actor = spawnSimulatedPlayer({ dimension, ...origin }, tag, GameMode.Survival);
  const pet = dimension.spawnEntity(YORKIE, { ...origin, x: x + 1.5 }, {
    spawnEvent: "minecraft:entity_spawned",
  });
  await pause(5);
  await interact(actor, pet, TREAT);
  await until(() => ownerOf(pet) === actor.id, "first treat did not tame the newly spawned pet");
  await interact(actor, pet, HARNESS);
  await until(() => prop(pet, "wearing_harness") === true, "owner could not equip the harness");
  return { actor, pet, origin };
}

async function food(pair, creative, injured) {
  const { actor, pet } = pair;
  const startTick = system.currentTick;
  const health = pet.getComponent("minecraft:health");
  health.setCurrentValue(injured ? 14 : health.effectiveMax);
  const before = health.currentValue;
  const startedFullHealth = before === health.effectiveMax;
  actor.setGameMode(creative ? GameMode.Creative : GameMode.Survival);
  const used = await interact(actor, pet, TREAT, 2);
  check(Boolean(used), "treat interaction was not accepted by the dog");
  const expected = Math.min(before + 3, health.effectiveMax);
  await until(() => health.currentValue === expected && itemCount(actor, TREAT) === (creative ? 2 : 1),
    `treat outcome differed from health ${expected} and ${creative ? 2 : 1} treats left (interaction ${used})`);
  check(!prop(pet, "ordered_sit"), "feeding toggled the sit order");
  return { healthBefore: before, healthAfter: health.currentValue, maxHealth: health.effectiveMax,
    treatsBefore: 2, treatsAfter: itemCount(actor, TREAT), orderedSit: prop(pet, "ordered_sit"),
    interactionAccepted: Boolean(used), startedFullHealth, startTick, endTick: system.currentTick };
}

async function followOwnerAfterRelease({ actor, pet, origin }, guest) {
  // Start the owner close to Mushroom, then walk across the platform away from the stationary guest.
  const nearDog = pet.location;
  actor.teleport({ ...nearDog, x: nearDog.x + 1, y: origin.y });
  await pause(2);
  const ownerStart = actor.location;
  const dogStart = pet.location;
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  let observation;
  actor.moveToLocation({ ...ownerStart, x: ownerStart.x + 10 });
  try {
    await until(() => {
      const dog = pet.location;
      const owner = actor.location;
      const unleashed = pet.getComponent("minecraft:leashable")?.isLeashed === false;
      check(unleashed && ownerOf(pet) === actor.id && prop(pet, "wearing_harness"),
        "lead, owner or harness changed during owner follow");
      observation = { ownerAdvance: owner.x - ownerStart.x, dogAdvance: dog.x - dogStart.x,
        ownerDistance: distance(dog, owner), unleashed };
      if (guest) observation.guestDistance = distance(dog, guest.location);
      return observation.ownerAdvance >= 8 && observation.dogAdvance >= 4.5 && observation.ownerDistance <= 3
        && (!guest || observation.guestDistance >= 4);
    }, "dog did not catch up to its owner after lead release", 160);
  } catch (error) {
    throw new Error(error.message + " " + JSON.stringify(observation));
  } finally {
    actor.stopMoving();
  }
  return observation;
}

async function leashWalk(pair, walker, guest, blocker) {
  const { actor, pet, origin } = pair;
  if (guest) {
    walker.teleport({ ...origin, z: origin.z + 1 });
    bag(walker).clearAll();
  }
  const initialZ = pet.location.z;
  const accepted = await interact(walker, pet, LEAD, 1, true);
  await until(() => holderOf(pet) === walker.id, "player could not attach a lead to the harness").catch((error) => {
    const component = pet.getComponent("minecraft:leashable");
    throw new Error(error.message + " " + JSON.stringify({
      accepted, guest, actor: walker.location, pet: pet.location, mode: walker.getGameMode(),
      harness: prop(pet, "wearing_harness"), leashed: component?.isLeashed, holder: component?.leashHolderEntityId,
      leadCount: itemCount(walker, LEAD), view: walker.getViewDirection(),
    }));
  });
  const leadsAfterAttach = itemCount(walker, LEAD);
  check(leadsAfterAttach === 0, "attaching the lead left " + leadsAfterAttach + " Survival leads");
  const walkStart = walker.location;
  walker.moveToLocation({ ...walkStart, z: walkStart.z + 9 });
  await until(() => walker.location.z >= walkStart.z + 8, "input: walker did not reach the marked path");
  const walkerAdvance = walker.location.z - walkStart.z;
  walker.stopMoving();
  await until(() => pet.location.z > initialZ + 0.8, "dog stayed behind while its walker moved away");
  check(holderOf(pet) === walker.id && ownerOf(pet) === actor.id, "lead or owner changed during the walk");
  const dogPosition = pet.location;
  walker.teleport({ x: dogPosition.x, y: origin.y, z: dogPosition.z + 1.8 });
  const health = pet.getComponent("minecraft:health");
  health.setCurrentValue(health.effectiveMax - 3);
  const healthBefore = health.currentValue;
  let blockerHealth;
  if (blocker) {
    // Recreate the guest's own dog occupying the sightline before the meal.
    const besideWalker = walker.location;
    blocker.teleport({ ...besideWalker, x: besideWalker.x + 1 });
    await interact(walker, blocker);
    await until(() => prop(blocker, "ordered_sit"), "the bystander dog could not sit for the overlap setup");
    const target = pet.location;
    blocker.teleport({ x: target.x, y: origin.y, z: target.z + 0.32 });
    walker.teleport({ x: target.x, y: origin.y, z: target.z + 2.6 });
    walker.lookAtLocation({ ...target, y: target.y + 0.23 });
    await pause(2);
    const [first] = walker.getEntitiesFromViewDirection({ maxDistance: 4 });
    check(first?.entity.id === blocker.id, "the bystander was outside the staged sightline");
    blockerHealth = blocker.getComponent("minecraft:health").currentValue;
    console.warn("MUSHROOM_PLAY_BYSTANDER " + JSON.stringify({ target: pet.id, blocker: blocker.id, tick: system.currentTick }));
  }
  const fed = await interact(walker, pet, TREAT, 1, true);
  await until(() => health.currentValue === health.effectiveMax && itemCount(walker, TREAT) === 0,
    "one treat did not heal the leashed dog and leave the walker's hand").catch((error) => {
    throw new Error(error.message + " " + JSON.stringify({
      accepted: fed, health: health.currentValue, expectedHealth: health.effectiveMax, treats: itemCount(walker, TREAT),
      walker: walker.location, dog: pet.location, holderIsWalker: holderOf(pet) === walker.id,
    }));
  });
  if (blocker) {
    check(blockerHealth === blocker.getComponent("minecraft:health").currentValue && prop(blocker, "ordered_sit"),
      "feeding the leashed dog changed the bystander");
  }
  check(holderOf(pet) === walker.id && ownerOf(pet) === actor.id && prop(pet, "wearing_harness"),
    "feeding changed the lead holder, harness or owner");
  const observation = {
    walkerRole: guest ? "guest" : "owner", walkerAdvance,
    dogAdvance: dogPosition.z - initialZ, leadsAfterAttach, healthBefore,
    healthAfter: health.currentValue, maxHealth: health.effectiveMax, treatsAfter: itemCount(walker, TREAT),
    walkerHeldLead: holderOf(pet) === walker.id, ownerRetained: ownerOf(pet) === actor.id,
    harnessRetained: prop(pet, "wearing_harness"),
  };
  if (blocker) {
    observation.bystander = { healthBefore: blockerHealth,
      healthAfter: blocker.getComponent("minecraft:health").currentValue, orderedSit: prop(blocker, "ordered_sit") };
  }
  // Release the actual leash through native entity interaction. The attach
  // above already verifies the first-person ray and checks its native outcome.
  const released = await interact(walker, pet);
  await until(() => !pet.getComponent("minecraft:leashable").isLeashed,
    "player could not detach the lead after the walk").catch((error) => {
    throw new Error(error.message + " " + JSON.stringify({
      released, guest, walker: walker.location, dog: pet.location, holderIsWalker: holderOf(pet) === walker.id,
      selectedSlot: walker.selectedSlotIndex, heldItem: bag(walker).getItem(walker.selectedSlotIndex)?.typeId,
      harness: prop(pet, "wearing_harness"), sit: prop(pet, "ordered_sit"), goal: prop(pet, "home_goal"),
    }));
  });
  check(ownerOf(pet) === actor.id, "the lead changed ownership");
  // A released lead drops at the dog and can otherwise be picked up during a later walk.
  await until(() => {
    const dropped = pet.dimension.getEntities({ type: "minecraft:item", location: pet.location, maxDistance: 4 })
      .find(entity => entity.getComponent("minecraft:item")?.itemStack.typeId === LEAD);
    if (dropped) walker.teleport(dropped.location);
    return itemCount(walker, LEAD) === 1 || (guest && itemCount(actor, LEAD) === 1);
  }, "input: released lead was not recovered by either nearby player");
  const ownerFollow = await followOwnerAfterRelease(pair, guest ? walker : undefined);
  return { ...observation, leadReleased: !pet.getComponent("minecraft:leashable").isLeashed,
    leadsRecovered: Math.max(itemCount(walker, LEAD), guest ? itemCount(actor, LEAD) : 0), ownerFollow };
}

async function fetchToy(pair, chew, label) {
  const { actor, pet } = pair;
  const item = NAMESPACE + (chew ? "yorkie_chew_toy" : "yorkie_ball");
  const stack = new ItemStack(item);
  stack.nameTag = label;
  actor.setItem(stack, 0, true);
  actor.setRotation({ x: 10, y: -90 });
  const used = actor.useItemInSlot(0);
  await until(() => itemCount(actor, item, label) === 0, `toy did not leave hand (interaction ${used})`);
  const afterThrow = itemCount(actor, item, label);
  await until(() => itemCount(actor, item, label) === 1, "the dog did not return one original toy", 220);
  const dogHasToy = !!pet.getComponent("minecraft:inventory").container.getItem(0);
  check(!dogHasToy, "toy remained in both inventories");
  const loose = pet.dimension.getEntities({ type: "minecraft:item", location: actor.location, maxDistance: 18 })
    .some((entity) => entity.getComponent("minecraft:item")?.itemStack.nameTag === label);
  check(!loose, "an extra copy of the returned toy remained on the ground");
  return { item, label, afterThrow, returned: itemCount(actor, item, label), dogHasToy, loose };
}

async function flightDuringSleep(pair, far) {
  const { actor, pet, origin } = pair;
  const bed = { x: Math.floor(origin.x) + 2, y: origin.y, z: Math.floor(origin.z) };
  pet.dimension.setBlockType(bed, NAMESPACE + "dog_bed");
  pet.teleport({ x: bed.x + 0.5, y: bed.y + 3 / 16, z: bed.z + 0.5 });
  world.setTimeOfDay(14500);
  try {
    const pose = () => ({
      tick: system.currentTick, goal: prop(pet, "home_goal"), grounded: pet.isOnGround,
      position: pet.location, velocity: pet.getVelocity(),
    });
    let approach;
    await until(() => {
      const goal = prop(pet, "home_goal");
      if (goal === "bed") approach ??= pose();
      return goal === "sleep";
    }, () => "the dog did not settle on the bed " + JSON.stringify({ bed, approach, final: pose() }));
    const settled = pet.location;
    const facing = pet.getRotation().y;
    actor.setGameMode(GameMode.Creative);
    actor.fly();
    actor.teleport({ ...origin, y: origin.y + (far ? 32 : 11) });
    await until(() => actor.isFlying, "the Creative actor did not enter flight");
    let sleepSamples = 0;
    for (let tick = 0; tick < 24; tick += 2) {
      const asleep = prop(pet, "home_goal") === "sleep" && prop(pet, "flight_mode") === "ground"
        && Math.hypot(pet.location.x - settled.x, pet.location.y - settled.y, pet.location.z - settled.z) < 0.05
        && Math.abs(pet.getRotation().y - facing) < 0.1;
      if (!asleep) {
        throw new Error("sleep/flight observation " + JSON.stringify({
          tick: system.currentTick, time: world.getTimeOfDay(), goal: prop(pet, "home_goal"), flight: prop(pet, "flight_mode"),
          start: settled, position: pet.location, velocity: pet.getVelocity(), facing, currentYaw: pet.getRotation().y,
          health: pet.getComponent("minecraft:health").currentValue, owner: actor.location,
          support: pet.dimension.getBlock(pet.location)?.typeId, bed: pet.dimension.getBlock(bed)?.typeId,
          monsters: pet.dimension.getEntities({ families: ["monster"], location: pet.location, maxDistance: 8 }).map(e => e.typeId),
        }));
      }
      ++sleepSamples;
      await pause(2);
    }
    world.setTimeOfDay(1000);
    actor.teleport({ ...origin, y: origin.y + 11 });
    await until(() => prop(pet, "flight_mode") === "flying", "the dog did not resume flight follow at dawn");
    const dawnFlight = prop(pet, "flight_mode");
    actor.stopFlying();
    actor.teleport(origin);
    await until(() => prop(pet, "flight_mode") === "ground" && pet.isOnGround, "the dog did not land");
    return { sleepSamples, dawnFlight, landed: pet.isOnGround };
  } finally {
    world.setTimeOfDay(1000);
    pet.dimension.setBlockType(bed, "minecraft:air");
  }
}

export function startPlayTimer(details) {
  // The smoke runner measures between BDS log stamps. Exclude time spent writing START.
  console.warn("MUSHROOM_PLAY_START " + JSON.stringify(details));
  return Date.now();
}

export function startAutoplay(seconds, seed, onlyCase) {
  world.afterEvents.worldLoad.subscribe(async () => {
    let randomState = seed >>> 0;
    let active = { case: "setup", phase: "setup" };
    let round = 0;
    const counts = {};
    const random = () => {
      randomState = (Math.imul(1664525, randomState) + 1013904223) >>> 0;
      return randomState / 4294967296;
    };

    try {
      const dimension = world.getDimension("overworld");
      // Earlier probes leave beds and dogs in the saved world. Give these walks their own platform.
      const from = { x: 256, y: FLOOR, z: 0 };
      const to = { x: from.x + 48, y: FLOOR + 34, z: 21 };
      await world.tickingAreaManager.createTickingArea("mushroom_autoplay", { dimension, from, to });
      const arena = new BlockVolume(from, to);
      const [stray] = dimension.getEntities({ type: YORKIE, location: from, volume: arena.getSpan() });
      if (stray) throw new Error(`autoplay platform already contains a Yorkie from another scenario: ${stray.id}`);
      dimension.fillBlocks(new BlockVolume(from, { ...to, y: FLOOR }), "minecraft:stone");
      world.gameRules.doMobSpawning = false;
      world.setTimeOfDay(1000);
      const pairs = [await startPair(dimension, from.x + 5.5, "MushroomWalkerA"),
        await startPair(dimension, from.x + 26.5, "MushroomWalkerB")];
      const cases = [
        ["survival-feed", (pair, _, variant) => food(pair, false, variant)],
        ["creative-feed", (pair, _, variant) => food(pair, true, variant)],
        ["owner-walk", (pair) => leashWalk(pair, pair.actor, false)],
        ["guest-walk", (pair, other, variant) => leashWalk(pair, other.actor, true, variant ? other.pet : undefined)],
        ["fetch", (pair, _, variant) => fetchToy(pair, variant, `Autoplay toy ${seed}-${round}`)],
        ["sleep-flight", (pair, _, variant) => flightDuringSleep(pair, variant)],
      ].filter(([name]) => !onlyCase || name === onlyCase);
      const start = startPlayTimer({ seed, seconds, tick: system.currentTick });
      let cycle = [];
      do {
        if (!cycle.length) cycle = [...cases];
        const [name, run] = cycle.splice(Math.floor(random() * cycle.length), 1)[0];
        const index = Math.floor(random() * pairs.length);
        const first = !counts[name];
        const needsCoverage = name === "survival-feed" || name === "creative-feed" || (!onlyCase && name === "guest-walk");
        const variant = random() < 0.5 || (first && needsCoverage);
        const pair = pairs[index];
        const other = pairs[1 - index];
        active = { case: name, phase: "setup", round: ++round, index, variant, tick: system.currentTick };
        console.warn("MUSHROOM_PLAY_ACTION " + JSON.stringify(active));
        await placePair(other);
        await placePair(pair);
        active.phase = "gameplay";
        const observation = await run(pair, other, variant);
        for (const { actor, pet } of pairs) {
          check(pet.isValid && ownerOf(pet) === actor.id, "a dog disappeared or changed owners");
          check(!(prop(pet, "ordered_sit") && prop(pet, "flight_mode") === "flying"), "a sitting dog flew");
          check(!(prop(pet, "home_goal") === "sleep" && prop(pet, "flight_mode") !== "ground"), "a sleeping dog left the ground");
        }
        counts[name] = (counts[name] ?? 0) + 1;
        console.warn("MUSHROOM_PLAY_RESULT " + JSON.stringify({ round, case: name, tick: system.currentTick, observation }));
      } while (Date.now() - start < seconds * 1000 || cycle.length);
      console.warn("MUSHROOM_PLAY_PASS " + JSON.stringify({
        seed, rounds: round, elapsedSeconds: (Date.now() - start) / 1000, tick: system.currentTick, counts,
      }));
    } catch (error) {
      const message = error?.message ?? String(error);
      const phase = message.startsWith("input:") ? "input" : active.phase;
      console.error("MUSHROOM_TEST_FAIL " + JSON.stringify({ seed, ...active, phase, error: message }));
    }
  });
}

import { BlockVolume, GameMode, system, WeatherType, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const SIT = "mushroom_yorkie:ordered_sit";
const HOME = "mushroom_yorkie:home_goal";
const at = (x, y = 241, z = 9.5) => ({ x: 560 + x, y, z });
const volume = (x1, y1, z1, x2, y2, z2) => new BlockVolume(at(x1, y1, z1), at(x2, y2, z2));
const dock = at(10.5);

async function waitFor(predicate, failure, ticks = 80) {
  // Trail hold can last one tick before Mushroom regains the dry dock.
  for (let tick = 0; tick < ticks; tick++) {
    if (predicate()) return;
    await system.waitTicks(1);
  }
  throw new Error(failure());
}

function riding(entity, boat) {
  return entity.getComponent("minecraft:riding")?.entityRidingOn.id === boat.id;
}

async function use(player, target) {
  player.stopInteracting();
  await system.waitTicks(5);
  player.interactWithEntity(target);
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    await world.tickingAreaManager.createTickingArea("mushroom_boat_fixture", {
      dimension, from: at(0, 237, 0), to: at(19, 247, 17),
    });
    world.gameRules.doMobSpawning = false;
    world.gameRules.doWeatherCycle = false;
    dimension.setWeather(WeatherType.Clear);
    world.setTimeOfDay(1000);
    dimension.fillBlocks(volume(1, 237, 2, 18, 237, 16), "minecraft:stone");
    dimension.fillBlocks(volume(2, 238, 3, 9, 240, 15), "minecraft:water");
    dimension.fillBlocks(volume(10, 238, 2, 18, 240, 16), "minecraft:stone");
    dimension.fillBlocks(volume(1, 238, 2, 9, 240, 2), "minecraft:stone");
    dimension.fillBlocks(volume(1, 238, 16, 9, 240, 16), "minecraft:stone");
    dimension.fillBlocks(volume(1, 238, 3, 1, 240, 15), "minecraft:stone");

    const owner = spawnSimulatedPlayer({ dimension, ...dock }, "BoatOwner", GameMode.Survival);
    const guest = spawnSimulatedPlayer({ dimension, ...at(10.5, 241, 8.5) }, "BoatGuest", GameMode.Survival);
    const dog = dimension.spawnEntity(YORKIE, at(10.85, 241, 10.3));
    if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Could not tame boat fixture dog");
    const health = dog.getComponent("minecraft:health").currentValue;
    const original = dog.id;
    const boat = dimension.spawnEntity("minecraft:boat", at(8.5));
    boat.setRotation({ x: 0, y: 0 });
    const seats = boat.getComponent("minecraft:rideable");
    const state = () => JSON.stringify({
      dog: dog.location, sit: dog.getProperty(SIT), goal: dog.getProperty(HOME), wet: dog.isInWater, owner: owner.location,
      boat: boat.location, yaw: boat.getRotation().y, seatCount: seats.seatCount,
      seats: seats.getSeats().map(seat => ({ position: seat.position, min: seat.minRiderCount, max: seat.maxRiderCount })),
      riderTypes: seats.getRiders().map((rider) => rider.typeId),
    });
    await use(guest, boat);
    await waitFor(() => riding(guest, boat), () => "Guest could not board " + state());
    await system.waitTicks(20);
    if (riding(dog, boat)) throw new Error("Mushroom boarded a boat with only a guest " + state());
    seats.ejectRider(guest);
    guest.teleport(at(14.5));

    owner.getComponent("minecraft:inventory").container.setItem(owner.selectedSlotIndex, undefined);
    await use(owner, dog);
    await waitFor(() => dog.getProperty(SIT) === true, () => "Mushroom did not sit before the owner boarded " + state());
    await use(owner, boat);
    await waitFor(() => riding(owner, boat), () => "Owner could not board " + state());
    await system.waitTicks(20);
    if (riding(dog, boat)) throw new Error("A sitting Mushroom boarded the owner's boat " + state());
    await use(guest, boat);
    if (!riding(guest, boat)) {
      guest.teleport(at(10.5, 241, 8.5));
      await use(guest, boat);
    }
    await waitFor(() => riding(guest, boat), () => "Guest could not take the second seat " + state());
    await use(owner, dog);
    await waitFor(() => dog.getProperty(SIT) === false, () => "Mushroom would not stand from the dock " + state());
    await system.waitTicks(20);
    if (riding(dog, boat) || !riding(guest, boat)) throw new Error("Mushroom displaced the guest " + state());

    const obstruction = volume(9, 241, 8, 9, 241, 10);
    dimension.fillBlocks(obstruction, "minecraft:stone");
    seats.ejectRider(guest);
    guest.teleport(at(14.5));
    await system.waitTicks(25);
    if (riding(dog, boat)) throw new Error("Mushroom boarded through a low solid overhang " + state());
    console.warn("MUSHROOM_BOAT_SIT_GUEST_AND_OVERHANG_RESPECTED");

    // Approach the edge diagonally. A paw can still be on the dock when the
    // center passes the lip. Keep the boat out of reach during this check.
    dog.teleport(at(10.13, 241, 12.5));
    dog.clearVelocity();
    await system.waitTicks(2);
    const drift = dog.getVelocity();
    dog.applyImpulse({ x: -0.16 - drift.x, y: 0, z: -0.185 - drift.z });
    await waitFor(() => dog.getProperty(HOME) === "trail", () => "No trail warning at the dock " + state(), 20);
    await waitFor(() => dog.isOnGround && !dog.isInWater && dog.location.x >= at(10).x,
      () => "Mushroom did not regain the dry dock " + state(), 6);
    console.warn("MUSHROOM_BOAT_TRAIL_HOLD");

    dimension.fillBlocks(obstruction, "minecraft:air");
    // Start on the dry bank within three blocks of the hull. The far seat
    // extends beyond that radius because its offset is measured from the boat.
    dog.teleport(at(10.9, 241, boat.location.z - 1));
    dog.clearVelocity();
    await waitFor(() => riding(dog, boat), () => "Mushroom did not join the owner's clear boat " + state());
    await system.waitTicks(12);
    if (dog.getProperty(HOME) !== "idle") throw new Error("The trail warning persisted on board " + state());
    if (dog.isInWater || !riding(owner, boat)) throw new Error("Mushroom was wet in the floating boat " + state());
    console.warn("MUSHROOM_BOAT_OWNER_JOINED");

    await use(owner, dog);
    await waitFor(() => dog.getProperty(SIT) === true, () => "Mushroom did not sit in the dry seat " + state());
    seats.ejectRider(owner);
    owner.teleport(dock);
    await system.waitTicks(24);
    if (!riding(dog, boat) || dog.isInWater || !dog.getProperty(SIT)) {
      throw new Error("Mushroom lost his dry sit after the owner stepped ashore " + state());
    }
    console.warn("MUSHROOM_BOAT_DRY_SIT");

    await use(owner, dog);
    await waitFor(() => !riding(dog, boat) && dog.isOnGround && !dog.isInWater && dog.location.x >= at(10).x,
      () => "The following Mushroom did not leave the boat for the clear dry bank " + state());
    await system.waitTicks(80);
    if (riding(dog, boat) || dog.isInWater || dog.id !== original
      || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id
      || dog.getComponent("minecraft:health").currentValue !== health) {
      throw new Error("The original pet did not stay safely ashore " + state());
    }
    console.warn("MUSHROOM_BOAT_PASS");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error) + "\n" + (error.stack ?? ""));
  }
});

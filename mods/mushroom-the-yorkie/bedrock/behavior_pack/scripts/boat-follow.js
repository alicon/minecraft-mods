import { GameMode, InvalidEntityError, system, world } from "@minecraft/server";
import { dryCampFooting } from "./expedition-footing.js";
import { blockAt, distanceSquared } from "./home-blocks.js";
import { keepOffExitedCart } from "./minecart-exit.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage } from "./yorkie.js";

const BOAT = "minecraft:boat";
const DOCK_RANGE = 3;
const HALF_WIDTH = 0.21;
const HEIGHT = 0.46;
const YORKIE_BOAT_SEAT_ADJUSTMENT = 0.375;

function clearBody(dimension, feet) {
  for (const x of [-HALF_WIDTH, HALF_WIDTH]) {
    for (const z of [-HALF_WIDTH, HALF_WIDTH]) {
      const lower = blockAt(dimension, { x: feet.x + x, y: feet.y, z: feet.z + z });
      const upper = blockAt(dimension, { x: feet.x + x, y: feet.y + HEIGHT, z: feet.z + z });
      if (!(lower?.isAir || lower?.typeId === "minecraft:water" || lower?.typeId === "minecraft:flowing_water")
        || !upper?.isAir) return false;
    }
  }
  return true;
}

function clearDockPath(dimension, from, to) {
  if (Math.abs(from.y - to.y) > 0.75 || !clearBody(dimension, from) || !clearBody(dimension, to)) return false;
  const steps = Math.ceil(Math.hypot(to.x - from.x, to.z - from.z) * 8);
  for (let step = 0; step < steps; step++) {
    const fraction = step / steps;
    if (!clearBody(dimension, {
      x: from.x + (to.x - from.x) * fraction,
      y: Math.max(from.y, to.y),
      z: from.z + (to.z - from.z) * fraction,
    })) return false;
  }
  return true;
}

function seatAt(boat, position) {
  const angle = boat.getRotation().y * Math.PI / 180;
  const { x, y, z } = boat.location;
  return {
    x: x + position.x * Math.cos(angle) - position.z * Math.sin(angle),
    y: y + position.y + YORKIE_BOAT_SEAT_ADJUSTMENT,
    z: z + position.x * Math.sin(angle) + position.z * Math.cos(angle),
  };
}

function canBoard(pup, boat, owner) {
  if (!pup.isOnGround && !pup.isInWater) return undefined;
  const rideable = boat.getComponent("minecraft:rideable");
  if (!rideable || rideable.seatCount !== 2) return undefined;
  const riders = rideable.getRiders();
  if (riders.length !== 1 || riders[0].id !== owner.id) return undefined;
  const countWithDog = riders.length + 1;
  const seats = rideable.getSeats().filter(seat => seat.minRiderCount <= countWithDog && seat.maxRiderCount >= countWithDog);
  // The board range is measured to the hull. The engine chooses the free
  // seat, so check the path all the way to each position it can use.
  if (!seats.length || !seats.every(({ position }) =>
    clearDockPath(pup.dimension, pup.location, seatAt(boat, position)))) return undefined;
  return rideable;
}

function leaveAtBank(pup, boat, owner) {
  if (!owner.isOnGround || owner.isInWater || owner.getComponent("minecraft:riding")) return;
  const { x, y, z } = owner.location;
  const center = { x: Math.floor(x) + 0.5, y: Math.floor(y), z: Math.floor(z) + 0.5 };
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1], [0, 0]]) {
    const spot = { x: center.x + dx, y: center.y, z: center.z + dz };
    // Step past the hull so the engine does not immediately pull him back in.
    if (distanceSquared(boat.location, spot) < 1.4 ** 2 || distanceSquared(pup.location, spot) > DOCK_RANGE ** 2
      || !dryCampFooting(pup.dimension, spot) || !clearDockPath(pup.dimension, pup.location, spot)) continue;
    boat.getComponent("minecraft:rideable")?.ejectRider(pup);
    pup.tryTeleport(spot, { checkForBlocks: true, keepVelocity: false });
    return;
  }
}

function followByBoat(pup) {
  const owner = pup.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  // Waiting at a dangerous edge stops walking. A clear seat in the
  // owner's boat is still safe, and the trail guard releases once riding.
  const goal = pup.getProperty(storage("home_goal"));
  if (!owner?.isValid || owner.dimension.id !== pup.dimension.id || owner.isFlying
    || owner.getGameMode() === GameMode.Spectator || pup.getProperty(storage("ordered_sit"))
    || pup.getProperty(WALKING_AFTER_STAY) || (goal !== "idle" && goal !== "trail")
    || pup.getProperty(storage("fetch_busy")) || pup.getProperty(storage("woodland_chase"))
    || pup.getProperty(FLIGHT_MODE) !== "ground" || pup.getComponent("minecraft:leashable")?.isLeashed) return;
  const ownerBoat = owner.getComponent("minecraft:riding")?.entityRidingOn;
  const pupRide = pup.getComponent("minecraft:riding")?.entityRidingOn;
  if (pupRide) {
    if (pupRide.typeId === BOAT && !ownerBoat) leaveAtBank(pup, pupRide, owner);
  } else if (ownerBoat?.typeId === BOAT && distanceSquared(pup.location, ownerBoat.location) <= DOCK_RANGE ** 2) {
    canBoard(pup, ownerBoat, owner)?.addRider(pup);
  }
}

export function startBoatFollow() {
  system.runInterval(() => {
    for (const id of ["overworld", "nether", "the_end"]) {
      for (const pup of world.getDimension(id).getEntities({ type: YORKIE })) {
        try {
          keepOffExitedCart(pup);
          followByBoat(pup);
        } catch (error) {
          if (!(error instanceof InvalidEntityError)) throw error;
        }
      }
    }
  }, 5);
}

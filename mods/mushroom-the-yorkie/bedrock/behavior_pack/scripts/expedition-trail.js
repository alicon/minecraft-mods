import { GameMode, InvalidEntityError, Player, system, world } from "@minecraft/server";
import { dryCampFooting, dryCausewayEntrance, dryTrailRecovery, unsafeTrailStep } from "./expedition-footing.js";
import { distanceSquared, hasDrySupport } from "./home-blocks.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage } from "./yorkie.js";

const HOME = storage("home_goal");
const ORDERED_SIT = storage("ordered_sit");
const TICKS_PER_CHECK = 2;
const warnings = new Map();

function canWalk(dog, handler) {
  if (!(handler instanceof Player) || !handler.isValid || handler.dimension.id !== dog.dimension.id
    || !dog.isOnGround || dog.isInWater || dog.getProperty(ORDERED_SIT) || dog.getProperty(WALKING_AFTER_STAY)
    || dog.getProperty(FLIGHT_MODE) !== "ground" || dog.getProperty(storage("fetch_busy"))
    || dog.getProperty(storage("woodland_chase")) || dog.getComponent("minecraft:riding")) return false;
  const mode = handler.getGameMode();
  return mode !== GameMode.Creative && mode !== GameMode.Spectator;
}

function walkingToward(dog, handler, holding, velocity) {
  const { x, z } = holding
    ? { x: handler.location.x - dog.location.x, z: handler.location.z - dog.location.z }
    : velocity;
  if (Math.hypot(x, z) < 0.06) return undefined;
  return Math.abs(x) >= Math.abs(z) ? { dx: Math.sign(x), dz: 0 } : { dx: 0, dz: Math.sign(z) };
}

function guideOntoCauseway(dog, route, velocity) {
  const { x, y, z } = dog.location;
  while (route.length && Math.hypot(route[0].x - x, route[0].z - z) < 0.2) route.shift();
  const spot = route[0];
  if (!spot || spot.y !== Math.floor(y) || !dryCampFooting(dog.dimension, spot)) return false;
  dog.applyImpulse({ x: (spot.x - x) * 0.22 - velocity.x, y: 0, z: (spot.z - z) * 0.22 - velocity.z });
  return true;
}

function updateTrail(dog) {
  const home = dog.getProperty(HOME);
  const holding = home === "trail";
  if (home !== "idle" && !holding) {
    warnings.delete(dog.id);
    return;
  }
  const lead = dog.getComponent("minecraft:leashable");
  const handler = lead?.isLeashed ? lead.leashHolder : dog.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  if (!canWalk(dog, handler)) {
    if (holding) dog.triggerEvent(storage("home_idle"));
    warnings.delete(dog.id);
    return;
  }
  const velocity = dog.getVelocity();
  const direction = walkingToward(dog, handler, holding, velocity);
  const former = warnings.get(dog.id);
  const { x, y, z } = dog.location;
  const sameHandler = former?.handler === handler.id && distanceSquared(handler.location, former.at) <= 4;
  if (former?.route) {
    if (sameHandler && !lead?.isLeashed && !handler.isInWater && hasDrySupport(handler.dimension, handler.location)
      && guideOntoCauseway(dog, former.route, velocity)) return;
    warnings.delete(dog.id);
  }
  let approachingEdge = false;
  if (direction) {
    const position = direction.dx ? x : z;
    const sign = direction.dx || direction.dz;
    const edge = Math.floor(position) + (sign > 0 ? 1 : 0);
    const speed = Math.abs(direction.dx ? velocity.x : velocity.z);
    // Brief sideways leash motion may settle before it would reach the edge.
    approachingEdge = Math.abs(edge - position) <= Math.max(0.5, speed * TICKS_PER_CHECK + 0.1);
  }
  const checking = sameHandler && !former.route
    ? former : direction && {
      ...direction,
      step: { x: Math.floor(x) + direction.dx, y: Math.floor(y), z: Math.floor(z) + direction.dz },
      approachingEdge,
      handler: handler.id,
      at: handler.location,
    };
  const closeToHandler = direction && distanceSquared(dog.location, handler.location) < 2 ** 2;
  const shouldCheck = direction && checking && (!closeToHandler || checking.approachingEdge);
  const handlerOnDryGround = shouldCheck && checking.approachingEdge
    && !handler.isInWater && hasDrySupport(handler.dimension, handler.location);
  if (!shouldCheck || !unsafeTrailStep(
    dog.dimension, checking.step, checking.dx, checking.dz, checking.approachingEdge, handlerOnDryGround
  )) {
    if (holding) dog.triggerEvent(storage("home_idle"));
    warnings.delete(dog.id);
    return;
  }
  // A dog can remain grounded with its center over water and part of its
  // hitbox on the deck. Guide it inward before resuming normal follow.
  const recovery = handlerOnDryGround && dryTrailRecovery(dog.dimension, dog.location, handler.location);
  if (recovery) {
    dog.applyImpulse({ x: (recovery.x - x) * 0.22 - velocity.x, y: 0,
      z: (recovery.z - z) * 0.22 - velocity.z });
    warnings.delete(dog.id);
    return;
  }
  if (!lead?.isLeashed && !handler.isInWater) {
    const route = dryCausewayEntrance(dog.dimension, dog.location, handler.location, direction);
    if (guideOntoCauseway(dog, route, velocity)) {
      warnings.set(dog.id, { handler: handler.id, at: handler.location, route });
      if (!holding) dog.triggerEvent(storage("home_trail"));
      return;
    }
  }
  dog.applyImpulse({ x: -velocity.x, y: 0, z: -velocity.z });
  warnings.set(dog.id, checking);
  if (!holding) {
    dog.triggerEvent(storage("home_trail"));
    dog.dimension.playSound("mob.wolf.bark", dog.location, { volume: 0.75, pitch: 1.35 });
    handler.onScreenDisplay.setActionBar({ translate: "mushroom.camp.trail_unsafe" });
  }
}

export function startExpeditionTrail() {
  system.runInterval(() => {
    const loaded = new Set();
    for (const id of ["overworld", "nether", "the_end"]) {
      for (const dog of world.getDimension(id).getEntities({ type: YORKIE })) {
        loaded.add(dog.id);
        try {
          updateTrail(dog);
        } catch (error) {
          if (!(error instanceof InvalidEntityError)) throw error;
        }
      }
    }
    for (const id of warnings.keys()) {
      if (!loaded.has(id)) warnings.delete(id);
    }
  }, TICKS_PER_CHECK);
}

import { GameMode, InvalidEntityError, Player, system, world } from "@minecraft/server";
import { dryCampFooting, dryCausewayEntrance, dryTrailRecovery, unsafeTrailStep } from "./expedition-footing.js";
import { blockAt, distanceSquared, hasDrySupport } from "./home-blocks.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage } from "./yorkie.js";

const HOME = storage("home_goal");
const ORDERED_SIT = storage("ordered_sit");
// A running Yorkie can have just one grounded tick to turn away from water.
const TICKS_PER_CHECK = 1;
const warnings = new Map();

function canMoveWithHandler(dog, handler) {
  if (!(handler instanceof Player) || !handler.isValid || handler.dimension.id !== dog.dimension.id
    || dog.getProperty(ORDERED_SIT) || dog.getProperty(WALKING_AFTER_STAY)
    || dog.getProperty(FLIGHT_MODE) !== "ground" || dog.getProperty(storage("fetch_busy"))
    || dog.getProperty(storage("woodland_chase")) || dog.getComponent("minecraft:riding")) return false;
  const mode = handler.getGameMode();
  return mode !== GameMode.Creative && mode !== GameMode.Spectator;
}

function finishSwimming(dog, owner) {
  if (!owner.isOnGround || owner.isInWater || (dog.isOnGround && !dog.isInWater)) return false;
  const feet = dog.location;
  if (!dog.isInWater) {
    const below = blockAt(dog.dimension, { ...feet, y: feet.y - 1 });
    if (below?.typeId !== "minecraft:water" && below?.typeId !== "minecraft:flowing_water") return false;
  }
  const bank = { x: Math.floor(owner.location.x) + 0.5, y: Math.floor(owner.location.y),
    z: Math.floor(owner.location.z) + 0.5 };
  const dx = bank.x - feet.x;
  const dz = bank.z - feet.z;
  const rise = bank.y - feet.y;
  const distance = Math.hypot(dx, dz);
  if (distance < 0.05 || distance > 2 || rise < -0.75 || rise > 1 || !dryCampFooting(dog.dimension, bank)) return false;
  for (const fraction of [0, 0.25, 0.5, 0.75]) {
    const headroom = { x: feet.x + dx * fraction, y: bank.y, z: feet.z + dz * fraction };
    if (!blockAt(dog.dimension, headroom)?.isAir) return false;
  }
  // Finish the last stroke when native follow would stop before the nearby bank.
  const velocity = dog.getVelocity();
  const speed = Math.min(0.14, distance / 2);
  dog.applyImpulse({
    x: dx / distance * speed - velocity.x,
    y: rise > 0.05 ? Math.max(0, 0.22 - velocity.y) : 0,
    z: dz / distance * speed - velocity.z,
  });
  return true;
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

function warnTrail(dog, handler) {
  dog.triggerEvent(storage("home_trail"));
  dog.dimension.playSound("mob.wolf.bark", dog.location, { volume: 0.75, pitch: 1.35 });
  handler.onScreenDisplay.setActionBar({ translate: "mushroom.camp.trail_unsafe" });
}

// A rider is crossing on a mount, not asking the dog to swim after them.
// Keep the bank until there is a safe path or a clear seat.
function stayingDry(handler) {
  return !!handler.getComponent("minecraft:riding")
    || (!handler.isInWater && hasDrySupport(handler.dimension, handler.location));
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
  const canMove = canMoveWithHandler(dog, handler);
  if (canMove && !holding && !lead?.isLeashed && finishSwimming(dog, handler)) {
    warnings.delete(dog.id);
    return;
  }
  if (!canMove || !dog.isOnGround || dog.isInWater) {
    if (holding) dog.triggerEvent(storage("home_idle"));
    warnings.delete(dog.id);
    return;
  }
  const velocity = dog.getVelocity();
  const { x, y, z } = dog.location;
  // The dog's hitbox can still be grounded after its center crosses a wet edge.
  // Use that footing before checking the next step, even if movement has slowed.
  const recovery = dryTrailRecovery(dog.dimension, dog.location, handler.location);
  if (recovery && stayingDry(handler)) {
    dog.applyImpulse({ x: (recovery.x - x) * 0.22 - velocity.x, y: 0,
      z: (recovery.z - z) * 0.22 - velocity.z });
    warnings.delete(dog.id);
    if (!holding) warnTrail(dog, handler);
    return;
  }
  const direction = walkingToward(dog, handler, holding, velocity);
  const former = warnings.get(dog.id);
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
  // A lead can slide Mushroom away from the step he stopped for.
  // Ignore small tugs. Once he moves a block, check the same edge at his
  // new footing, even if the original warning started before the brink.
  // A sideways skid can point at water even when the owner is straight ahead on the bridge.
  // After braking, check the step toward the owner. A lead can still pull across that old edge.
  const turned = holding && !lead?.isLeashed && direction
    && (direction.dx !== former?.dx || direction.dz !== former?.dz);
  const warning = sameHandler && !former.route && !turned ? former : undefined;
  const moved = warning && distanceSquared(dog.location, warning.from) >= 1;
  const heading = warning ?? direction;
  const checking = warning && !moved ? warning : direction && {
    dx: heading.dx, dz: heading.dz,
    from: dog.location,
    step: { x: Math.floor(x) + heading.dx, y: Math.floor(y), z: Math.floor(z) + heading.dz },
    approachingEdge: moved || approachingEdge,
    handler: handler.id,
    at: handler.location,
  };
  const closeToHandler = direction && distanceSquared(dog.location, handler.location) < 2 ** 2;
  const shouldCheck = direction && checking && (!closeToHandler || checking.approachingEdge);
  const handlerStaysDry = shouldCheck && checking.approachingEdge && stayingDry(handler);
  if (!shouldCheck || !unsafeTrailStep(
    dog.dimension, checking.step, checking.dx, checking.dz, checking.approachingEdge, handlerStaysDry
  )) {
    if (holding) dog.triggerEvent(storage("home_idle"));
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
  // A taut lead pulls again between checks. Correct the drift toward the edge while the original footing is safe.
  const drift = (x - checking.from.x) * checking.dx + (z - checking.from.z) * checking.dz;
  const back = lead?.isLeashed && drift > 0 && dryCampFooting(dog.dimension, checking.from)
    ? Math.min(0.14, 0.22 * drift) : 0;
  dog.applyImpulse({ x: -velocity.x - back * checking.dx, y: 0, z: -velocity.z - back * checking.dz });
  warnings.set(dog.id, checking);
  if (!holding) warnTrail(dog, handler);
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

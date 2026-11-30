import { GameMode, InvalidEntityError, Player, system, world } from "@minecraft/server";
import { dryCampFooting, unsafeTrailStep } from "./expedition-footing.js";
import { blockAt, distanceSquared } from "./home-blocks.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage } from "./yorkie.js";

const HOME = storage("home_goal");
const ORDERED_SIT = storage("ordered_sit");
const TICKS_PER_CHECK = 2;
const warnings = new Map();

function canMoveWithHandler(dog, handler) {
  if (!(handler instanceof Player) || !handler.isValid || handler.dimension.id !== dog.dimension.id
    || dog.getProperty(ORDERED_SIT) || dog.getProperty(WALKING_AFTER_STAY)
    || dog.getProperty(FLIGHT_MODE) !== "ground" || dog.getProperty(storage("fetch_busy"))
    || dog.getProperty(storage("woodland_chase")) || dog.getComponent("minecraft:riding")) return false;
  const mode = handler.getGameMode();
  return mode !== GameMode.Creative && mode !== GameMode.Spectator;
}

function walkingToward(dog, handler, holding, velocity) {
  if (!dog.isOnGround || dog.isInWater || !canMoveWithHandler(dog, handler)
    || distanceSquared(dog.location, handler.location) < 2 ** 2) return undefined;
  const { x, z } = holding
    ? { x: handler.location.x - dog.location.x, z: handler.location.z - dog.location.z }
    : velocity;
  if (Math.hypot(x, z) < 0.06) return undefined;
  return Math.abs(x) >= Math.abs(z) ? { dx: Math.sign(x), dz: 0 } : { dx: 0, dz: Math.sign(z) };
}

function finishSwimming(dog, owner) {
  if (!canMoveWithHandler(dog, owner) || !owner.isOnGround || owner.isInWater) return;

  const feet = dog.location;
  const bank = { x: Math.floor(owner.location.x) + 0.5, y: Math.floor(owner.location.y),
    z: Math.floor(owner.location.z) + 0.5 };
  const dx = bank.x - feet.x;
  const dz = bank.z - feet.z;
  const rise = bank.y - feet.y;
  const distance = Math.hypot(dx, dz);
  if (distance < 0.05 || distance > 2 || rise < -0.75 || rise > 1) return;
  if (!dog.isInWater) {
    const below = blockAt(dog.dimension, { ...feet, y: feet.y - 1 });
    if (below?.typeId !== "minecraft:water" && below?.typeId !== "minecraft:flowing_water") return;
  }
  if (!dryCampFooting(dog.dimension, bank)) return;
  for (const fraction of [0, 0.25, 0.5, 0.75]) {
    const headroom = { x: feet.x + dx * fraction, y: bank.y, z: feet.z + dz * fraction };
    if (!blockAt(dog.dimension, headroom)?.isAir) return;
  }
  // Normal follow can stop several blocks away. Give the wet dog a short
  // stroke up the nearby lip and let native movement resolve the crossing.
  const velocity = dog.getVelocity();
  const speed = Math.min(0.14, distance / 2);
  dog.applyImpulse({
    x: dx / distance * speed - velocity.x,
    y: rise > 0.05 ? Math.max(0, 0.22 - velocity.y) : 0,
    z: dz / distance * speed - velocity.z,
  });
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
  if (home === "idle" && !lead?.isLeashed) finishSwimming(dog, handler);
  const velocity = dog.getVelocity();
  const direction = walkingToward(dog, handler, holding, velocity);
  const former = warnings.get(dog.id);
  const { x, y, z } = dog.location;
  let approachingEdge = false;
  if (direction) {
    const position = direction.dx ? x : z;
    const sign = direction.dx || direction.dz;
    const edge = Math.floor(position) + (sign > 0 ? 1 : 0);
    const speed = Math.abs(direction.dx ? velocity.x : velocity.z);
    // Brief sideways leash motion may settle before it would reach the edge.
    approachingEdge = Math.abs(edge - position) <= Math.max(0.5, speed * TICKS_PER_CHECK + 0.1);
  }
  const checking = former && handler?.id === former.handler && distanceSquared(handler.location, former.at) <= 4
    ? former : direction && {
      ...direction,
      step: { x: Math.floor(x) + direction.dx, y: Math.floor(y), z: Math.floor(z) + direction.dz },
      approachingEdge,
      handler: handler.id,
      at: handler.location,
    };
  if (!direction || !checking || !unsafeTrailStep(
    dog.dimension, checking.step, checking.dx, checking.dz, checking.approachingEdge
  )) {
    if (holding) dog.triggerEvent(storage("home_idle"));
    warnings.delete(dog.id);
    return;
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

import { GameMode, InvalidEntityError, system, world } from "@minecraft/server";
import { steerFetchFlight } from "./fetch-flight.js";
import { fetchFlightTarget } from "./fetch.js";
import { blockAt, distanceSquared } from "./home-blocks.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage, waitingForExpeditionSafety } from "./yorkie.js";

const FOLLOW_RANGE_SQUARED = 48 ** 2;
const TRAIL_DISTANCE = 1.4;
const TRAIL_HEIGHT = 0.65;
const HOVER_DISTANCE = 0.35;
const MAX_FLIGHT_SPEED = 0.62; // Blocks per tick.
const LANDING_SPEED = 0.20;
const FLIGHT_TRICK = storage("flight_trick");
const TRICK_PROGRESS = storage("flight_trick_progress");
const TRICK_DURATION = 36;
const TRICK_INTERVAL = 100;
const TRICK_RANGE_SQUARED = 4 ** 2;

function clearTrickSpace(pup) {
  const { dimension, location } = pup;
  // Check the space swept by the model about its center.
  return [-0.65, 0.65].every((x) => [-0.65, 0.65].every((z) => [-0.35, 0.95].every((y) =>
    blockAt(dimension, { x: location.x + x, y: location.y + y, z: location.z + z })?.isAir)));
}

function clearTrick(pup) {
  if (pup.getProperty(FLIGHT_TRICK) !== "none") pup.setProperty(FLIGHT_TRICK, "none");
  if (pup.getProperty(TRICK_PROGRESS) !== 0) pup.setProperty(TRICK_PROGRESS, 0);
}

function updateTrick(pup, owner, tricks, now) {
  let trick = tricks.get(pup.id);
  if (!trick) {
    clearTrick(pup);
    trick = { next: now + TRICK_INTERVAL, type: Math.random() < 0.5 ? "roll" : "loop" };
    tricks.set(pup.id, trick);
  }
  if (trick.started !== undefined) {
    const elapsed = now - trick.started;
    if (elapsed < TRICK_DURATION) {
      pup.setProperty(TRICK_PROGRESS, elapsed);
      return;
    }
    clearTrick(pup);
    delete trick.started;
  }
  if (now < trick.next) return;
  trick.next = now + TRICK_INTERVAL;
  if (distanceSquared(pup.location, owner.location) > TRICK_RANGE_SQUARED || !clearTrickSpace(pup)) return;
  pup.setProperty(FLIGHT_TRICK, trick.type);
  trick.started = now;
  trick.next += TRICK_DURATION;
  trick.type = trick.type === "roll" ? "loop" : "roll";
}

function canSteerFlight(pup, owner) {
  return owner?.isValid && owner.dimension.id === pup.dimension.id
    && !pup.getProperty(storage("ordered_sit"))
    && !pup.getProperty(WALKING_AFTER_STAY)
    && pup.getProperty(storage("home_goal")) !== "sleep"
    && !waitingForExpeditionSafety(pup)
    && !pup.getComponent("minecraft:leashable")?.isLeashed
    && !pup.getComponent("minecraft:riding")
    && distanceSquared(pup.location, owner.location) <= FOLLOW_RANGE_SQUARED;
}

function followByAir(pup, owner) {
  const position = pup.location;
  const destination = owner.location;
  const yaw = owner.getRotation().y * Math.PI / 180;
  const dx = destination.x + Math.sin(yaw) * TRAIL_DISTANCE - position.x;
  const dy = destination.y - TRAIL_HEIGHT - position.y;
  const dz = destination.z - Math.cos(yaw) * TRAIL_DISTANCE - position.z;
  const distance = Math.hypot(dx, dy, dz);

  pup.clearVelocity();
  if (distance > HOVER_DISTANCE) {
    const step = Math.min(MAX_FLIGHT_SPEED, (distance - HOVER_DISTANCE) * 0.4) / distance;
    pup.applyImpulse({ x: dx * step, y: dy * step, z: dz * step });
  }
  if (Math.hypot(dx, dz) > HOVER_DISTANCE) {
    pup.setRotation({ x: 0, y: Math.atan2(-dx, dz) * 180 / Math.PI });
  }
}

function update(pup, tricks, now) {
  const mode = pup.getProperty(FLIGHT_MODE);
  const owner = pup.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  const target = fetchFlightTarget(pup);
  const eligible = canSteerFlight(pup, owner);
  if (eligible && target && owner.getGameMode() !== GameMode.Spectator) {
    if (mode !== "flying") pup.triggerEvent(storage("flight_start"));
    tricks.delete(pup.id);
    clearTrick(pup);
    steerFetchFlight(pup, target, MAX_FLIGHT_SPEED);
    return;
  }
  if (eligible && owner.getGameMode() === GameMode.Creative && owner.isFlying) {
    if (mode !== "flying") {
      pup.triggerEvent(storage("flight_start"));
    }
    followByAir(pup, owner);
    updateTrick(pup, owner, tricks, now);
    return;
  }
  tricks.delete(pup.id);
  clearTrick(pup);
  if (mode === "flying") {
    pup.clearVelocity();
    pup.triggerEvent(storage("flight_descend"));
  } else if (mode === "landing") {
    if (pup.isOnGround || pup.isInWater || pup.getComponent("minecraft:riding")) {
      pup.triggerEvent(storage("flight_end"));
    } else {
      pup.clearVelocity();
      pup.applyImpulse({ x: 0, y: -LANDING_SPEED, z: 0 });
    }
  }
}

export function startCreativeFlight() {
  const tricks = new Map();
  system.runInterval(() => {
    const seen = new Set();
    const now = system.currentTick;
    for (const id of ["overworld", "nether", "the_end"]) {
      for (const pup of world.getDimension(id).getEntities({ type: YORKIE })) {
        try {
          update(pup, tricks, now);
          if (tricks.has(pup.id)) seen.add(pup.id);
        } catch (error) {
          if (!(error instanceof InvalidEntityError)) {
            throw error;
          }
        }
      }
    }
    for (const id of tricks.keys()) {
      if (!seen.has(id)) tricks.delete(id);
    }
  });
}

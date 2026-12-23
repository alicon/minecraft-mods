import { GameMode, InvalidEntityError, system, world } from "@minecraft/server";
import {
  CAMP_MAT, canStepTo, dryCampFooting, findRetreat, isRetreatRefuge, outsideAttackerRange, outsideClouds,
} from "./expedition-footing.js";
import { nudgeToward } from "./fetch-ground.js";
import { blockAt, centerOf, distanceSquared } from "./home-blocks.js";
import { recordedPetOf } from "./ownership.js";
import { FLIGHT_MODE, WALKING_AFTER_STAY, YORKIE, storage } from "./yorkie.js";

const ASSIGNED_CAMP = storage("expedition_camp");
const HOME_GOAL = storage("home_goal");
const FIELD_GUIDE = storage("field_guide");
const MAT_CUE = storage("camp_cue");
const ASSIGN_RADIUS = 12;
const CAMP_RANGE = 24;
const RECALL_RANGE = 2;
const STEP_TICKS = 3;
// Use the available dry path before the next pulse of lingering damage.
const ESCAPE_SPEED = 0.45;
const REPLAN_TICKS = 15;
const DAMAGE_COOLDOWN = 40;
const CREEPER_WARNING_RANGE = 7;
const ENDER_DRAGON = "minecraft:ender_dragon";
const SWOOP_HEIGHT = 5;
// Low direct hits landed with the dog over nine blocks from the body (#3025).
const SWOOP_BODY_RADIUS = 10;
const retreats = new Map();

function validMat(dimension, location) {
  return blockAt(dimension, location)?.typeId === CAMP_MAT && dryCampFooting(dimension, location);
}

function livingOwnerDog(dog, owner, center) {
  return dog?.isValid && dog.dimension.id === owner.dimension.id
    && dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id
    && dog.getComponent("minecraft:health")?.currentValue > 0
    && distanceSquared(dog.location, center) <= ASSIGN_RADIUS ** 2;
}

function markCamp(owner, mat) {
  const { dimension, location } = mat;
  const center = centerOf(mat);
  const recorded = recordedPetOf(owner);
  const dog = livingOwnerDog(recorded, owner, center) ? recorded
    : dimension.getEntities({ type: YORKIE, location: center, maxDistance: ASSIGN_RADIUS })
      .find(candidate => livingOwnerDog(candidate, owner, center));
  if (!dog) {
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.no_dog" });
  } else if (!validMat(dimension, location)) {
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.unsafe" });
  } else {
    const { x, y, z } = location;
    dog.setDynamicProperty(ASSIGNED_CAMP, JSON.stringify({ dimension: dimension.id, x, y, z }));
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.marked" });
  }
}

function savedCamp(dog) {
  const value = dog.getDynamicProperty(ASSIGNED_CAMP);
  if (typeof value !== "string") return undefined;
  let mark;
  try {
    mark = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (mark?.dimension !== dog.dimension.id || ![mark.x, mark.y, mark.z].every(Number.isInteger)) return undefined;
  const center = { x: mark.x + 0.5, y: mark.y, z: mark.z + 0.5 };
  return distanceSquared(dog.location, center) <= CAMP_RANGE ** 2 ? center : undefined;
}

function dragonHazards(dog) {
  if (dog.dimension.id !== "minecraft:the_end") return [];
  const location = dog.location;
  // Stable Script API does not expose a cloud's radius or origin. In the End
  // keep clear of nearby lingering clouds, including ones thrown by a player.
  /** @type {(import("@minecraft/server").Vector3 & { radius?: number, swoop?: boolean, cross?: { x: number, z: number } })[]} */
  const hazards = dog.dimension.getEntities({
    type: "minecraft:area_effect_cloud", location, maxDistance: CAMP_RANGE + 6,
  }).map(cloud => cloud.location);
  // Get out of damaging breath first. Otherwise watch both low Dragon
  // markers: the wings can sweep past after the head has gone ahead.
  if (outsideClouds(hazards, location)) {
    for (const dragon of dog.dimension.getEntities({
      type: ENDER_DRAGON, location, maxDistance: CAMP_RANGE,
    })) {
      const head = dragon.getHeadLocation();
      if (Math.abs(head.y - location.y) <= SWOOP_HEIGHT) {
        hazards.push({ x: head.x, y: location.y, z: head.z, swoop: true });
      }
      const body = dragon.location;
      if (Math.abs(body.y - location.y) <= SWOOP_HEIGHT) {
        const dx = location.x - body.x;
        const dz = location.z - body.z;
        const distance = Math.hypot(dx, dz);
        const velocity = dragon.getVelocity();
        const closingSpeed = distance ? (dx * velocity.x + dz * velocity.z) / distance : 0;
        // Allow one regular scan of horizontal approach, capped at a block per tick.
        const radius = SWOOP_BODY_RADIUS + STEP_TICKS * Math.max(0, Math.min(1, closingSpeed));
        // #3033: step across an oncoming Dragon's flight path, away from its centerline.
        const side = Math.sign(dx * velocity.z - dz * velocity.x) || 1;
        const speed = Math.hypot(velocity.x, velocity.z);
        const cross = closingSpeed > 0 ? { x: side * velocity.z / speed, z: -side * velocity.x / speed } : undefined;
        hazards.push({ x: body.x, y: location.y, z: body.z, radius, swoop: true, cross });
      }
    }
  }
  return hazards;
}

function canRetreat(dog, owner) {
  const mode = owner?.getGameMode();
  return dog.getComponent("minecraft:is_tamed") && mode !== GameMode.Creative && mode !== GameMode.Spectator
    && dog.getProperty(FLIGHT_MODE) === "ground" && !dog.getProperty(WALKING_AFTER_STAY)
    && !dog.getProperty(storage("ordered_sit")) && !dog.getComponent("minecraft:leashable")?.isLeashed
    && !dog.getComponent("minecraft:riding") && !dog.isInWater;
}

function activeAttackerLocation(dog, state) {
  for (const attacker of [state?.creeper, state?.attacker]) {
    if (attacker?.isValid && attacker.dimension.id === dog.dimension.id
        && attacker.getComponent("minecraft:health")?.currentValue > 0) return attacker.location;
  }
}

function visibleCreeper(dog) {
  const nearby = dog.dimension.getEntities({
    type: "minecraft:creeper", location: dog.location, maxDistance: CREEPER_WARNING_RANGE,
  });
  return nearby.sort((a, b) => distanceSquared(dog.location, a.location)
    - distanceSquared(dog.location, b.location)).find(creeper => {
    if (creeper.getComponent("minecraft:health")?.currentValue <= 0) return false;
    const start = dog.getHeadLocation();
    const head = creeper.getHeadLocation();
    const offset = { x: head.x - start.x, y: head.y - start.y, z: head.z - start.z };
    const distance = Math.hypot(offset.x, offset.y, offset.z);
    return distance === 0 || !dog.dimension.getBlockFromRay(start,
      { x: offset.x / distance, y: offset.y / distance, z: offset.z / distance },
      { maxDistance: distance, includePassableBlocks: false });
  });
}

function campRefuge(dog, marked, hazards, attacker) {
  return marked && blockAt(dog.dimension, marked)?.typeId === CAMP_MAT
    && isRetreatRefuge(dog.dimension, hazards, attacker, marked) ? marked : undefined;
}

function sendToMat(dog) {
  const owner = dog.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  if (!owner?.isValid || owner.dimension.id !== dog.dimension.id) return;
  const item = owner.getComponent("minecraft:inventory")?.container?.getItem(owner.selectedSlotIndex);
  if (item?.typeId !== FIELD_GUIDE) return;
  if (!canRetreat(dog, owner) || !dog.isOnGround || dog.getProperty(HOME_GOAL) === "sleep") {
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.cue_unavailable" });
    return;
  }
  const retreat = retreats.get(dog.id) ?? { nextPlan: 0, route: [] };
  const hazards = dragonHazards(dog);
  const attacker = visibleCreeper(dog)?.location ?? activeAttackerLocation(dog, retreat);
  const mat = campRefuge(dog, savedCamp(dog), hazards, attacker);
  if (!mat) {
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.cue_no_mat" });
    return;
  }
  const route = findRetreat(dog.dimension, dog.location, mat, hazards, attacker);
  if (distanceSquared(route.at(-1) ?? dog.location, mat) >= 0.6 ** 2) {
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.cue_blocked" });
    return;
  }
  // The owner is still nearby when giving the cue. Seed the route before
  // entering camp mode so the next tick does not mistake this for a recall.
  retreat.route = route;
  retreat.partialRoute = false;
  retreat.swoopUntil = undefined;
  retreat.nextPlan = system.currentTick + REPLAN_TICKS;
  retreats.set(dog.id, retreat);
  dog.triggerEvent(storage("home_camp"));
  owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.cue" });
}

function holdPosition(dog, braking = false) {
  if (!dog.isOnGround && !braking) return;
  const { x, z } = dog.getVelocity();
  if (x || z) dog.applyImpulse({ x: -x, y: 0, z: -z });
}

// Knockback can keep a small dog off the ground for an entire damage
// interval. Keep steering along the dry route underneath him without
// changing his vertical motion or crossing a gap.
function groundBelow(dog) {
  const floor = Math.floor(dog.location.y);
  for (const y of [floor, floor - 1]) {
    const feet = { ...dog.location, y };
    if (dog.location.y - y <= 1.25 && dryCampFooting(dog.dimension, feet)) return feet;
  }
}

function updateRetreat(dog, tick) {
  const owner = dog.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  const holding = dog.getProperty(HOME_GOAL) === "camp";
  const state = retreats.get(dog.id);
  if (!canRetreat(dog, owner)) {
    if (holding) dog.triggerEvent(storage("home_idle"));
    retreats.delete(dog.id);
    return;
  }
  const hazards = dragonHazards(dog);
  const creeper = visibleCreeper(dog);
  const attackerLocation = creeper?.location ?? activeAttackerLocation(dog, state);
  const exposed = !outsideClouds(hazards, dog.location);
  const swoop = exposed && hazards.some(hazard => hazard.swoop);
  const feet = exposed ? groundBelow(dog) : dog.isOnGround ? dog.location : undefined;
  // Stop our horizontal push on the first safe block, even mid-jump.
  if (state?.dashing && (!exposed || !feet)) holdPosition(dog, true);
  const attackerThreat = !outsideAttackerRange(attackerLocation, dog.location) || tick < (state?.hurtUntil ?? 0);
  const threatened = !!creeper || exposed || attackerThreat;
  if (!holding && !threatened) {
    if (state) retreats.delete(dog.id);
    return;
  }
  const retreat = state ?? { nextPlan: 0, route: [] };
  // A passing Dragon needs a dodge. Breath or another attacker needs the usual camp hold.
  if ((exposed && !swoop) || creeper || (attackerThreat && state?.attacker?.typeId !== ENDER_DRAGON)) {
    retreat.swoopUntil = undefined;
  } else if (swoop && (!holding || retreat.swoopUntil !== undefined)) {
    retreat.swoopUntil = tick + REPLAN_TICKS;
  }
  // A partial step only makes sense while the low body warning is active.
  if (retreat.partialRoute && !hazards.some(hazard => hazard.radius >= SWOOP_BODY_RADIUS
      && !outsideClouds([hazard], dog.location))) {
    retreat.route = [];
    retreat.partialRoute = false;
    retreat.nextPlan = 0;
  }
  if (creeper && creeper.id !== retreat.creeper?.id) {
    retreat.creeper = creeper;
    retreat.nextPlan = 0;
  }
  if (exposed && !retreat.dashing) retreat.nextPlan = 0;
  retreat.dashing = exposed && !!feet;
  retreats.set(dog.id, retreat);
  if (!holding) {
    dog.triggerEvent(storage("home_camp"));
    dog.dimension.playSound("mob.wolf.bark", dog.location, { volume: 0.75, pitch: 1.35 });
    if (owner?.dimension.id === dog.dimension.id) {
      owner.onScreenDisplay.setActionBar({ translate: "mushroom.camp.retreat" });
    }
    if (!exposed) return;
  }
  const marked = savedCamp(dog);
  const camp = campRefuge(dog, marked, hazards, attackerLocation);
  const arrived = camp && !exposed && distanceSquared(dog.location, camp) < 0.6 ** 2;
  const temporarySwoop = !marked && retreat.swoopUntil !== undefined;
  if (!threatened && (!camp || arrived || !retreat.route.length) && owner?.dimension.id === dog.dimension.id
      && owner.getComponent("minecraft:health")?.currentValue > 0
      && outsideClouds(hazards, owner.location)
      && outsideAttackerRange(attackerLocation, owner.location)
      && ((temporarySwoop && tick >= retreat.swoopUntil)
        || distanceSquared(owner.location, dog.location) <= RECALL_RANGE ** 2)) {
    dog.triggerEvent(storage("home_idle"));
    retreats.delete(dog.id);
    return;
  }
  if (!threatened && temporarySwoop) return;
  if (!feet) return;
  if (arrived) {
    holdPosition(dog, exposed);
    return;
  }
  const canStep = (from, to) => canStepTo(dog.dimension, hazards, from, to, attackerLocation);
  const sprint = exposed ? { feet, speed: ESCAPE_SPEED } : undefined;
  const cross = hazards.find(hazard => hazard.cross && !outsideClouds([hazard], feet))?.cross;
  if (cross && sprint) {
    const target = { x: feet.x + cross.x, y: feet.y, z: feet.z + cross.z };
    if (canStep(feet, target) && nudgeToward(dog, target, false, canStep, sprint)) {
      retreat.nextPlan = 0;
      return;
    }
  }
  if (tick >= retreat.nextPlan) {
    retreat.route = findRetreat(dog.dimension, feet, camp, hazards, attackerLocation);
    retreat.partialRoute = !!retreat.route.length && !outsideClouds(hazards, retreat.route.at(-1));
    retreat.nextPlan = tick + REPLAN_TICKS;
  }
  const step = retreat.route[0];
  // Close enough to the last tile can still leave the dog inside breath.
  if (step && distanceSquared(feet, step) < 0.28 ** 2 && (!exposed || retreat.route.length > 1)) {
    retreat.route.shift();
  }
  const next = retreat.route[0];
  if (!next || !canStep(feet, next) || !nudgeToward(dog, next, false, canStep, sprint)) {
    if (exposed && next) retreat.nextPlan = 0;
    holdPosition(dog, exposed);
  }
}

export function installExpeditionCamp() {
  world.afterEvents.dataDrivenEntityTrigger.subscribe(({ entity: dog }) => sendToMat(dog),
    { entityTypes: [YORKIE], eventTypes: [MAT_CUE] });
  world.afterEvents.playerPlaceBlock.subscribe(({ player, block }) => {
    if (block.typeId !== CAMP_MAT) return;
    const { dimension, location } = block;
    // Native placement may report the new block before the world queries used
    // to validate its footing see the completed placement.
    system.run(() => {
      if (!player.isValid || player.dimension.id !== dimension.id) return;
      const placed = blockAt(dimension, location);
      if (placed?.typeId === CAMP_MAT) markCamp(player, placed);
    });
  });
  world.afterEvents.entityHurt.subscribe(({ hurtEntity: dog, damage, damageSource }) => {
    if (damage <= 0) return;
    const attacker = damageSource.damagingEntity;
    const hostile = attacker?.isValid && attacker.dimension.id === dog.dimension.id
      && attacker.getComponent("minecraft:type_family")?.hasTypeFamily("monster");
    const nearbyHostile = hostile && !outsideAttackerRange(attacker.location, dog.location);
    if (!nearbyHostile && !savedCamp(dog)) return;
    const state = retreats.get(dog.id) ?? { nextPlan: 0, route: [] };
    if (hostile && state.attacker?.id !== attacker.id) {
      state.attacker = attacker;
      state.nextPlan = 0;
    }
    state.hurtUntil = system.currentTick + DAMAGE_COOLDOWN;
    retreats.set(dog.id, state);
  }, { entityTypes: [YORKIE] });
  system.runInterval(() => {
    const regular = system.currentTick % STEP_TICKS === 0;
    if (!regular && ![...retreats.values()].some(state => state.dashing)) return;
    const loaded = new Set();
    for (const id of regular ? ["overworld", "nether", "the_end"] : ["the_end"]) {
      for (const dog of world.getDimension(id).getEntities({ type: YORKIE })) {
        loaded.add(dog.id);
        if (!regular && !retreats.get(dog.id)?.dashing) continue;
        try {
          updateRetreat(dog, system.currentTick);
        } catch (error) {
          if (!(error instanceof InvalidEntityError)) throw error;
        }
      }
    }
    if (!regular) return;
    for (const id of retreats.keys()) {
      if (!loaded.has(id)) retreats.delete(id);
    }
  }, 1);
}

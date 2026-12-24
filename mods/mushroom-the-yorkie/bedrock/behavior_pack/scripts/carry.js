import { GameMode, InvalidEntityError, system, world } from "@minecraft/server";
import { dryCampFooting } from "./expedition-footing.js";
import { distanceSquared } from "./home-blocks.js";
import { YORKIE, canHandlePup, storage } from "./yorkie.js";

const SITTING = storage("ordered_sit");
const carried = new Map();

function canCarry(owner, pet) {
  return owner.isValid && pet.isValid && owner.dimension.id === pet.dimension.id
    && owner.getGameMode() !== GameMode.Spectator && distanceSquared(owner.location, pet.location) <= 9
    && canHandlePup(pet, owner)
    && pet.getProperty(SITTING)
    && !pet.getComponent("minecraft:leashable")?.isLeashed
    && !pet.getComponent("minecraft:riding")
    && owner.getComponent("minecraft:health")?.currentValue > 0;
}

function lower(pet, spot) {
  return dryCampFooting(pet.dimension, spot) && pet.tryTeleport(spot, { checkForBlocks: true, keepVelocity: false });
}

function setDown(owner, pet) {
  if (!owner.isOnGround || owner.isInWater) return false;
  const { x, y, z } = owner.location;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const spot = { x: Math.floor(x) + 0.5 + dx, y: Math.floor(y), z: Math.floor(z) + 0.5 + dz };
    if (lower(pet, spot)) return true;
  }
  return false;
}

// Keep the actual sitting dog in the owner's arms. No item, replacement entity or player definition.
function carryStep(pair) {
  const { owner, pet } = pair;
  if (!canCarry(owner, pet)) {
    // Disconnect, death or dimension change over a drop. Check the last footing again before using it.
    if (pet.isValid && pet.dimension.id === pair.dimension && pet.getProperty(SITTING)
        && !pet.getComponent("minecraft:riding") && !pet.getComponent("minecraft:leashable")?.isLeashed) {
      lower(pet, pair.ground);
    }
    return false;
  }
  if (!owner.isSneaking) pair.ready = true;
  if (pair.ready && owner.isSneaking) {
    pair.ready = false;
    if (setDown(owner, pet)) {
      owner.onScreenDisplay.setActionBar({ translate: "mushroom.carry.down" });
      return false;
    }
    owner.onScreenDisplay.setActionBar({ translate: "mushroom.carry.wait" });
  }
  const { x, y, z } = owner.location;
  if (owner.isOnGround && !owner.isInWater) {
    const feet = { x: Math.floor(x) + 0.5, y: Math.floor(y), z: Math.floor(z) + 0.5 };
    if (dryCampFooting(owner.dimension, feet)) pair.ground = feet;
  }
  const yaw = owner.getRotation().y;
  const a = yaw * Math.PI / 180;
  const arms = { x: x + 0.32 * Math.cos(a) - 0.46 * Math.sin(a), y: y + (owner.isSneaking ? 0.65 : 0.93),
    z: z + 0.32 * Math.sin(a) + 0.46 * Math.cos(a) };
  const options = { checkForBlocks: true, keepVelocity: false, rotation: { x: 0, y: yaw } };
  if (pet.tryTeleport(arms, options) || pet.tryTeleport({ x, y: arms.y, z }, options)) return true;
  lower(pet, pair.ground);
  return false;
}

export function startCarry(owner, pet) {
  if (!owner || !canCarry(owner, pet) || carried.has(owner.id)) return false;
  const pair = { owner, pet, ready: false, dimension: pet.dimension.id, ground: pet.location };
  if (!carryStep(pair)) return false;
  carried.set(owner.id, pair);
  owner.onScreenDisplay.setActionBar({ translate: "mushroom.carry.up" });
  return true;
}

export function installCarry() {
  world.afterEvents.dataDrivenEntityTrigger.subscribe(({ entity: pet }) => {
    const owner = pet.getComponent("minecraft:is_tamed")?.tamedToPlayer;
    startCarry(owner, pet);
  }, { entityTypes: [YORKIE], eventTypes: [storage("pick_up")] });
  system.runInterval(() => {
    for (const [id, pair] of carried) {
      try {
        if (!carryStep(pair)) carried.delete(id);
      } catch (error) {
        carried.delete(id);
        if (!(error instanceof InvalidEntityError)) throw error;
      }
    }
  }, 1);
}

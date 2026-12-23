import { GameMode, Player, system, world } from "@minecraft/server";
import { blockAt } from "./home-blocks.js";
import { NAMESPACE, storage } from "./yorkie.js";

export const TOY_TAG = "mushroom_fetch_toy";
export const THROWER = storage("fetch_thrower");
export const PRACTICE = storage("fetch_practice");
const ORIGINAL_AMOUNT = storage("fetch_drop_amount");
const TOYS = [NAMESPACE + "yorkie_ball", NAMESPACE + "yorkie_chew_toy"];
const LAUNCH_GRACE_TICKS = 12;
const PRACTICE_LIFETIME_TICKS = 400;
// Both timers belong to this script session. Only real toys survive a restart.
const launchTicks = new Map();

function hasLaunchGrace(item) {
  const launched = launchTicks.get(item.id);
  return launched !== undefined && system.currentTick - launched < LAUNCH_GRACE_TICKS;
}

export function fetchStack(item) {
  const stack = item.getComponent("minecraft:item")?.itemStack;
  return stack && (TOYS.includes(stack.typeId) || stack.typeId === "minecraft:bone") ? stack : undefined;
}

function practiceExpired(item, stack) {
  // An unmarked item can be reported by entityLoad before its throw finishes.
  if (stack.getDynamicProperty(PRACTICE) !== true || !item.hasTag(TOY_TAG)) {
    return false;
  }
  const launched = launchTicks.get(item.id);
  return launched === undefined || system.currentTick - launched > PRACTICE_LIFETIME_TICKS;
}

export function availableToy(item) {
  const stack = fetchStack(item);
  if (!stack) {
    return false;
  }
  if (practiceExpired(item, stack)) {
    item.remove();
    return false;
  }
  return item.getDynamicProperty(ORIGINAL_AMOUNT) === stack.amount && !hasLaunchGrace(item);
}

function markToy(item, thrower, stack) {
  item.setDynamicProperty(THROWER, thrower);
  item.setDynamicProperty(ORIGINAL_AMOUNT, stack.amount);
  item.addTag(TOY_TAG);
  const id = item.id;
  const launched = system.currentTick;
  const lifetime = stack.getDynamicProperty(PRACTICE) === true ? PRACTICE_LIFETIME_TICKS + 1 : LAUNCH_GRACE_TICKS;
  launchTicks.set(id, launched);
  system.runTimeout(() => {
    if (launchTicks.get(id) === launched) {
      launchTicks.delete(id);
    }
  }, lifetime);
}

function throwToy(player, slot, type, originalMode) {
  if (!player.isValid || player.selectedSlotIndex !== slot || player.getGameMode() !== originalMode) {
    return;
  }
  const inventory = player.getComponent("minecraft:inventory")?.container;
  const held = inventory?.getItem(slot);
  if (!held || held.typeId !== type || !inventory) {
    return;
  }
  const stack = held.clone();
  stack.amount = 1;
  const practice = originalMode === GameMode.Creative;
  if (practice) {
    stack.setDynamicProperty(PRACTICE, true);
  }

  const origin = player.getHeadLocation();
  const direction = player.getViewDirection();
  const ahead = { x: origin.x + 0.55 * direction.x, y: origin.y, z: origin.z + 0.55 * direction.z };
  const start = blockAt(player.dimension, ahead)?.isAir ? ahead : origin;
  const launched = player.dimension.spawnItem(stack, start);
  try {
    markToy(launched, player.id, stack);
    launched.applyImpulse({
      x: direction.x * 0.5,
      y: Math.max(0.06, Math.min(0.35, direction.y * 0.36 + 0.12)),
      z: direction.z * 0.5,
    });
    if (!practice) {
      const remaining = held.amount > 1 ? held.clone() : undefined;
      if (remaining) {
        remaining.amount -= 1;
      }
      inventory.setItem(slot, remaining);
    }
  } catch (error) {
    launched.remove();
    throw error;
  }
}

export function installToyEvents() {
  world.beforeEvents.itemUse.subscribe((event) => {
    const { source: player, itemStack } = event;
    if (!TOYS.includes(itemStack.typeId) || event.cancel) {
      return;
    }
    event.cancel = true;
    const slot = player.selectedSlotIndex;
    const mode = player.getGameMode();
    system.run(() => throwToy(player, slot, itemStack.typeId, mode));
  });

  world.afterEvents.entityItemDrop.subscribe(({ entity, items }) => {
    if (entity instanceof Player) {
      // Bedrock 26.66 exposes indexed drops here without an iterator.
      for (let index = 0; index < items.length; ++index) {
        const item = items[index];
        const stack = item?.isValid ? fetchStack(item) : undefined;
        if (stack) {
          markToy(item, entity.id, stack);
        }
      }
    }
  });

  world.beforeEvents.entityItemPickup.subscribe((event) => {
    const { item } = event;
    if (item.getComponent("minecraft:item")?.itemStack.getDynamicProperty(PRACTICE) === true
      || hasLaunchGrace(item)) {
      event.cancel = true;
    }
  });

  world.afterEvents.entityLoad.subscribe(({ entity: item }) => {
    if (item.typeId !== "minecraft:item") {
      return;
    }
    const stack = item.getComponent("minecraft:item")?.itemStack;
    if (stack && practiceExpired(item, stack)) {
      item.remove();
    }
  });
}

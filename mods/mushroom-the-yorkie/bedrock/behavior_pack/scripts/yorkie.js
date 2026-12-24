import { world } from "@minecraft/server";

export const YORKIE = "mushroom_yorkie:mushroom_yorkie";
export const NAMESPACE = "mushroom_yorkie:";
export const EMPTY_BOWL = NAMESPACE + "dog_bowl";
export const FOOD_BOWL = NAMESPACE + "dog_food_bowl";
export const WATER_BOWL = NAMESPACE + "dog_water_bowl";
export const BED = NAMESPACE + "dog_bed";
export const HOUSE = NAMESPACE + "doghouse";
export const FLIGHT_MODE = NAMESPACE + "flight_mode";
export const WALKING_AFTER_STAY = NAMESPACE + "walking_after_stay";
export const DAYCARE_CARETAKER_PROP = NAMESPACE + "daycare_caretaker";
export const DAYCARE_CLIENT_PROP = NAMESPACE + "daycare_client";

export function storage(key) {
  return NAMESPACE + key;
}

export function waitingForExpeditionSafety(pup) {
  const goal = pup.getProperty(storage("home_goal"));
  return goal === "camp" || goal === "trail";
}

export function isDaycareClient(pup) {
  try {
    if (pup.getDynamicProperty(DAYCARE_CLIENT_PROP) === true) return true;
    return typeof pup.nameTag === "string" && pup.nameTag.includes("'s Client)");
  } catch {
    return false;
  }
}

export function activeCaretakerId(pup) {
  try {
    const raw = pup.getDynamicProperty(DAYCARE_CARETAKER_PROP);
    if (typeof raw !== "string" || !raw) return undefined;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.caretakerId === "string" && world.getDay() <= parsed.expiresDay) {
      return parsed.caretakerId;
    }
  } catch {}
  return undefined;
}

export function activeHandlerOf(pup) {
  if (!pup?.isValid) return undefined;
  const caretakerId = activeCaretakerId(pup);
  if (caretakerId) {
    const caretaker = world.getAllPlayers().find((p) => p.isValid && p.id === caretakerId);
    if (caretaker) return caretaker;
  }
  const tamed = pup.getComponent("minecraft:is_tamed")?.tamedToPlayer;
  if (tamed?.isValid) return tamed;
  if (isDaycareClient(pup)) {
    const nearby = world.getAllPlayers()
      .filter((p) => p.isValid && p.dimension.id === pup.dimension.id)
      .sort((a, b) => {
        const da = (a.location.x - pup.location.x) ** 2 + (a.location.z - pup.location.z) ** 2;
        const db = (b.location.x - pup.location.x) ** 2 + (b.location.z - pup.location.z) ** 2;
        return da - db;
      });
    return nearby[0];
  }
  return undefined;
}

export function canHandlePup(pup, player) {
  if (!pup?.isValid || !player?.isValid) return false;
  if (isDaycareClient(pup)) return true;
  if (activeCaretakerId(pup) === player.id) return true;
  return pup.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id;
}

export function isCaredPup(pup) {
  if (!pup?.isValid) return false;
  return Boolean(pup.getComponent("minecraft:is_tamed") || isDaycareClient(pup));
}

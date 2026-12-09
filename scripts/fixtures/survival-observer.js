import { system, world } from "@minecraft/server";

const marker = "MUSHROOM_SWITCH_NAVIGATION_STATE ";
const clockMarker = "MUSHROOM_SWITCH_SURVIVAL_CLOCK ";
const logPattern = /(?:_log|_stem)$/;
const passable = /:(?:air|cave_air|void_air|short_grass|tall_grass|fern|snow_layer)$/;
const hostiles = new Set([
  "creeper", "cave_spider", "drowned", "husk", "phantom", "pillager", "skeleton",
  "spider", "stray", "witch", "zombie", "zombie_villager",
].map(type => `minecraft:${type}`));
const livestock = new Set(["chicken", "cow", "pig", "rabbit", "sheep"]
  .map(type => `minecraft:${type}`));

function screenedByTerrain(player, entity) {
  const start = player.getHeadLocation();
  const end = entity.getHeadLocation();
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const distance = Math.hypot(dx, dy, dz);
  return distance > 0.1 && !!player.dimension.getBlockFromRay(start, {
    x: dx / distance, y: dy / distance, z: dz / distance,
  }, { maxDistance: distance - 0.05, includePassableBlocks: false, includeLiquidBlocks: false });
}

function survey(player) {
  const { dimension, location } = player;
  const origin = { x: Math.floor(location.x), y: Math.floor(location.y), z: Math.floor(location.z) };
  const timber = [];
  const ground = [];
  for (let dz = -7; dz <= 7; dz++) {
    for (let dx = -7; dx <= 7; dx++) {
      const x = origin.x + dx;
      const z = origin.z + dz;
      const blocks = [];
      for (let h = -2; h <= 5; h++) {
        const y = origin.y + h;
        try {
          const block = dimension.getBlock({ x, y, z });
          if (block) {
            blocks.push(block.typeId);
            if (logPattern.test(block.typeId) && h >= 0 && h <= 2) timber.push([x, y, z]);
          } else blocks.push("");
        } catch {
          blocks.push("");
        }
      }
      for (let h = 1; h <= 3; h++) {
        const support = blocks[h - 1];
        if (support && !/(?:air|water|lava|leaves|magma|fire)$/.test(support)
            && passable.test(blocks[h]) && passable.test(blocks[h + 1])) {
          ground.push([x, origin.y + h - 2, z]);
        }
      }
    }
  }
  return { timber, ground };
}

function observePlayer(player, tick, time, terrainByPlayer) {
  const inventory = player.getComponent("minecraft:inventory")?.container;
  const stacks = inventory && [];
  if (inventory) {
    for (let slot = 0; slot < inventory.size; slot++) {
      const item = inventory.getItem(slot);
      if (item) stacks.push([slot, item.typeId, item.amount]);
    }
  }
  const dogs = player.dimension.getEntities({type: "mushroom_yorkie:mushroom_yorkie",
    location: player.location, maxDistance: 24}).map(dog => ({
    id: dog.id, ownerId: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId,
    pos: dog.location, health: dog.getComponent("minecraft:health")?.currentValue,
  }));
  const local = player.dimension.getEntities({ location: player.location, maxDistance: 24 });
  const nearby = local
    .filter(entity => hostiles.has(entity.typeId) || terrainByPlayer && livestock.has(entity.typeId))
    .map(entity => ({
      id: entity.id, type: entity.typeId, pos: entity.location, hostile: hostiles.has(entity.typeId),
      head: livestock.has(entity.typeId) ? entity.getHeadLocation() : undefined,
      health: livestock.has(entity.typeId) ? entity.getComponent("minecraft:health")?.currentValue : undefined,
      screened: screenedByTerrain(player, entity),
    }));
  const state = {
    version: 1, tick, player: player.name, playerId: player.id, dimension: player.dimension.id,
    position: player.location, mode: player.getGameMode(), time, inputMode: player.inputInfo?.lastInputModeUsed,
    health: player.getComponent("minecraft:health")?.currentValue,
    food: player.getComponent("minecraft:player.hunger")?.currentValue,
    floor: player.isOnGround, selected: player.selectedSlotIndex, stacks, dogs, nearby,
  };
  if (!terrainByPlayer) return state;
  let saved = terrainByPlayer.get(player.id);
  if (!saved || saved.dimension !== player.dimension.id || tick - saved.tick >= 20) {
    saved = { dimension: player.dimension.id, terrain: survey(player), tick };
    terrainByPlayer.set(player.id, saved);
  }
  const { x: pitch, y: yaw } = player.getRotation();
  const look = player.getBlockFromViewDirection({ maxDistance: 5 });
  const [entityHit] = player.getEntitiesFromViewDirection({ maxDistance: 3.2 })
    .sort((first, second) => first.distance - second.distance);
  const drops = local.filter(entity => entity.typeId === "minecraft:item").flatMap(entity => {
    const stack = entity.getComponent("minecraft:item")?.itemStack;
    return stack ? [{ id: entity.id, pos: entity.location, type: stack.typeId, count: stack.amount }] : [];
  });
  return {
    ...state, yaw, pitch, drops,
    eyes: player.getHeadLocation(),
    hit: look && { pos: look.block.location, type: look.block.typeId },
    entityHit: entityHit && { id: entityHit.entity.id, distance: entityHit.distance },
    terrain: saved.terrain,
  };
}

export function startSurvivalObserver({ navigation = false, when = () => true } = {}) {
  const terrainByPlayer = navigation ? new Map() : undefined;
  let lastClock = -Infinity;
  system.runInterval(() => {
    const tick = system.currentTick;
    const time = world.getTimeOfDay();
    if (navigation && tick - lastClock >= 20) {
      console.warn(clockMarker + JSON.stringify({ tick, time }));
      lastClock = tick;
    }
    const players = world.getAllPlayers();
    if (!when(players)) return;
    for (const player of players) {
      try {
        console.warn(marker + JSON.stringify(observePlayer(player, tick, time, terrainByPlayer)));
      } catch (error) {
        console.warn("MUSHROOM_SWITCH_NAVIGATION_ERROR " + error);
      }
    }
    for (const id of terrainByPlayer?.keys() ?? []) {
      if (!players.some(player => player.id === id)) terrainByPlayer.delete(id);
    }
  }, 2);
}

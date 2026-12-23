import { BlockVolume, EntityDamageCause, system, world } from "@minecraft/server";
import * as profile from "./teammate-profile.js";

const { ownerName, proof, lumber, watcherActions, ownerDeath } = profile;

const helperName = "PicklesBot";
const guestName = "CloverVisitor";
const ready = "Mushroom QA interactive teammate ready";
const starts = {
  owner: { x: 64.5, y: 101, z: 60.5 },
  helper: { x: 64.5, y: 101, z: 56.5 },
  guest: { x: 69.5, y: 101, z: 58.5 },
};
const lumberStarts = {
  owner: { x: 59.5, y: 101, z: 61.5 },
  helper: { x: 64.5, y: 101, z: 58.5 },
  guest: { x: 61.5, y: 101, z: 62.5 },
};
const target = { x: 64, y: 101, z: 60 };
const protectedLog = { x: 67, y: 101, z: 62 };
const oak = "minecraft:oak_log";
const stagingFloor = { x: 64, y: 100, z: 51 };

function countLogs(player) {
  const inventory = player?.getComponent("minecraft:inventory")?.container;
  if (!inventory) return null;
  let logs = 0;
  for (let slot = 0; slot < inventory.size; slot++) {
    const stack = inventory.getItem(slot);
    if (stack?.typeId === oak) logs += stack.amount;
  }
  return logs;
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 95, y: 100, z: 111 };
    await world.tickingAreaManager.createTickingArea("interactive_teammate", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.spawnRadius = 0;
    dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
    world.setDefaultSpawnLocation({ x: 64, y: 101, z: 60 });
    let dog;
    let ownerId;
    let ownerVisits = 0;
    let ownerReady = 0;
    let marker;
    const introduced = new Set();
    const breaks = [];
    const drops = [];

    if (watcherActions && !lumber) {
      dimension.getBlock(stagingFloor).setType("minecraft:yellow_wool");
      world.beforeEvents.playerBreakBlock.subscribe(event => {
        const { x, y, z } = event.block.location;
        if (event.block.dimension.id === dimension.id && x === stagingFloor.x && y === stagingFloor.y && z >= 51 && z <= 59) {
          event.cancel = true;
        }
      });
      system.runInterval(() => {
        const players = world.getAllPlayers();
        const helper = players.find(player => player.name === helperName);
        if (!helper || !dog?.isValid) return;
        const owner = players.find(player => player.name === ownerName);
        console.warn("TEAM_STAGING_SAMPLE " + JSON.stringify({
          tick: system.currentTick, helper: helper.location, owner: owner?.location ?? null,
          dog: dog.id, ownerId: owner?.id ?? null,
          dogOwner: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId ?? null,
          dogHealth: dog.getComponent("minecraft:health").currentValue,
          stage: dimension.getBlock(stagingFloor).typeId,
        }));
      }, 4);
    }

    if (lumber) {
      dimension.getBlock(protectedLog).setType(oak);
      world.beforeEvents.playerBreakBlock.subscribe(event => {
        const { block } = event;
        const at = position => block.dimension.id === dimension.id && Object.keys(position).every(axis => block.location[axis] === position[axis]);
        const markedOak = at(target) && block.typeId === oak && marker?.isValid && marker.hasTag("mushroom_qa:gather_target");
        if (at(protectedLog) || (event.player.name === helperName ? !markedOak : at(target))) {
          event.cancel = true;
        }
      });
      if (proof || watcherActions) {
        world.afterEvents.playerBreakBlock.subscribe(({ player, block, brokenBlockPermutation }) => {
          breaks.push({ tick: system.currentTick, player: player.id, at: block.location, type: brokenBlockPermutation.type.id });
        });
        world.afterEvents.entitySpawn.subscribe(({ entity }) => {
          const item = entity.typeId === "minecraft:item" && entity.getComponent("minecraft:item")?.itemStack;
          if (item?.typeId === oak) drops.push({ tick: system.currentTick, id: entity.id, at: entity.location, count: item.amount });
        });
      }
    }

    async function introduce(player) {
      const role = player.name === ownerName ? "owner" : player.name === helperName ? "helper" : "guest";
      if (!introduced.has(player.id) && (proof || role === "helper")) {
        introduced.add(player.id);
        player.teleport((lumber ? lumberStarts : starts)[role], { dimension });
      }
      if (role === "owner") {
        ownerReady = 0;
        ownerVisits++;
        if (!dog) {
          ownerId = player.id;
          dog = dimension.spawnEntity("mushroom_yorkie:mushroom_yorkie", { x: 62.5, y: 101, z: 60.5 });
          await system.waitTicks(4);
          if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Taming failed");
        }
        await system.waitTicks(10);
        if (!player.isValid || !dog.isValid || player.id !== ownerId ||
            dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== ownerId) {
          throw new Error("The original living dog did not settle with the same owner");
        }
        ownerReady = system.currentTick;
      } else {
        await system.waitTicks(12);
        if (role === "helper" && lumber && !marker) {
          if (countLogs(player) !== 0) throw new Error("The lumber session started with an oak log in the helper's inventory");
          marker = dimension.spawnEntity("minecraft:armor_stand", { x: 65.5, y: 101, z: 60.5 });
          marker.addTag("mushroom_qa:gather_target");
          marker.nameTag = "Mushroom QA gather target";
          dimension.getBlock(target).setType(oak);
        }
      }
      player.onScreenDisplay.setActionBar(ready);
    }

    if (ownerDeath) {
      let fallTriggered = false;
      world.afterEvents.entityDie.subscribe(({ deadEntity }) => {
        if (deadEntity.id === ownerId) {
          console.warn("TEAM_OWNER_DOWN " + JSON.stringify({ tick: system.currentTick, ownerId }));
        }
      });
      system.runInterval(() => {
        const owner = world.getAllPlayers().find(player => player.id === ownerId);
        if (!fallTriggered && ownerReady && owner?.isSneaking) {
          fallTriggered = true;
          owner.applyDamage(100, { cause: EntityDamageCause.fall });
        }
      });
    }

    world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
      if (ownerDeath && !initialSpawn && player.id === ownerId) {
        // Stay within the same meadow after pressing Respawn, away from the target block.
        player.teleport(lumberStarts.owner, { dimension });
        player.onScreenDisplay.setActionBar("Mushroom QA owner respawned");
        console.warn("TEAM_OWNER_RESPAWN " + JSON.stringify({ tick: system.currentTick, ownerId }));
      }
      if (initialSpawn) system.run(() => introduce(player).catch(error => console.warn("MUSHROOM_TEST_FAIL " + String(error))));
    });
    if (proof || (watcherActions && lumber)) {
      system.runInterval(() => {
        const online = world.getAllPlayers();
        const owner = online.find(player => player.name === ownerName);
        const helper = online.find(player => player.name === helperName);
        const guest = online.find(player => player.name === guestName);
        if (!dog?.isValid || !ownerReady) return;
        console.warn("TEAM_SESSION_SAMPLE " + JSON.stringify({
          tick: system.currentTick, visit: ownerVisits, elapsed: system.currentTick - ownerReady,
          ...(ownerDeath ? { wallTime: Date.now(), ownerHealth: owner?.getComponent("minecraft:health")?.currentValue ?? null } : {}),
          owner: owner?.location ?? null, helper: helper?.location ?? null, guest: guest?.location ?? null,
          ownerId: owner?.id ?? null, helperId: helper?.id ?? null, guestId: guest?.id ?? null,
          dog: dog.id, dogOwner: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId ?? null,
          dogHealth: dog.getComponent("minecraft:health").currentValue,
          ...(lumber ? {
            target: dimension.getBlock(target).typeId, protected: dimension.getBlock(protectedLog).typeId,
            tagged: marker?.isValid && marker.hasTag("mushroom_qa:gather_target"),
            ownerLogs: countLogs(owner), helperLogs: countLogs(helper), guestLogs: countLogs(guest), breaks, drops,
          } : {}),
        }));
      }, 3);
    }
    console.warn("TEAM_SESSION_SETUP");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

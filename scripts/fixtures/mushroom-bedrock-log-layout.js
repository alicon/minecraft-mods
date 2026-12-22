import { BlockVolume, GameMode, system, world } from "@minecraft/server";

const roles = { owner: "PoppyGuest", helper: "PicklesBot", bystander: "CloverVisitor" };
const starts = { owner: { x: 59.5, y: 101, z: 61.5 }, helper: { x: 64.5, y: 101, z: 58.5 },
  bystander: { x: 69.5, y: 101, z: 58.5 } };
const target = { x: 64, y: 101, z: 60 };
const protectedLog = { x: 67, y: 101, z: 62 };
const oak = "minecraft:oak_log";
const health = entity => entity.getComponent("minecraft:health").currentValue;

function inventoryLogs(player) {
  const inventory = player.getComponent("minecraft:inventory").container;
  let logs = 0;
  for (let slot = 0; slot < inventory.size; slot++) {
    const stack = inventory.getItem(slot);
    if (stack?.typeId === oak) logs += stack.amount;
  }
  return logs;
}

async function exercise(dimension, delivery) {
  let players;
  for (let attempt = 0; attempt < 300; attempt++) {
    const online = world.getAllPlayers();
    players = Object.fromEntries(Object.entries(roles).map(([role, name]) => [role, online.find(p => p.name === name)]));
    if (Object.values(players).every(Boolean)) break;
    await system.waitTicks(1);
  }
  if (!Object.values(players).every(Boolean)) throw new Error("Need three distinct fixture players");
  const identities = Object.fromEntries(Object.entries(players).map(([role, player]) => [role, player.id]));
  if (new Set(Object.values(identities)).size !== 3) throw new Error("Player identities overlap");
  for (const [role, start] of Object.entries(starts)) {
    if (players[role].getGameMode() !== GameMode.Survival) throw new Error("Gathering requires Survival");
    const location = delivery && role === "bystander" ? { x: 61.5, y: 101, z: 62.5 } : start;
    players[role].teleport(location, { dimension });
  }
  await system.waitTicks(12);
  const dog = dimension.spawnEntity("mushroom_yorkie:mushroom_yorkie", { x: 58.5, y: 101, z: 61.5 });
  await system.waitTicks(4);
  if (!dog.getComponent("minecraft:tameable")?.tame(players.owner)) throw new Error("Taming failed");
  await system.waitTicks(10);
  const dogHealth = health(dog);
  const ownerHealth = health(players.owner);
  if (!(dogHealth > 0 && ownerHealth > 0) || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== identities.owner) {
    throw new Error("Tamed dog did not settle with the owner");
  }
  const marker = dimension.spawnEntity("minecraft:armor_stand", { x: 65.5, y: 101, z: 60.5 });
  marker.addTag("mushroom_qa:gather_target");
  marker.nameTag = "Mushroom QA gather target";
  dimension.getBlock(protectedLog).setType(oak);
  dimension.getBlock(target).setType(oak);
  if (inventoryLogs(players.helper) !== 0) throw new Error("Gatherer already has an oak log");
  const dogId = dog.id;
  const origin = system.currentTick;
  const breaks = [];
  const drops = [];
	let handoffItem;
  world.afterEvents.playerBreakBlock.subscribe(({ player, block, brokenBlockPermutation }) => {
    breaks.push({ tick: system.currentTick - origin, player: player.id, at: block.location,
      type: brokenBlockPermutation.type.id });
  });
  world.afterEvents.entitySpawn.subscribe(({ entity }) => {
    if (entity.typeId === "minecraft:item" && entity.getComponent("minecraft:item")?.itemStack.typeId === oak) {
      drops.push({ tick: system.currentTick - origin, at: entity.location });
	  if (delivery && entity.location.x < 62) handoffItem = entity;
    }
  });
  for (const player of Object.values(players)) player.onScreenDisplay.setActionBar("Mushroom QA tagged oak log ready");
  const samples = [];
  for (let tick = 0; tick <= (delivery ? 374 : 237); tick += 3) {
    const ownerOnline = players.owner.isValid;
    const boundOwner = dog.isValid && dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId;
    if (!dog.isValid || dog.id !== dogId || ((ownerOnline || boundOwner) && boundOwner !== identities.owner)
        || health(dog) !== dogHealth || (ownerOnline ? health(players.owner) !== ownerHealth : !delivery)) {
      throw new Error(`Owner or original dog changed during gathering at tick ${tick}`);
    }
    if (dimension.getBlock(protectedLog).typeId !== oak || !marker.isValid || !marker.hasTag("mushroom_qa:gather_target")) {
      throw new Error("Gathering disturbed the protected log or target marker");
    }
    const ownLogs = inventoryLogs(players.helper);
    const sample = { tick, target: dimension.getBlock(target).typeId, logs: ownLogs, dogHealth: health(dog) };
    if (delivery) {
      sample.ownerLogs = ownerOnline ? inventoryLogs(players.owner) : null;
      sample.bystanderLogs = inventoryLogs(players.bystander);
      sample.owner = ownerOnline ? players.owner.location : null;
      sample.helper = players.helper.location;
      sample.bystander = players.bystander.location;
	  sample.handoffItem = handoffItem?.isValid ? handoffItem.location : null;
    }
    samples.push(sample);
    await system.waitTicks(3);
  }
  return { identities, dog: dogId, dogOwner: identities.owner, target, protectedLog, breaks, drops,
    protectedType: dimension.getBlock(protectedLog).typeId, targetMarker: marker.nameTag,
    ownerLogs: players.owner.isValid ? inventoryLogs(players.owner) : null,
    bystanderLogs: inventoryLogs(players.bystander), samples };
}

export function installLogFixture(delivery = false) {
  world.afterEvents.worldLoad.subscribe(async () => {
    try {
      const dimension = world.getDimension("overworld");
      const from = { x: 48, y: 100, z: 48 };
      const to = { x: 79, y: 100, z: 79 };
      await world.tickingAreaManager.createTickingArea("teammate_logging", { dimension, from, to });
      world.gameRules.doMobSpawning = false;
      world.gameRules.spawnRadius = 0;
      dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 64, y: 101, z: 58 });
      console.warn("TEAMMATE_READY");
      console.warn("TEAMMATE_VISIT " + JSON.stringify(await exercise(dimension, delivery)));
    } catch (error) {
      console.warn("MUSHROOM_TEST_FAIL " + String(error));
    }
  });
}

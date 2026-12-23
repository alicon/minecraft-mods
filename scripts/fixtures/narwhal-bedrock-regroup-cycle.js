import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const GUEST = "NarwhalGuest";
const HOST = "NarwhalHost";
const PEER = "NarwhalPeer";
const CHARM = "narwhal_together:regroup_charm";
const GUEST_START = { x: 6.5, y: 211, z: 12.5 };
const HOST_START = { x: 24.5, y: 211, z: 12.5 };
const NETHER_START = { x: 14.5, y: 101, z: 14.5 };

function member(name) {
  return world.getAllPlayers().find(player => player.name === name);
}

function status(player) {
  const charm = player.getComponent("minecraft:inventory").container.getItem(0);
  return { name: player.name, id: player.id, dimension: player.dimension.id, position: player.location,
    survival: player.getGameMode() === GameMode.Survival, charms: charm?.typeId === CHARM ? charm.amount : 0 };
}

function giveCharm(player) {
  player.getComponent("minecraft:inventory").container.setItem(0, new ItemStack(CHARM));
}

function cue(player, stage, action = "use") {
  player.onScreenDisplay.setActionBar("NARwhal Cycle " + JSON.stringify({ stage, action }));
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function beside(player, target) {
  const separation = distance(player.location, target.location);
  return player.dimension.id === target.dimension.id && separation >= 0.85 && separation <= 5;
}

async function until(check, label, ticks = 240) {
  for (let tick = 0; tick < ticks; tick += 2) {
    if (check()) return;
    await system.waitTicks(2);
  }
  throw new Error(label);
}

async function transfer(player, target, stage) {
  const start = status(player);
  const tick = system.currentTick;
  cue(player, stage);
  await until(() => beside(player, target), stage + " did not land by its expected target " + JSON.stringify({
    player: status(player), target: status(target),
  }), 120);
  return { stage, tick, endTick: system.currentTick, start, end: status(player), target: status(target) };
}

async function places(overworld, nether) {
  const ground = { x: 0, y: 210, z: 0 };
  const ends = { x: 36, y: 218, z: 28 };
  await world.tickingAreaManager.createTickingArea("cycle_overworld", { dimension: overworld, from: ground, to: ends });
  overworld.fillBlocks(new BlockVolume(ground, { ...ends, y: 210 }), "minecraft:stone");
  const lower = { x: 7, y: 100, z: 7 };
  const upper = { x: 21, y: 106, z: 21 };
  await world.tickingAreaManager.createTickingArea("cycle_nether", { dimension: nether, from: lower, to: upper });
  nether.fillBlocks(new BlockVolume(lower, upper), "minecraft:stone");
  nether.fillBlocks(new BlockVolume({ x: 8, y: 101, z: 8 }, { x: 20, y: 105, z: 20 }), "minecraft:air");
  world.gameRules.doMobSpawning = false;
  world.gameRules.spawnRadius = 0;
  world.setDefaultSpawnLocation({ x: 4, y: 211, z: 4 });
}

function placeInNether(player, nether) {
  player.teleport(NETHER_START, { dimension: nether, forceProvidedPositionOnDimensionChange: true });
}

async function runCycle(nether) {
  await until(() => member(GUEST), "Guest did not join", 800);
  const guest = member(GUEST);
  guest.teleport(GUEST_START);
  giveCharm(guest);
  await system.waitTicks(16);
  const solo = { start: status(guest), members: world.getAllPlayers().map(player => player.name) };
  cue(guest, "solo");
  await system.waitTicks(26);
  solo.end = status(guest);
  if (solo.members.length !== 1 || distance(solo.start.position, solo.end.position) >= 0.5) {
    throw new Error("The solo charm moved a member");
  }
  console.warn("NARWHAL_CYCLE_JOIN_TARGETS");
  await until(() => member(HOST) && member(PEER), "Both targets did not join", 1200);
  const host = member(HOST);
  const firstPeer = member(PEER);
  const peerID = firstPeer.id;
  host.teleport(HOST_START);
  placeInNether(firstPeer, nether);
  giveCharm(host);
  giveCharm(firstPeer);
  await system.waitTicks(28);

  const first = await transfer(guest, host, "host");
  const cooldown = { start: status(guest), tick: system.currentTick };
  cue(guest, "cooldown");
  await system.waitTicks(18);
  cooldown.end = status(guest);
  cooldown.endTick = system.currentTick;
  if (cooldown.start.dimension !== cooldown.end.dimension || distance(cooldown.start.position, cooldown.end.position) >= 0.5) {
    throw new Error("The second immediate use moved the guest during cooldown");
  }
  await system.waitTicks(29);
  const outbound = await transfer(guest, firstPeer, "peer");
  await system.waitTicks(10);
  cue(firstPeer, "depart", "done");
  await until(() => !member(PEER), "Peer never disconnected");
  await system.waitTicks(44);
  const withoutPeer = { members: world.getAllPlayers().map(player => player.name),
    transfer: await transfer(guest, host, "after-leave") };
  console.warn("NARWHAL_CYCLE_REJOIN_PEER");
  await until(() => member(PEER), "Peer never rejoined", 900);
  const peer = member(PEER);
  if (peer.id !== peerID || status(peer).charms !== 1 || peer.dimension.id !== nether.id) {
    throw new Error("Returning peer does not match the saved original " + JSON.stringify(status(peer)));
  }
  const rejoined = status(peer);
  host.teleport({ x: 6.5, y: 211, z: 12.5 });
  await system.waitTicks(16);
  const concurrent = { tick: system.currentTick, target: status(guest), start: [status(host), status(peer)] };
  cue(host, "concurrent-host");
  cue(peer, "concurrent-peer");
  await until(() => beside(host, guest) && beside(peer, guest), "The overlapping uses did not land by the stationary guest", 140);
  concurrent.endTick = system.currentTick;
  concurrent.end = [status(host), status(peer)];
  if (distance(host.location, peer.location) < 0.8) throw new Error("Concurrent users shared a landing space");
  placeInNether(peer, nether);
  await system.waitTicks(45);
  const afterRejoin = await transfer(guest, peer, "rejoined-peer");
  const result = { solo, first, cooldown, outbound, withoutPeer, rejoined, concurrent, afterRejoin,
    members: [status(guest), status(host), status(peer)] };
  await system.waitTicks(12);
  console.warn("NARWHAL_CYCLE_SCENARIO " + JSON.stringify(result));
  for (const player of [guest, host, peer]) cue(player, "complete", "done");
}

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (initialSpawn && [GUEST, HOST, PEER].includes(player.name)) console.warn("NARWHAL_CYCLE_PLAYER " + player.name);
});

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const overworld = world.getDimension("overworld");
    const nether = world.getDimension("nether");
    await places(overworld, nether);
    console.warn("NARWHAL_CYCLE_READY");
    await runCycle(nether);
  } catch (error) {
    console.warn("NARWHAL_CYCLE_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});

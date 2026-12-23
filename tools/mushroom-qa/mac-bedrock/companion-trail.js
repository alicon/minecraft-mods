import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const FOOD = "minecraft:cooked_porkchop";
const STATE = "qa_client_sleep_adoption";
const TRAIL_SEED = -1;
const SETTLING_TICKS = 8;
const STATIONARY_TOLERANCE = 0.01;
const FOLLOW_START_DISTANCE = 4;
const LEG_DOG_TRAVEL = 1.5;
let busy = false;
let reopened = false;
let pendingDogSince;
let settling;
let actionBar;
const HUD = {
  MUSHROOM_CLIENT_ADOPTION_START: "TEST BED READY",
  MUSHROOM_CLIENT_BED_PLACED: "TEST BED PLACED",
  MUSHROOM_CLIENT_ADOPTED: "TEST DOG ADOPTED",
  MUSHROOM_CLIENT_FEED_PASS: "TEST MEAL VERIFIED",
  MUSHROOM_CLIENT_ADOPTION_REOPEN_PASS: "TEST REOPEN VERIFIED",
  MUSHROOM_CLIENT_WALK_EAST: "TEST WALK EAST",
  MUSHROOM_CLIENT_WALK_SOUTH: "TEST WALK SOUTH",
  MUSHROOM_CLIENT_WALK_WEST: "TEST WALK WEST",
  MUSHROOM_CLIENT_TRAIL_WAIT: "TEST WAIT FOR MUSHROOM",
  MUSHROOM_CLIENT_TRAIL_SETTLING: "TEST TRAIL SETTLING",
  MUSHROOM_CLIENT_TRAIL_PASS: "TEST TRAIL VERIFIED",
  MUSHROOM_CLIENT_TRAIL_REOPEN_PASS: "TEST TRAIL SAVED",
  "M1-exists": "TEST DOG MISSING",
  "M2-identity": "TEST DOG IDENTITY",
  "M6-care": "TEST DOG CARE",
};

class MushroomInvariantFailure extends Error {
  constructor(invariant, message) {
    super(message);
    this.invariant = invariant;
  }
}

function showPhase(player, marker) {
  actionBar = HUD[marker] ?? "TEST ERROR";
  player.onScreenDisplay.setActionBar(actionBar);
}

const readState = () => JSON.parse(world.getDynamicProperty(STATE) ?? "{}");
const saveState = state => world.setDynamicProperty(STATE, JSON.stringify(state));
const healthOf = dog => dog.getComponent("minecraft:health");

function report(player, marker, message, details = {}) {
  console.warn(marker + " " + JSON.stringify(details));
  player.sendMessage(message);
  showPhase(player, marker);
}

async function prepare(player) {
  const dimension = world.getDimension("overworld");
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z);
  const y = 220;
  const radius = TRAIL_SEED >= 0 ? 12 : 5;
  const from = { x: x - radius, y, z: z - radius };
  const to = { x: x + radius, y, z: z + radius };
  await world.tickingAreaManager.createTickingArea("qa_client_sleep_adoption", {
    dimension, from, to: { ...to, y: y + 4 },
  });
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:grass_block");
  for (const [wallFrom, wallTo] of [
    [{ ...from, y: y + 1 }, { x: from.x, y: y + 1, z: to.z }],
    [{ x: to.x, y: y + 1, z: from.z }, { ...to, y: y + 1 }],
    [{ ...from, y: y + 1 }, { x: to.x, y: y + 1, z: from.z }],
    [{ x: from.x, y: y + 1, z: to.z }, { ...to, y: y + 1 }],
  ]) {
    dimension.fillBlocks(new BlockVolume(wallFrom, wallTo), "minecraft:oak_fence");
  }
  world.gameRules.doMobSpawning = false;
  world.setTimeOfDay(13_500);
  const spawn = { x: x - 1.5, y: y + 1, z: z + 0.5 };
  const bedRotation = { x: 40, y: -90 };
  player.teleport(spawn, { dimension, rotation: bedRotation });
  system.run(() => { if (player.isValid) player.setRotation(bedRotation); });
  player.setSpawnPoint({ ...spawn, dimension });
  const inventory = player.getComponent("minecraft:inventory").container;
  inventory.setItem(0, new ItemStack("minecraft:bed"));
  inventory.setItem(1, new ItemStack(FOOD));
  player.selectedSlotIndex = 0;
  saveState({ owner: player.id, phase: "sleep", night: world.getAbsoluteTime(), spawn });
  report(player, "MUSHROOM_CLIENT_ADOPTION_START", "Mushroom QA: Use the bed on the grass, then Use it again to sleep.");
}

function observeAdoption(player, state, owned) {
  if (player.isSleeping && !state.slept) {
    state.slept = true;
    saveState(state);
  }
  if (owned.length === 0) return;
  if (!state.bedPlaced || !state.slept || player.isSleeping || world.getAbsoluteTime() - state.night <= 200 || world.getTimeOfDay() >= 1000) {
    throw new Error("A dog appeared before a successful native sleep");
  }
  const [dog] = owned;
  const health = healthOf(dog);
  const injured = health.effectiveMax - 6;
  health.setCurrentValue(injured);
  // Stage the feeding target after verifying native sleep and adoption.
  const station = { ...state.spawn, z: state.spawn.z + 3 };
  dog.teleport({ ...station, x: station.x + 2 });
  dog.addEffect("slowness", 2400, { amplifier: 255, showParticles: false });
  player.teleport(station, { rotation: { x: 31, y: -90 } });
  player.selectedSlotIndex = 1;
  saveState({ ...state, phase: "feed", dog: dog.id, injured });
  report(player, "MUSHROOM_CLIENT_ADOPTED", "Mushroom QA: Adoption passed. Hold the porkchop and Use it on Mushroom.", {
    dog: dog.id, owner: player.id, preparedHealth: injured,
  });
}

const distanceBetween = (first, second) =>
  Math.hypot(first.x - second.x, first.y - second.y, first.z - second.z);

function verifyTrailReopen(player, dog, state) {
  const at = player.location;
  const health = dog ? healthOf(dog).currentValue : null;
  const playerDistance = state.arrival ? distanceBetween(at, state.arrival) : null;
  const dogDistance = dog ? distanceBetween(at, dog.location) : null;
  const failures = [];
  if (playerDistance === null) failures.push("no settled position was recorded before saving");
  else if (playerDistance > 1) failures.push(`player position moved ${playerDistance.toFixed(2)} blocks`);
  if (dog?.id !== state.dog) failures.push("original dog identity changed or is missing");
  if (dogDistance === null) failures.push("dog distance unavailable");
  else if (dogDistance > 6) failures.push(`dog is ${dogDistance.toFixed(2)} blocks from the player`);
  if (health === null) failures.push("dog health unavailable");
  else if (health < state.fedHealth) failures.push(`dog health fell from ${state.fedHealth} to ${health}`);
  if (failures.length) {
    console.warn("MUSHROOM_CLIENT_TRAIL_REOPEN_DETAIL " + JSON.stringify({
      expectedPosition: state.arrival, playerPosition: at, playerDistance, expectedDog: state.dog,
      actualDog: dog?.id ?? null, dogDistance, expectedHealth: state.fedHealth, health, failures,
    }));
    const detail = "Trail reopen: " + failures.join(", ");
    if (!dog) throw new MushroomInvariantFailure("M1-exists", detail);
    if (dog.id !== state.dog) throw new MushroomInvariantFailure("M2-identity", detail);
    if (health < state.fedHealth) throw new MushroomInvariantFailure("M6-care", detail);
    throw new Error(detail);
  }
  reopened = true;
  report(player, "MUSHROOM_CLIENT_TRAIL_REOPEN_PASS", "Mushroom QA: The trail position and original dog survived reopening.",
    { dog: dog.id, position: at, playerDistance, dogDistance, health, seed: TRAIL_SEED });
}

function checkTrail(player, dog, state) {
  const at = player.location;
  const dogAt = dog.location;
  const distance = distanceBetween(at, dogAt);
  if (state.phase === "trail-settling") {
    // The last keyboard pulse can still be down when the waypoint is reached.
    if (!settling || distanceBetween(at, settling.position) > STATIONARY_TOLERANCE) {
      settling = { position: at, tick: system.currentTick };
    } else if (system.currentTick - settling.tick >= SETTLING_TICKS && distance <= 6) {
      saveState({ ...state, phase: "trail-complete", arrival: at });
      report(player, "MUSHROOM_CLIENT_TRAIL_PASS", "Mushroom QA: The final trail position is settled. Save and quit.",
        { dog: dog.id, position: at, dogPosition: dogAt, seed: TRAIL_SEED });
    }
    return;
  }
  const { spawn, leg } = state;
  const reached = [
    at.x >= spawn.x + 5 + TRAIL_SEED % 3,
    at.z >= spawn.z + 7 + TRAIL_SEED % 2,
    at.x <= spawn.x - 3,
  ][leg];
  if (!reached) return;
  const previousDog = state.dogTrailPosition;
  if (distance > 4.5 || Math.hypot(dogAt.x - previousDog.x, dogAt.z - previousDog.z) < LEG_DOG_TRAVEL) {
    // Leave enough distance to trigger following even if the dog has already moved partway.
    if (actionBar !== HUD.MUSHROOM_CLIENT_TRAIL_WAIT
        && distanceBetween(at, previousDog) >= FOLLOW_START_DISTANCE + LEG_DOG_TRAVEL) {
      showPhase(player, "MUSHROOM_CLIENT_TRAIL_WAIT");
    }
    return;
  }
  const marker = ["MUSHROOM_CLIENT_WALK_SOUTH", "MUSHROOM_CLIENT_WALK_WEST", "MUSHROOM_CLIENT_TRAIL_SETTLING"][leg];
  saveState({ ...state, phase: leg === 2 ? "trail-settling" : "trail", leg: leg + 1,
    dogTrailPosition: dogAt });
  report(player, marker, "Mushroom QA: The original dog followed to the trail waypoint.",
    { dog: dog.id, leg, position: at, dogPosition: dogAt, seed: TRAIL_SEED });
}

async function observePlayer(loadedCompletedWorld, loadedTrailWorld) {
  const players = world.getAllPlayers();
  if (!players.length) return;
  const [player] = players;
  if (players.length !== 1 || player.getGameMode() !== GameMode.Survival) {
    throw new Error("Expected one local Survival player");
  }
  const state = readState();
  if (!state.phase) {
    await prepare(player);
    return;
  }
  if (state.owner !== player.id) throw new Error("The player identity changed");
  const owned = player.dimension.getEntities({ type: DOG })
    .filter(dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id);
  if (owned.length > 1) throw new MushroomInvariantFailure("M2-identity", "The owner has extra dogs");
  if (state.phase === "sleep") {
    observeAdoption(player, state, owned);
    return;
  }
  if (!owned.length && (loadedCompletedWorld || loadedTrailWorld)) {
    pendingDogSince ??= system.currentTick;
    if (system.currentTick - pendingDogSince < 160) return;
  }
  const [dog] = owned;
  if (loadedTrailWorld) {
    if (!reopened) verifyTrailReopen(player, dog, state);
    return;
  }
  if (!dog || healthOf(dog).currentValue <= 0) {
    throw new MushroomInvariantFailure("M1-exists", "The original adopted Mushroom is missing or dead");
  }
  if (dog.id !== state.dog) {
    throw new MushroomInvariantFailure("M2-identity", "The adopted Mushroom has a different identity");
  }
  const health = healthOf(dog).currentValue;
  if (TRAIL_SEED >= 0 && (state.phase === "trail" || state.phase === "trail-settling")) {
    checkTrail(player, dog, state);
    return;
  }
  const stock = player.getComponent("minecraft:inventory").container.getItem(1);
  if (state.phase === "feed" && health >= state.injured + 4 && !stock) {
    saveState({ ...state, phase: "complete", fedHealth: health });
    report(player, "MUSHROOM_CLIENT_FEED_PASS", "Mushroom QA: Feeding passed. Save & Quit, then reopen this world.", {
      dog: dog.id, before: state.injured, health,
    });
  }
  if (loadedCompletedWorld && !reopened) {
    if (health < state.fedHealth) {
      throw new MushroomInvariantFailure("M6-care", "The fed dog's health was not preserved");
    }
    reopened = true;
    report(player, "MUSHROOM_CLIENT_ADOPTION_REOPEN_PASS",
      "Mushroom QA: Reopened with the same living Mushroom and his saved health.", { dog: dog.id, health });
    if (TRAIL_SEED >= 0) {
      dog.removeEffect("slowness");
      saveState({ ...state, phase: "trail", leg: 0, dogTrailPosition: dog.location });
      report(player, "MUSHROOM_CLIENT_WALK_EAST", "Mushroom QA: Walk east with the original Mushroom.", { seed: TRAIL_SEED });
    }
  }
}

world.afterEvents.playerPlaceBlock.subscribe(({ player, block }) => {
  const state = readState();
  if (state.phase === "sleep" && state.owner === player.id && block.typeId === "minecraft:bed") {
    saveState({ ...state, bedPlaced: true });
    console.warn("MUSHROOM_CLIENT_BED_PLACED");
    showPhase(player, "MUSHROOM_CLIENT_BED_PLACED");
  }
});

world.afterEvents.worldLoad.subscribe(() => {
  const loadedCompletedWorld = readState().phase === "complete";
  const loadedTrailWorld = ["trail-settling", "trail-complete"].includes(readState().phase);
  console.warn("MUSHROOM_CLIENT_ADOPTION_WORLD_READY");
  system.runInterval(() => {
    if (!actionBar) return;
    for (const player of world.getAllPlayers()) player.onScreenDisplay.setActionBar(actionBar);
  }, 15);
  const interval = system.runInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await observePlayer(loadedCompletedWorld, loadedTrailWorld);
    } catch (error) {
      system.clearRun(interval);
      const message = "MUSHROOM_CLIENT_ADOPTION_FAIL " + String(error);
      console.warn(message);
      world.sendMessage(message);
      const marker = error instanceof MushroomInvariantFailure ? error.invariant : "MUSHROOM_CLIENT_ADOPTION_FAIL";
      for (const player of world.getAllPlayers()) showPhase(player, marker);
    } finally {
      busy = false;
    }
  }, 4);
});

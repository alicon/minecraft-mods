import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const FOOD = "minecraft:cooked_porkchop";
const STATE = "qa_client_sleep_adoption";
let busy = false;
let reopened = false;
let pendingDogSince;

const readState = () => JSON.parse(world.getDynamicProperty(STATE) ?? "{}");
const saveState = state => world.setDynamicProperty(STATE, JSON.stringify(state));
const healthOf = dog => dog.getComponent("minecraft:health");

function report(player, marker, message, details = {}) {
  console.warn(marker + " " + JSON.stringify(details));
  player.sendMessage(message);
}

async function prepare(player) {
  const dimension = world.getDimension("overworld");
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z);
  const y = 220;
  const from = { x: x - 5, y, z: z - 5 };
  const to = { x: x + 5, y, z: z + 5 };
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
  player.teleport(spawn, { dimension, facingLocation: { x: x + 0.5, y: y + 1, z: z + 0.5 } });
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
  if (!state.slept || player.isSleeping || world.getAbsoluteTime() - state.night <= 200 || world.getTimeOfDay() >= 1000) {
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

async function observePlayer(loadedCompletedWorld) {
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
  if (owned.length > 1) throw new Error("The owner has extra dogs");
  if (state.phase === "sleep") {
    observeAdoption(player, state, owned);
    return;
  }
  if (!owned.length && loadedCompletedWorld) {
    pendingDogSince ??= system.currentTick;
    if (system.currentTick - pendingDogSince < 160) return;
  }
  const [dog] = owned;
  if (dog?.id !== state.dog || healthOf(dog).currentValue <= 0) {
    throw new Error("The original adopted Mushroom is missing or dead");
  }
  const health = healthOf(dog).currentValue;
  const stock = player.getComponent("minecraft:inventory").container.getItem(1);
  if (state.phase === "feed" && health >= state.injured + 4 && !stock) {
    saveState({ ...state, phase: "complete", fedHealth: health });
    report(player, "MUSHROOM_CLIENT_FEED_PASS", "Mushroom QA: Feeding passed. Save & Quit, then reopen this world.", {
      dog: dog.id, before: state.injured, health,
    });
  }
  if (loadedCompletedWorld && !reopened) {
    if (health < state.fedHealth) throw new Error("The fed dog's health was not preserved");
    reopened = true;
    report(player, "MUSHROOM_CLIENT_ADOPTION_REOPEN_PASS",
      "Mushroom QA: Reopened with the same living Mushroom and his saved health.", { dog: dog.id, health });
  }
}

world.afterEvents.worldLoad.subscribe(() => {
  const loadedCompletedWorld = readState().phase === "complete";
  console.warn("MUSHROOM_CLIENT_ADOPTION_WORLD_READY");
  const interval = system.runInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await observePlayer(loadedCompletedWorld);
    } catch (error) {
      system.clearRun(interval);
      const message = "MUSHROOM_CLIENT_ADOPTION_FAIL " + String(error);
      console.warn(message);
      world.sendMessage(message);
    } finally {
      busy = false;
    }
  }, 4);
});

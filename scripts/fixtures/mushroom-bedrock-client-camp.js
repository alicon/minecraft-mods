import { BlockVolume, Difficulty, GameMode, ItemStack, system, world } from "@minecraft/server";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const MAT = "mushroom_yorkie:camp_mat";
const GUIDE = "mushroom_yorkie:field_guide";
const HOME = "mushroom_yorkie:home_goal";
const STATE = "qa_client_camp";
function readState() {
  const value = world.getDynamicProperty(STATE);
  return typeof value === "string" ? JSON.parse(value) : {};
}

const saveState = state => world.setDynamicProperty(STATE, JSON.stringify(state));
const healthOf = mob => mob.getComponent("minecraft:health")?.currentValue ?? 0;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const inFootprint = ({ x, z }, footprint) => footprint && x >= footprint.minX && x < footprint.maxX
  && z >= footprint.minZ && z < footprint.maxZ;
let busy = false;
let reopened = false;
let missingSince;
let placed;
let nativeCue;
let hit;

function report(player, marker, message, state) {
  console.warn(marker + " " + JSON.stringify({
    owner: state.owner, dog: state.dog, mat: state.mat, health: state.health,
    cue: state.cue, pressureHit: state.pressureHit, footprint: state.footprint,
    stayPosition: state.stayPosition, recallPosition: state.recallPosition,
    stayGoal: state.stayGoal, recallGoal: state.recallGoal,
  }));
  player.sendMessage("Mushroom QA: " + message);
}

async function prepare(player) {
  const dimension = world.getDimension("overworld");
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z);
  const floor = 220;
  const from = { x: x - 7, y: floor, z: z - 5 };
  const to = { x: x + 9, y: floor, z: z + 5 };
  await world.tickingAreaManager.createTickingArea(STATE, { dimension, from, to: { ...to, y: floor + 4 } });
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:grass_block");
  const wall = (x1, z1, x2, z2) => dimension.fillBlocks(new BlockVolume(
    { x: x1, y: floor + 1, z: z1 }, { x: x2, y: floor + 1, z: z2 },
  ), "minecraft:oak_fence");
  wall(from.x, from.z, from.x, to.z);
  wall(to.x, from.z, to.x, to.z);
  wall(from.x, from.z, to.x, from.z);
  wall(from.x, to.z, to.x, to.z);
  const mat = { x: x + 6, y: floor + 1, z };
  const spawn = { x: x + 5.5, y: mat.y, z: z + 0.5 };
  player.teleport(spawn, { dimension, rotation: { x: 58, y: -90 } });
  player.setSpawnPoint({ ...spawn, dimension });
  const dog = dimension.spawnEntity(DOG, { ...spawn, x: x + 2.5 });
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Fixture dog could not be tamed");
  dog.nameTag = "Mushroom";
  const stock = player.getComponent("minecraft:inventory").container;
  stock.setItem(0, new ItemStack(MAT));
  if (!stock.getItem(1)) stock.setItem(1, new ItemStack(GUIDE));
  player.selectedSlotIndex = 0;
  player.setRotation({ x: 58, y: -90 });
  const footprint = { minX: x - 1, maxX: x + 4, minZ: z - 4, maxZ: z - 1 };
  dimension.setBlockType({ x: x + 1, y: floor + 1, z: z - 3 }, "minecraft:crafting_table");
  const state = { owner: player.id, dog: dog.id, health: healthOf(dog), mat, footprint, phase: "place" };
  saveState(state);
  report(player, "MUSHROOM_CLIENT_CAMP_START", "Use the Camp Mat on the grass in front of you.", state);
}

function stageCue(player, dog, state, pressure) {
  const { dimension } = player;
  const start = { ...state.mat, x: state.mat.x - 6.5, z: state.mat.z + 0.5 };
  const dogAt = { ...start, x: start.x + 1.8 };
  const rotation = { x: 35, y: -90 };
  player.teleport(start, { rotation });
  system.run(() => { if (player.isValid) player.setRotation(rotation); });
  dog.teleport(dogAt);
  player.selectedSlotIndex = 1;
  if (pressure) {
    // Stage an actual hostile behind glass. Opening the booth after the
    // observed cue lets vanilla melee supply the pressure without hurting the dog by script.
    const { x, y, z } = state.mat;
    dimension.fillBlocks(new BlockVolume({ x: x - 12, y, z: z + 1 }, { x: x - 10, y: y + 2, z: z + 3 }),
      "minecraft:glass");
    const cell = { x: x - 11, y, z: z + 2 };
    dimension.setBlockType({ ...cell, y: y + 2 }, "minecraft:stone");
    dimension.setBlockType(cell, "minecraft:air");
    dimension.setBlockType({ ...cell, y: y + 1 }, "minecraft:air");
    const zombie = dimension.spawnEntity("minecraft:zombie", { x: cell.x + 0.5, y, z: cell.z + 0.5 });
    state.zombie = zombie.id;
    state.gate = { ...cell, x: cell.x + 1 };
  }
  nativeCue = undefined;
  hit = undefined;
  saveState({ ...state, phase: "cue", pressure, cuePosition: dogAt });
  player.sendMessage(pressure
    ? "Mushroom QA: A zombie is behind the glass to your right. Use the Guide on Mushroom before the gate opens."
    : "Mushroom QA: Mat placed. With the Field Guide held, Use it on Mushroom while standing.");
}

function takeCue(player, dog, state) {
  if (!nativeCue) return;
  if (healthOf(dog) !== state.health || hit) throw new Error("Damage preceded the early Guide cue");
  state.cue = nativeCue;
  if (state.pressure) {
    for (const offset of [0, 1]) {
      player.dimension.setBlockType({ ...state.gate, y: state.gate.y + offset }, "minecraft:air");
    }
  }
  saveState({ ...state, phase: "walk_to_mat", started: system.currentTick });
}

function checkArrival(player, dog, state) {
  const center = { ...state.mat, x: state.mat.x + 0.5, z: state.mat.z + 0.5 };
  const elapsed = system.currentTick - state.started;
  if (elapsed > 220) {
    throw new Error("Timed out waiting for the mat and expected pressure: " + JSON.stringify({
      dog: dog.location, goal: dog.getProperty(HOME), hit,
    }));
  }
  if (state.pressure && hit) {
    if (hit.tick <= state.cue.tick) throw new Error("Zombie contact came before the Guide cue");
    state.pressureHit = hit;
  }
  if (dog.getProperty(HOME) !== "camp" || distance(dog.location, center) >= 0.7
      || distance(player.location, dog.location) <= 2 || (state.pressure && !state.pressureHit)) return;
  if (state.atMatSince === undefined) {
    state.atMatSince = system.currentTick;
    saveState(state);
  }
  if (system.currentTick - state.atMatSince < 18) return;
  if (inFootprint(dog.location, state.footprint)) throw new Error("Mushroom stayed inside the building footprint");
  delete state.atMatSince;
  state.stayPosition = dog.location;
  state.stayGoal = dog.getProperty(HOME);
  saveState({ ...state, phase: "recall" });
  report(player, state.pressure ? "MUSHROOM_CLIENT_CAMP_PRESSURE_PASS" : "MUSHROOM_CLIENT_CAMP_PRACTICE_PASS",
    "Mushroom reached the mat and stayed. Walk toward him to recall him.", state);
}

async function observe(loadedCompletedWorld) {
  const players = world.getAllPlayers();
  if (!players.length) return;
  const [player] = players;
  if (players.length !== 1 || player.getGameMode() !== GameMode.Survival) {
    throw new Error("Expected one local Survival player");
  }
  const state = readState();
  if (!state.phase) return prepare(player);
  if (player.id !== state.owner) throw new Error("The player identity changed");
  const owned = player.dimension.getEntities({ type: DOG })
    .filter(dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id);
  if (!owned.length && loadedCompletedWorld) {
    missingSince ??= system.currentTick;
    if (system.currentTick - missingSince < 160) return;
  }
  const [dog] = owned;
  if (owned.length !== 1 || dog.id !== state.dog || healthOf(dog) !== state.health) {
    throw new Error("Expected the same living Mushroom, owner, and health throughout");
  }
  switch (state.phase) {
    case "place":
      if (placed && player.dimension.getBlock(placed)?.typeId === MAT
          && !player.getComponent("minecraft:inventory").container.getItem(0)) {
        stageCue(player, dog, { ...state, mat: placed }, false);
      }
      return;
    case "cue": {
      if (player.dimension.getBlock(state.mat)?.typeId !== MAT) throw new Error("The placed Camp Mat is missing");
      if (dog.getProperty(HOME) === "camp") {
        takeCue(player, dog, state);
        return;
      }
      // Stabilize the starting position for ordinary controller and keyboard aim.
      // Once the player interacts or the product accepts the cue, observe only.
      if (nativeCue && system.currentTick - nativeCue.tick > 6) nativeCue = undefined;
      if (state.cuePosition && !nativeCue && distance(dog.location, state.cuePosition) > 0.12) {
        dog.teleport(state.cuePosition);
        dog.clearVelocity();
      }
      return;
    }
    case "walk_to_mat":
      checkArrival(player, dog, state);
      return;
    case "recall":
      if (dog.getProperty(HOME) !== "idle" || distance(player.location, dog.location) > 2) return;
      if (!state.pressure) {
        stageCue(player, dog, state, true);
        return;
      }
      state.recallGoal = dog.getProperty(HOME);
      state.recallPosition = dog.location;
      saveState({ ...state, phase: "complete" });
      report(player, "MUSHROOM_CLIENT_CAMP_RECALL_PASS", "Recalled the same Mushroom. Save & Quit, then reopen.", state);
      return;
    case "complete":
      if (!loadedCompletedWorld || reopened) return;
      if (player.dimension.getBlock(state.mat)?.typeId !== MAT) throw new Error("The Camp Mat is missing after reopening");
      reopened = true;
      report(player, "MUSHROOM_CLIENT_CAMP_REOPEN_PASS", "Reopened with the same living Mushroom and Camp Mat.", state);
  }
}

world.afterEvents.playerPlaceBlock.subscribe(({ player, block }) => {
  const state = readState();
  if (state.phase === "place" && player.id === state.owner && block.typeId === MAT) {
    const { x, y, z } = block.location;
    if (y !== state.mat.y || z !== state.mat.z || x < state.mat.x || x > state.mat.x + 2) {
      player.sendMessage("Mushroom QA: Break and collect the mat, then place it on the grass straight ahead.");
      return;
    }
    placed = { x, y, z };
  }
});

world.afterEvents.playerInteractWithEntity.subscribe(({ player, target, beforeItemStack }) => {
  const state = readState();
  if (state.phase === "cue" && player.id === state.owner && target.id === state.dog && beforeItemStack?.typeId === GUIDE) {
    nativeCue = { tick: system.currentTick, input: player.inputInfo.lastInputModeUsed };
  }
});

world.afterEvents.entityHurt.subscribe(({ hurtEntity, damage, damageSource }) => {
  const state = readState();
  const attacker = damageSource.damagingEntity;
  if (state.pressure && hurtEntity.id === state.owner && attacker?.id === state.zombie && damage > 0) {
    hit = { tick: system.currentTick, damage };
    attacker.remove();
  }
}, { entityTypes: ["minecraft:player"] });

world.afterEvents.worldLoad.subscribe(() => {
  world.setDifficulty(Difficulty.Normal);
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  const loadedCompletedWorld = readState().phase === "complete";
  console.warn("MUSHROOM_CLIENT_CAMP_WORLD_READY");
  const interval = system.runInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await observe(loadedCompletedWorld);
    } catch (error) {
      system.clearRun(interval);
      const zombie = readState().zombie;
      if (zombie) world.getEntity(zombie)?.remove();
      const message = "MUSHROOM_CLIENT_CAMP_FAIL " + String(error);
      console.warn(message);
      world.sendMessage(message);
    } finally {
      busy = false;
    }
  }, 3);
});

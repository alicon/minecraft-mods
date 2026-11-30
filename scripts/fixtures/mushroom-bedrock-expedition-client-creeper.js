import { BlockVolume, Difficulty, GameMode, system, world } from "@minecraft/server";

const WORLD_STATE = "mushroom_qa_retail_creeper";
const DOG = "mushroom_yorkie:mushroom_yorkie";
const HOME = "mushroom_yorkie:home_goal";
const at = (x, y, z) => ({ x: x + 32, y, z });
const start = at(8.5, 234, 13.5);
const gold = at(8.5, 234, 9.5);
const dogStart = at(7.5, 234, 8.5);
const creeperStart = at(3.5, 234, 8.5);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const hp = dog => dog.getComponent("minecraft:health")?.currentValue ?? 0;
const read = () => JSON.parse(world.getDynamicProperty(WORLD_STATE) ?? "{}");
const save = value => world.setDynamicProperty(WORLD_STATE, JSON.stringify(value));

function announce(player, marker, message, evidence = {}) {
  console.warn(marker + " " + JSON.stringify(evidence));
  player.sendMessage("Mushroom QA: " + message);
}

async function waitFor(check, ticks, failure) {
  for (let i = 0; i < ticks; i++) {
    if (check()) return;
    await system.waitTicks(1);
  }
  throw new Error(failure);
}

async function prepare(player) {
  const dimension = player.dimension;
  await world.tickingAreaManager.createTickingArea(WORLD_STATE, {
    dimension, from: at(1, 233, 3), to: at(15, 238, 16),
  });
  dimension.fillBlocks(new BlockVolume(at(1, 233, 3), at(15, 233, 16)), "minecraft:grass_block");
  for (const [a, b] of [[at(1,234,3), at(15,234,3)], [at(1,234,16), at(15,234,16)],
                       [at(1,234,4), at(1,234,15)], [at(15,234,4), at(15,234,15)]]) {
    dimension.fillBlocks(new BlockVolume(a, b), "minecraft:oak_fence");
  }
  dimension.setBlockType(at(8, 233, 9), "minecraft:gold_block");
  player.setGameMode(GameMode.Survival);
  player.setSpawnPoint({ ...start, dimension });
  player.teleport(start, { dimension, rotation: { x: 16, y: 180 } });
  save({ phase: "walk", owner: player.id });
  announce(player, "MUSHROOM_CLIENT_CREEPER_WALK_READY", "Walk forward onto the gold block and stop.");
}

function verifyDog(dog, state) {
  if (!dog?.isValid || hp(dog) <= 0 || hp(dog) !== state.hp
      || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== state.owner) {
    throw new Error("The original dog's health or owner changed");
  }
}

async function stageCreeper(player, state) {
  const dimension = player.dimension;
  const wall = new BlockVolume(at(5, 234, 7), at(5, 236, 9));
  dimension.fillBlocks(wall, "minecraft:stone");
  const dog = dimension.spawnEntity(DOG, dogStart);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Could not tame the fixture dog");
  await system.waitTicks(4);
  const next = { ...state, phase: "reveal", dog: dog.id, hp: hp(dog) };
  save(next);
  verifyDog(dog, next);
  const creeper = dimension.spawnEntity("minecraft:creeper", creeperStart);
  creeper.addEffect("slowness", 320, { amplifier: 255 });
  try {
    await system.waitTicks(20);
    verifyDog(dog, next);
    if (dog.getProperty(HOME) === "camp") throw new Error("The hidden creeper caused a retreat");
    announce(player, "MUSHROOM_CLIENT_CREEPER_HIDDEN_PASS", "The wall blocked the warning.", {
      original: dog.id, hp: next.hp, input: player.inputInfo.lastInputModeUsed,
    });
    dimension.fillBlocks(wall, "minecraft:air");
    await waitFor(() => dog.getProperty(HOME) === "camp", 40, "Visible creeper did not trigger retreat");
    await waitFor(() => distance(dog.location, creeper.location) >= 5.7 && dog.isOnGround, 140,
      "Mushroom did not reach safe footing at least 5.7 blocks from the creeper");
    verifyDog(dog, next);
    announce(player, "MUSHROOM_CLIENT_CREEPER_VISIBLE_PASS", "Mushroom retreated before taking damage.", {
      original: dog.id, hp: hp(dog), player: player.location, dog: dog.location, creeper: creeper.location,
    });
  } finally {
    if (creeper.isValid) creeper.remove();
    dimension.fillBlocks(wall, "minecraft:air");
  }
  save({ ...next, phase: "recall" });
  announce(player, "MUSHROOM_CLIENT_CREEPER_RECALL_READY", "Walk to Mushroom to recall him.");
}

let reopened = false;
let busy = false;
world.afterEvents.worldLoad.subscribe(() => {
  world.setDifficulty(Difficulty.Normal);
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  const openingPhase = read().phase;
  console.warn("MUSHROOM_CREEPER_CLIENT_WORLD_READY");
  system.runInterval(async () => {
    const player = world.getAllPlayers()[0];
    if (!player || busy) return;
    busy = true;
    try {
      const state = read();
      if (!state.phase) {
        await prepare(player);
      } else if (state.phase !== "failed") {
        if (state.owner !== player.id) throw new Error("The local owner changed");
        if (state.phase === "walk" && player.isOnGround && distance(player.location, gold) < 0.7) {
          await stageCreeper(player, state);
        } else if (state.phase === "recall") {
          const dog = world.getEntity(state.dog);
          verifyDog(dog, state);
          if (dog.getProperty(HOME) === "idle" && distance(dog.location, player.location) <= 2.35) {
            save({ ...state, phase: "done" });
            announce(player, "MUSHROOM_CLIENT_CREEPER_RECALL_PASS", "Same Mushroom returned. Save & Quit, then reopen.");
          }
        } else if (state.phase === "done" && openingPhase === "done" && !reopened) {
          await waitFor(() => world.getEntity(state.dog)?.isValid, 200, "Original Mushroom did not load");
          verifyDog(world.getEntity(state.dog), state);
          reopened = true;
          announce(player, "MUSHROOM_CLIENT_CREEPER_REOPEN_PASS", "Reopened with the same living Mushroom and full health.");
        }
      }
    } catch (error) {
      save({ ...read(), phase: "failed" });
      announce(player, "MUSHROOM_CLIENT_CREEPER_FAIL", String(error));
    } finally {
      busy = false;
    }
  }, 2);
});

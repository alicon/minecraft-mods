import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const KEY = "mushroom_squirrel_client:retail_replay_v1";
const SQUIRREL = "mushroom_yorkie:squirrel";
const EGG = SQUIRREL + "_spawn_egg";
const POSE = "mushroom_yorkie:tree_pose";
const FLOOR = 220;
const FACES = [[-1, 0], [1, 0], [0, -1], [0, 1]];
let running = false;
let hud;

function mark(player, text, squirrel, details = {}) {
  if (squirrel) {
    details = {
      ...details,
      id: squirrel.id,
      pose: squirrel.getProperty(POSE),
      position: squirrel.location,
      ground: squirrel.isOnGround,
      health: squirrel.getComponent("minecraft:health").currentValue,
    };
  }
  console.warn(text + " " + JSON.stringify(details));
  player.sendMessage(text);
  player.onScreenDisplay.setActionBar(text);
  hud = text;
}

async function waitFor(predicate, ticks, failure) {
  for (let tick = 0; tick < ticks; tick++) {
    const value = predicate();
    if (value) return value;
    await system.waitTicks(1);
  }
  throw new Error(failure);
}

function expect(condition, failure) {
  if (!condition) throw new Error(failure);
}

async function scene(player) {
  const saved = world.getDynamicProperty(KEY);
  if (typeof saved === "string") {
    const { id, initialHealth } = JSON.parse(saved);
    const squirrel = await waitFor(() => world.getEntity(id)?.isValid && world.getEntity(id), 120,
      "Original Acorn did not load.");
    expect(squirrel.nameTag === "Acorn" && squirrel.getComponent("minecraft:health").currentValue === initialHealth,
      "Acorn lost identity or health after reopening.");
    mark(player, "ACORN REOPEN PASS", squirrel);
    return;
  }

  const { dimension, location } = player;
  const x = Math.floor(location.x), z = Math.floor(location.z);
  const at = (dx, y, dz) => ({ x: x + dx, y, z: z + dz });
  const fill = (from, to, type) => dimension.fillBlocks(new BlockVolume(from, to), type);
  fill(at(-7, FLOOR, -7), at(7, FLOOR, 6), "minecraft:grass_block");
  const edge = FLOOR + 1;
  for (const [a, b] of [[[-7, -7], [7, -7]], [[-7, 6], [7, 6]], [[-7, -7], [-7, 6]], [[7, -7], [7, 6]]]) {
    fill(at(a[0], edge, a[1]), at(b[0], edge, b[1]), "minecraft:oak_fence");
  }
  fill(at(0, edge, 2), at(0, FLOOR + 5, 2), "minecraft:oak_log");
  fill(at(0, FLOOR + 6, 1), at(2, FLOOR + 6, 3), "minecraft:oak_leaves");

  player.setGameMode(GameMode.Survival);
  player.selectedSlotIndex = 0;
  const inventory = player.getComponent("minecraft:inventory").container;
  inventory.clearAll();
  inventory.setItem(0, new ItemStack(EGG, 1));
  const target = at(-2.5, FLOOR + 0.95, 1.5);
  const stand = at(-2.5, edge, -0.5);
  player.teleport(stand, { rotation: { x: 39, y: 0 } });
  await waitFor(() => {
    const block = player.getBlockFromViewDirection({ maxDistance: 4 })?.block;
    return block?.typeId === "minecraft:grass_block" && block.x === Math.floor(target.x)
      && block.y === FLOOR && block.z === Math.floor(target.z);
  }, 60, "Spawn egg aim did not enter the grass target.");
  mark(player, "ACORN EGG READY");
  const squirrel = await waitFor(() => dimension.getEntities({ type: SQUIRREL, location: target, maxDistance: 2 })[0],
    700, "The retail spawn egg did not produce a squirrel.");
  expect(!inventory.getItem(0), "Retail spawn did not consume the egg.");
  squirrel.nameTag = "Acorn";
  const initialHealth = squirrel.getComponent("minecraft:health").currentValue;
  const gallery = at(-3.5, edge, -5.5);
  player.teleport(gallery, { rotation: { x: -5, y: -26.5 } });
  player.setSpawnPoint({ ...gallery, dimension });
  mark(player, "ACORN SPAWN PASS", squirrel);

  for (const [pose, label] of [["climbing", "CLIMB"], ["perched", "PERCH"], ["descending", "DESCENT"]]) {
    await waitFor(() => squirrel.getProperty(POSE) === pose, 320, "Acorn did not enter " + pose + ".");
    if (pose === "perched") expect(squirrel.location.y >= FLOOR + 6, "Acorn perched below the crown.");
    mark(player, "ACORN " + label + " PASS", squirrel);
  }
  await waitFor(() => squirrel.getProperty(POSE) === "ground" && squirrel.isOnGround && squirrel.location.y < FLOOR + 2,
    320, "Acorn did not reach the ground after descent.");
  expect(squirrel.getComponent("minecraft:health").currentValue === initialHealth, "Acorn took damage on descent.");
  mark(player, "ACORN LANDED PASS", squirrel);

  for (const [dx, dz] of FACES) dimension.setBlockType(at(dx, FLOOR + 4, 2 + dz), "minecraft:stone");
  mark(player, "ACORN BLOCKED TEST", squirrel);
  for (let tick = 0; tick < 160; tick++) {
    expect(squirrel.getProperty(POSE) === "ground" && squirrel.location.y < FLOOR + 3,
      "Acorn tried to climb a trunk with every face obstructed.");
    await system.waitTicks(1);
  }
  expect(squirrel.getComponent("minecraft:health").currentValue === initialHealth, "Acorn took damage at the blocked tree.");
  mark(player, "ACORN BLOCKED PASS", squirrel, { ticks: 160 });
  world.setDynamicProperty(KEY, JSON.stringify({ id: squirrel.id, initialHealth }));
  mark(player, "ACORN SAVE READY", squirrel);
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  console.warn("MUSHROOM_SQUIRREL_CLIENT_WORLD_READY");
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn || running) return;
  running = true;
  system.run(() => scene(player).catch(error => {
    console.warn("ACORN FAIL " + error.stack);
    player.sendMessage("ACORN FAIL " + error.message);
    player.onScreenDisplay.setActionBar("ACORN FAIL");
    hud = "ACORN FAIL";
  }));
});

system.runInterval(() => {
  const [player] = world.getAllPlayers();
  if (hud && player) player.onScreenDisplay.setActionBar(hud);
}, 5);

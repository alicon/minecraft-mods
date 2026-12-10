import { BlockPermutation, BlockVolume, GameMode, system, world } from "@minecraft/server";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const SIT = "mushroom_yorkie:ordered_sit";
const STATE = "mushroom_qa:native_sitting_portal";
let player;
let label;

function show(text, details) {
  label = text;
  player.onScreenDisplay.setActionBar(text);
  if (details) {
    console.warn(text + " " + JSON.stringify(details));
    player.sendMessage(text + " " + JSON.stringify(details));
  }
}

async function waitFor(condition, description, ticks) {
  for (let tick = 0; tick < ticks; tick += 2) {
    if (condition()) return;
    await system.waitTicks(2);
  }
  throw new Error(description);
}

async function keepArea(dimension, x, z, name) {
  const from = { x: x - 5, y: 100, z: z - 5 };
  const to = { x: x + 5, y: 105, z: z + 5 };
  await world.tickingAreaManager.createTickingArea(name, { dimension, from, to });
  return { from, to };
}

async function portal(dimension, x, z, name) {
  const { from, to } = await keepArea(dimension, x, z, name);
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: from.y }), "minecraft:stone");
  dimension.fillBlocks(new BlockVolume({ ...from, y: 101 }, to), "minecraft:air");
  dimension.fillBlocks(new BlockVolume({ x: x - 1, y: 100, z }, { x: x + 2, y: 104, z }), "minecraft:obsidian");
  dimension.fillBlocks(new BlockVolume({ x, y: 101, z }, { x: x + 1, y: 103, z }),
    BlockPermutation.resolve("minecraft:portal", { portal_axis: "x" }));
}

function verifiedSitter(home, nether, id) {
  const dogs = [home, nether, world.getDimension("the_end")].flatMap(dimension => dimension.getEntities({ type: YORKIE }))
    .filter(dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id);
  const [dog] = dogs;
  const observed = { owner: player.id, dog: dog?.id, count: dogs.length, ownerDimension: player.dimension.id,
    dogDimension: dog?.dimension.id, sitting: dog?.getProperty(SIT), health: dog?.getComponent("minecraft:health")?.currentValue };
  if (observed.count !== 1 || observed.dog !== id || observed.ownerDimension !== nether.id
    || observed.dogDimension !== home.id || !observed.sitting || observed.health !== 20) {
    throw new Error("Sitting portal invariant " + JSON.stringify(observed));
  }
  return observed;
}

async function exercise(home, nether) {
  const x = Math.floor(player.location.x);
  const z = Math.floor(player.location.z) + 4;
  await portal(home, x, z, "sitting_portal_home");
  await portal(nether, Math.floor(x / 8), Math.floor(z / 8), "sitting_portal_nether");
  // Keep a normal forward pulse in the portal for the native Survival charge.
  home.fillBlocks(new BlockVolume({ x, y: 101, z: z + 1 }, { x: x + 1, y: 103, z: z + 1 }), "minecraft:glass");
  player.setGameMode(GameMode.Survival);
  player.selectedSlotIndex = 0;
  player.getComponent("minecraft:inventory").container.clearAll();
  player.teleport({ x: x - 1.75, y: 101, z: z - 3.5 }, { dimension: home, rotation: { x: 28, y: -90 } });
  const dog = home.spawnEntity(YORKIE, { x: x + 0.5, y: 101, z: z - 3.5 });
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("The test player could not tame the fixture dog.");
  await waitFor(() => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id, "The dog did not record its owner.", 50);
  await system.waitTicks(15);
  const inventory = player.getComponent("minecraft:inventory").container;
  inventory.clearAll();
  if (inventory.getItem(player.selectedSlotIndex)) throw new Error("The selected slot was not empty after taming.");
  function aimAtDog() {
    const eye = player.getHeadLocation();
    const target = dog.location;
    const dx = target.x - eye.x, dz = target.z - eye.z;
    player.setRotation({ x: Math.atan2(eye.y - target.y - 0.25, Math.hypot(dx, dz)) * 180 / Math.PI,
      y: -Math.atan2(dx, dz) * 180 / Math.PI });
  }
  await waitFor(() => {
    aimAtDog();
    return player.getEntitiesFromViewDirection({ maxDistance: 3 }).some(hit => hit.entity.id === dog.id);
  }, "The prepared crosshair did not see the fixture dog.", 60);
  show("TEST PORTAL SIT");
  await waitFor(() => {
    if (dog.getProperty(SIT)) return true;
    aimAtDog();
    return false;
  }, "The empty-hand retail Use did not make Mushroom sit.", 700);
  player.teleport({ x: x + 0.5, y: 101, z: z - 0.65 }, { rotation: { x: 0, y: 0 } });
  show("TEST PORTAL WALK");
  await waitFor(() => player.dimension.id === nether.id, "Forward input did not charge the native Nether portal.", 700);
  await system.waitTicks(100);
  const observed = verifiedSitter(home, nether, dog.id);
  world.setDynamicProperty(STATE, JSON.stringify({ owner: player.id, dog: dog.id, x, z }));
  show("TEST PORTAL STAY", observed);
}

async function onRejoin(home, nether, state) {
  if (player.id !== state.owner) throw new Error("The saved world opened under a different player identity.");
  await keepArea(home, state.x, state.z, "sitting_portal_reopen");
  await waitFor(() => world.getEntity(state.dog)?.isValid, "The original sitting dog did not load at home.", 120);
  const observed = verifiedSitter(home, nether, state.dog);
  // The saved player may still be inside the portal and charge it again
  // while the runner is closing the verified test world.
  if (nether.getBlock(player.location)?.typeId === "minecraft:portal") {
    player.tryTeleport({ x: Math.floor(state.x / 8) + 0.5, y: 101, z: Math.floor(state.z / 8) - 1.5 },
      { checkForBlocks: true, keepVelocity: false });
  }
  show("TEST PORTAL SAVED", observed);
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  console.warn("MUSHROOM_CLIENT_SITTING_PORTAL_READY");
});

system.runInterval(() => {
  if (player?.isValid && label) player.onScreenDisplay.setActionBar(label);
  if (player) return;
  [player] = world.getAllPlayers();
  if (!player) return;
  const home = world.getDimension("overworld");
  const nether = world.getDimension("nether");
  const state = world.getDynamicProperty(STATE);
  (state ? onRejoin(home, nether, JSON.parse(state)) : exercise(home, nether))
    .catch(error => show("TEST ERROR", { error: String(error) }));
}, 5);

import { BlockVolume, Direction, GameMode, ItemStack, system, world } from "@minecraft/server";

const PLAYERS = ["PatrolDriver", "PatrolPassenger"];
const OLD_BANK = { item: "bank_kit", x: 8, doorX: 8, crew: "teller", count: 3 };
const OLD_STATION = { item: "police_station_kit", x: 32, doorX: 29, crew: "cop", count: 1 };
const NEW_BANK = { item: "bank_kit", x: 52, doorX: 52, crew: "teller", count: 3 };
const SAVE = "cops_kit_upgrade:visit";
const hits = [];
let ready = false;
let started = false;

function slot(player, index = 0) {
  return player.getComponent("minecraft:inventory").container.getItem(index);
}

function cue(player, stage, action, fields = {}) {
  player.onScreenDisplay.setActionBar("Patrol QA " + JSON.stringify({ stage, action, ...fields }));
}

async function waitFor(check, label, ticks = 100) {
  for (let tick = 0; tick < ticks; tick++) {
    if (check()) return;
    await system.waitTicks(1);
  }
  throw new Error(label);
}

function ground(site) {
  return { x: site.x, y: 210, z: 6 };
}

function door(site) {
  return { x: site.doorX, y: 212, z: 6 };
}

function hitsAt(player, location, face, item) {
  return hits.filter(hit => hit.id === player.id && hit.face === face && hit.item === item
    && hit.location.x === location.x && hit.location.y === location.y && hit.location.z === location.z);
}

world.beforeEvents.playerInteractWithBlock.subscribe(event => {
  const location = event.block.location;
  if (!PLAYERS.includes(event.player.name) || location.x !== NEW_BANK.doorX || location.y !== 212 || location.z !== 6) return;
  hits.push({ id: event.player.id, location, face: event.blockFace,
    item: event.itemStack?.typeId ?? null, tick: system.currentTick });
});

function doorState(dimension, site) {
  return [0, 1].map(dy => {
    const block = dimension.getBlock({ ...door(site), y: door(site).y + dy });
    return { type: block.typeId, states: block.permutation.getAllStates() };
  });
}

function kitState(dimension, site) {
  const crew = dimension.getEntities({ type: "cops_robbers:" + site.crew,
    location: { x: site.x + 0.5, y: 212, z: 12.5 }, maxDistance: 12 }).map(actor => actor.id).sort();
  const vault = site.item === "bank_kit" && dimension.getBlock({ x: site.x + 3, y: 213, z: 16 })
    .getComponent("minecraft:inventory").container;
  const gold = vault && vault.getItem(0);
  const journal = vault && vault.getItem(1);
  const state = { crew, door: doorState(dimension, site), gold: gold ? { item: gold.typeId, count: gold.amount } : null,
    journal: journal?.nameTag ?? null };
  if (crew.length !== site.count || state.door.some(half => half.type !== "minecraft:wooden_door")
    || (vault && (gold?.typeId !== "minecraft:gold_ingot" || gold.amount !== 8))) {
    throw new Error("Kit is incomplete " + JSON.stringify({ site, state }));
  }
  return state;
}

function member(player) {
  return { id: player.id, name: player.name, survival: player.getGameMode() === GameMode.Survival,
    position: player.location, marker: slot(player, 7)?.nameTag ?? null };
}

function memberMarker(player) {
  return "Saved kit crew: " + player.name;
}

async function placeKit(dimension, player, site, stage) {
  const target = ground(site);
  const item = "cops_robbers:" + site.item;
  const start = { x: site.x + 0.5, y: 211, z: 4.25 };
  const rotation = { x: 48, y: 0 };
  player.teleport(start, { rotation });
  const inventory = player.getComponent("minecraft:inventory").container;
  inventory.setItem(0, new ItemStack(item));
  // Publish the actual support's runtime block ID after the member has joined.
  dimension.setBlockType(target, "minecraft:quartz_block");
  await system.waitTicks(8);
  const location = { block: [target.x, target.y, target.z] };
  // The product cancels the block interaction. Verify the preview and build through the member's feedback and world state.
  cue(player, stage + "-preview", "kit-block", location);
  await system.waitTicks(28);
  const preview = { item: slot(player)?.typeId, untouched: dimension.getBlock(door(site)).isAir };
  if (preview.item !== item || !preview.untouched) throw new Error("Preview changed the site " + stage);
  cue(player, stage + "-build", "kit-block", location);
  await waitFor(() => !slot(player) && dimension.getBlock(door(site)).typeId === "minecraft:wooden_door",
    "Missing member kit placement " + stage);
  cue(player, stage + "-settled", "hold");
  return { id: player.id, target, preview, consumed: !slot(player) };
}

function rays(dimension) {
  return [212.45, 213.35].flatMap(y => [0.35, 0.5, 0.65].map(offset =>
    dimension.getBlockFromRay({ x: NEW_BANK.doorX + offset, y, z: 5.3 }, { x: 0, y: 0, z: 1 },
      { maxDistance: 2.2, includePassableBlocks: false })?.block?.typeId ?? null));
}

async function enterBank(dimension, passenger) {
  const target = door(NEW_BANK);
  const closed = doorState(dimension, NEW_BANK);
  const closedRays = rays(dimension);
  dimension.fillBlocks(new BlockVolume({ x: 52, y: 211, z: 3 }, { x: 52, y: 211, z: 5 }), "minecraft:stone");
  const start = { x: 52.5, y: 212, z: 4.5 };
  passenger.teleport(start, { rotation: { x: 0, y: 0 } });
  await system.waitTicks(8);
  cue(passenger, "open-new-bank", "kit-block", { block: [target.x, target.y, target.z] });
  const observed = () => hitsAt(passenger, target, Direction.North, null);
  await waitFor(() => observed().length === 1 && dimension.getBlock(target).permutation.getState("open_bit") === true,
    "The guest could not use the corrected doorway");
  const opened = doorState(dimension, NEW_BANK);
  const openRays = rays(dimension);
  if (closedRays.some(hit => hit !== "minecraft:wooden_door") || openRays.some(Boolean)) {
    throw new Error("The corrected door has an unexpected collision panel");
  }
  cue(passenger, "walk-new-bank", "walk", { x: 52.5, z: 8.2 });
  let moveTicks = 0;
  await waitFor(() => {
    const input = passenger.inputInfo.getMovementVector();
    if (Math.hypot(input.x, input.y) >= 0.5) moveTicks++;
    return passenger.location.z >= 7.45 && passenger.location.y >= 211.9;
  }, "Guest did not cross the corrected door");
  if (!moveTicks) throw new Error("Missing native guest movement through the door");
  return { id: passenger.id, start, end: passenger.location, moveTicks, input: observed()[0],
    closed, opened, closedRays, openRays };
}

async function visit(dimension, driver, passenger) {
  const prior = world.getDynamicProperty(SAVE);
  await system.waitTicks(20);
  const oldStates = () => ({ bank: kitState(dimension, OLD_BANK), station: kitState(dimension, OLD_STATION) });
  if (!prior) {
    const bank = await placeKit(dimension, driver, OLD_BANK, "old-bank");
    const station = await placeKit(dimension, passenger, OLD_STATION, "old-station");
    const chest = dimension.getBlock({ x: 11, y: 213, z: 16 }).getComponent("minecraft:inventory").container;
    const journal = new ItemStack("minecraft:paper");
    journal.nameTag = "Original bank journal";
    chest.setItem(1, journal);
    for (const player of [driver, passenger]) {
      const marker = new ItemStack("minecraft:paper");
      marker.nameTag = memberMarker(player);
      player.getComponent("minecraft:inventory").container.setItem(7, marker);
    }
    const snapshot = { members: [member(driver), member(passenger)], kits: oldStates() };
    world.setDynamicProperty(SAVE, JSON.stringify(snapshot));
    return { visit: 1, ...snapshot, placements: { bank, station } };
  }
  const previous = JSON.parse(prior);
  const members = [member(driver), member(passenger)];
  const kits = oldStates();
  if (JSON.stringify(previous.kits) !== JSON.stringify(kits) || members.some((row, i) =>
    row.id !== previous.members[i].id || row.marker !== memberMarker([driver, passenger][i]) || !row.survival
    || Math.hypot(...["x", "y", "z"].map(axis => row.position[axis] - previous.members[i].position[axis])) >= 1)) {
    throw new Error("Saved bank, station or members changed on rejoin " + JSON.stringify({ previous, members, kits }));
  }
  passenger.teleport({ x: 48.5, y: 211, z: 3.5 });
  const placement = await placeKit(dimension, driver, NEW_BANK, "new-bank");
  const newBank = kitState(dimension, NEW_BANK);
  const doorway = await enterBank(dimension, passenger);
  if (JSON.stringify(oldStates()) !== JSON.stringify(kits)) throw new Error("New kit changed the old kits");
  return { visit: 2, members, kits, placement, newBank, doorway };
}

world.afterEvents.worldLoad.subscribe(async () => {
  const dimension = world.getDimension("overworld");
  try {
    const from = { x: 0, y: 210, z: 0 };
    const to = { x: 63, y: 219, z: 25 };
    await world.tickingAreaManager.createTickingArea("cops_kit_upgrade", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.spawnRadius = 0;
    if (!world.getDynamicProperty(SAVE)) {
      dimension.fillBlocks(new BlockVolume(from, { ...to, y: 210 }), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 4, y: 211, z: 2 });
    }
    ready = true;
    console.warn("COPS_KIT_UPGRADE_READY");
  } catch (error) {
    console.warn("COPS_KIT_UPGRADE_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (initialSpawn && PLAYERS.includes(player.name)) console.warn("COPS_KIT_UPGRADE_PLAYER " + player.name);
});

system.runInterval(async () => {
  if (!ready || started) return;
  const players = PLAYERS.map(name => world.getAllPlayers().find(player => player.name === name));
  if (players.some(player => !player)) return;
  started = true;
  try {
    if (players.some(player => player.getGameMode() !== GameMode.Survival)) throw new Error("Only Survival members are allowed");
    const result = await visit(world.getDimension("overworld"), ...players);
    console.warn("COPS_KIT_UPGRADE_VISIT " + JSON.stringify(result));
    for (const player of players) cue(player, "done", "done");
  } catch (error) {
    console.warn("COPS_KIT_UPGRADE_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
}, 5);

import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";

const DRIVER = "PatrolDriver";
const PASSENGER = "PatrolPassenger";
const CRUISER = "cops_robbers:police_cruiser";
const ROBBER = "cops_robbers:bank_robber";
const CONTROLS = "cops_robbers:vehicle_controls";
const CONCEALED = "cops_robbers:concealed";
const SIGNAL = "cops_robbers:signal_mode";
const SAVE = "joined_cops_qa";
const BANK = { x: 2, y: 211, z: 6 };
const STATION = { x: 25, y: 211, z: 9 };
const VAULT = { x: 11, y: 213, z: 16 };
const JAIL = { x: 28.5, y: 212, z: 17.5 };
const GARAGE = { x: 34.5, z: 13.5 };
const START = {
  [DRIVER]: { x: 14.5, y: 211, z: 3.5 },
  [PASSENGER]: { x: 18.5, y: 211, z: 3.5 },
};

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function signal(car) {
  return car.getProperty(SIGNAL);
}

function seats(car) {
  return car.getComponent("minecraft:rideable").getRiders().map(player => player.name);
}

function state(player) {
  const held = player.getComponent("minecraft:inventory").container.getItem(0);
  return {
    name: player.name, id: player.id, position: player.location,
    survival: player.getGameMode() === GameMode.Survival, controls: held?.typeId === CONTROLS && held.amount === 1,
  };
}

function cue(player, stage, action, target = { x: 0, z: 0 }) {
  player.onScreenDisplay.setActionBar("Patrol QA " + JSON.stringify({ stage, action, x: target.x, z: target.z }));
}

async function waitFor(label, predicate, details, ticks = 140) {
  for (let i = 0; i < ticks; i += 2) {
    if (predicate()) return;
    await system.waitTicks(2);
  }
  throw new Error(label + " " + JSON.stringify(details()));
}

async function walk(player, stage, target) {
  cue(player, stage, "walk", target);
  await waitFor(stage, () => distance(player.location, target) < 0.8, () => ({ at: player.location, target }), 220);
}

async function board(driver, passenger, car) {
  const has = player => seats(car).includes(player.name);
  if (!has(driver)) cue(driver, "mounted-driver", "board");
  await waitFor("Driver did not mount", () => has(driver), () => ({ vehicle: car.location, player: driver.location, seats: seats(car) }));
  if (!has(passenger)) cue(passenger, "mounted-passenger", "board");
  await waitFor("Passenger did not mount", () => has(passenger), () => ({ vehicle: car.location, player: passenger.location, seats: seats(car) }));
}

function receipt(player, car) {
  return { ...state(player), aboard: seats(car).includes(player.name) };
}

async function sampleSteering(driver, passenger, car, ticks) {
  const initial = { at: car.location, yaw: car.getRotation().y };
  const sample = { passengerInput: 0, driverInput: 0, maxTravel: 0, maxTurn: 0 };
  for (let i = 0; i < ticks; i++) {
    await system.waitTicks(1);
    const passengerIntent = passenger.inputInfo.getMovementVector();
    const driverIntent = driver.inputInfo.getMovementVector();
    if (Math.hypot(passengerIntent.x, passengerIntent.y) >= 0.5 && seats(car).includes(passenger.name)) sample.passengerInput++;
    if (Math.hypot(driverIntent.x, driverIntent.y) >= 0.5) sample.driverInput++;
    sample.maxTravel = Math.max(sample.maxTravel, distance(initial.at, car.location));
    sample.maxTurn = Math.max(sample.maxTurn, Math.abs(((car.getRotation().y - initial.yaw + 540) % 360) - 180));
  }
  return sample;
}

async function steerWithoutAuthority(driver, passenger, car) {
  // Let the vehicle finish aligning to the driver's idle view before measuring guest input.
  cue(driver, "steering-driver-idle", "hold");
  await system.waitTicks(14);
  const idle = await sampleSteering(driver, passenger, car, 16);
  cue(passenger, "passenger-steering", "steer");
  const attempt = await sampleSteering(driver, passenger, car, 32);
  cue(passenger, "passenger-controls", "use");
  await system.waitTicks(12);
  return { idle, attempt, signal: signal(car), seats: seats(car) };
}

async function initialPatrol(dimension, driver, passenger, car, gold, entry) {
  await board(driver, passenger, car);
  const dualRiders = { driver: receipt(driver, car), passenger: receipt(passenger, car) };
  const steering = await steerWithoutAuthority(driver, passenger, car);
  console.warn("COPS_JOINED_STEERING " + JSON.stringify(steering));
  cue(driver, "driver-lights", "use");
  await waitFor("The driver did not switch on lights", () => signal(car) === 1, () => ({ signal: signal(car), seats: seats(car) }));
  cue(driver, "driver-siren", "use");
  await waitFor("The driver did not switch on the siren", () => signal(car) === 2, () => ({ signal: signal(car) }));

  // Complete seat checks before activating the bank so the live robber gets a short head start.
  cue(passenger, "pre-chase-passenger-exit", "leave");
  await waitFor("Passenger exit before the patrol did not preserve the driver",
    () => !seats(car).includes(PASSENGER) && seats(car).includes(DRIVER), () => ({ seats: seats(car) }));
  cue(driver, "driver-starts-on-foot", "leave");
  await waitFor("Driver could not leave the cruiser to talk to the teller",
    () => seats(car).length === 0, () => ({ at: driver.location, seats: seats(car) }));
  await walk(driver, "cruiser-to-bank", { x: 8.5, z: 3.5 });
  await walk(driver, "approach-teller", { x: 8.5, z: 8.5 });

  const initialGold = gold();
  cue(driver, "start-robbery", "use");
  await waitFor("Driver did not start robbery", () => gold() === 0 && dimension.getEntities({ type: ROBBER }).length === 1,
    () => ({ gold: gold(), driver: driver.location, robberCount: dimension.getEntities({ type: ROBBER }).length }));
  const [robber] = dimension.getEntities({ type: ROBBER });
  const robbery = { id: robber.id, origin: robber.location, initialGold, vaultAfter: gold() };
  console.warn("COPS_JOINED_STARTED " + JSON.stringify(robbery));
  await walk(driver, "leave-bank", { x: 8.5, z: 3.5 });
  await walk(driver, "reach-cruiser", { x: 15.1, z: 3.5 });
  await board(driver, passenger, car);

  const driveFrom = car.location;
  let driven = 0;
  for (let i = 0; i < 150 && !robber.getProperty(CONCEALED); i++) {
    cue(driver, "chase", "drive", robber.location);
    driven = Math.max(driven, distance(driveFrom, car.location));
    await system.waitTicks(2);
  }
  cue(driver, "capture-stop", "hold");
  if (!robber.getProperty(CONCEALED)) {
    throw new Error("Cruiser never captured the original robber " + JSON.stringify({ car: car.location, robber: robber.location, driven }));
  }
  await system.waitTicks(8);
  const captured = { id: robber.id, concealed: robber.getProperty(CONCEALED), at: robber.location,
    cruiser: car.id, cruiserAt: car.location, driven, signal: signal(car), seats: seats(car) };
  cue(passenger, "passenger-exit", "leave");
  await waitFor("Passenger did not dismount while the driver stayed seated",
    () => !seats(car).includes(PASSENGER) && seats(car).includes(DRIVER),
    () => ({ car: car.location, passenger: passenger.location, seats: seats(car) }));
  const afterExit = { passenger: receipt(passenger, car), driver: receipt(driver, car), vaultGold: gold() };
  world.setDynamicProperty(SAVE, JSON.stringify({ car: car.id, robber: robber.id, passenger: passenger.id, driver: driver.id }));
  return { visit: 1, car: car.id, entry, robbery, dualRiders, steering, captured, afterExit };
}

async function resumedPatrol(driver, passenger, car, robber, gold, entry) {
  const resumed = { car: car.id, robber: robber.id, concealed: robber.getProperty(CONCEALED), signal: signal(car),
    vaultGold: gold(), driver: state(driver), passenger: state(passenger) };
  console.warn("COPS_JOINED_RESUMED " + JSON.stringify(resumed));
  await board(driver, passenger, car);

  cue(driver, "street-to-garage", "drive", { x: GARAGE.x, z: 3.5 });
  await waitFor("The driver did not steer along the street", () => distance(car.location, { x: GARAGE.x, z: 3.5 }) < 1,
    () => ({ at: car.location }), 380);
  cue(driver, "enter-garage", "drive", GARAGE);
  await waitFor("The original robber did not reach the assigned jail",
    () => !robber.getProperty(CONCEALED) && distance(robber.location, JAIL) < 0.8,
    () => ({ at: car.location, robber: robber.location, concealed: robber.getProperty(CONCEALED) }), 220);
  cue(driver, "garage-stop", "hold");
  cue(passenger, "passenger-jail-exit", "leave");
  await waitFor("The passenger did not exit at the station", () => !seats(car).includes(PASSENGER),
    () => ({ seats: seats(car), passenger: passenger.location }));
  const jailed = { id: robber.id, at: robber.location, concealed: robber.getProperty(CONCEALED), driver: receipt(driver, car),
    passenger: receipt(passenger, car), vaultGold: gold() };

  await walk(passenger, "station-to-street", { x: GARAGE.x, z: 3.5 });
  await walk(passenger, "street-to-bank", { x: 8.5, z: 3.5 });
  await walk(passenger, "return-to-teller", { x: 8.5, z: 8.5 });
  cue(passenger, "return-gold", "use");
  await waitFor("The passenger did not return the original eight gold", () => gold() === 8,
    () => ({ vault: gold(), passenger: passenger.location }));
  return { visit: 2, car: car.id, entry, resumed, jailed, goldReturned: gold() };
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: -5, y: 210, z: -7 };
    const to = { x: 49, y: 218, z: 32 };
    await world.tickingAreaManager.createTickingArea("joined_cops_patrol", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.doDayLightCycle = false;
    world.gameRules.spawnRadius = 0;
    const saved = JSON.parse(world.getDynamicProperty(SAVE) ?? "null");
    let car;
    if (!saved) {
      dimension.fillBlocks(new BlockVolume(from, { ...to, y: 210 }), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 15, y: 211, z: 3 });
      world.structureManager.place("cops_robbers:bank", dimension, BANK, { includeEntities: false });
      world.structureManager.place("cops_robbers:police_station", dimension, STATION, { includeEntities: false });
      dimension.spawnEntity("cops_robbers:teller", { x: 8.5, y: 212, z: 11.5 });
      dimension.spawnEntity("cops_robbers:cop", { x: 28.5, y: 212, z: 11.5 });
      dimension.getBlock(VAULT).getComponent("minecraft:inventory").container.setItem(0, new ItemStack("minecraft:gold_ingot", 8));
      car = dimension.spawnEntity(CRUISER, { x: 16.5, y: 211, z: 3.5 });
      // The adult prepares a clear bank entrance for the two-player route.
      dimension.fillBlocks(new BlockVolume({ x: 8, y: 212, z: 6 }, { x: 8, y: 213, z: 7 }), "minecraft:air");
      dimension.setBlockType({ x: 8, y: 211, z: 4 }, "minecraft:oak_slab");
      dimension.setBlockType({ x: 8, y: 211, z: 5 }, "minecraft:oak_planks");
      dimension.fillBlocks(new BlockVolume({ x: 33, y: 211, z: 8 }, { x: 36, y: 211, z: 8 }), "minecraft:oak_slab");
    } else {
      car = world.getEntity(saved.car);
    }
    const gold = () => {
      const item = dimension.getBlock(VAULT).getComponent("minecraft:inventory").container.getItem(0);
      return item ? (item.typeId === "minecraft:gold_ingot" ? item.amount : -1) : 0;
    };
    const joined = new Map();
    const entry = {};
    let running = false;
    world.afterEvents.playerSpawn.subscribe(async ({ player, initialSpawn }) => {
      if (!initialSpawn || !Object.hasOwn(START, player.name)) return;
      try {
        await system.waitTicks(12);
        if (!player.isValid) return;
        if (!car?.isValid) throw new Error("The original cruiser was unavailable");
        entry[player.name] = state(player);
        if (!saved) {
          player.getComponent("minecraft:inventory").container.setItem(0, new ItemStack(CONTROLS));
          player.teleport(START[player.name], { dimension });
        } else if (player.id !== (player.name === DRIVER ? saved.driver : saved.passenger)) {
          throw new Error("The original player identity did not survive restart");
        }
        joined.set(player.name, player);
        console.warn("COPS_JOINED_PLAYER " + player.name);
        if (joined.size !== 2 || running) return;
        running = true;
        await system.waitTicks(12);
        const driver = joined.get(DRIVER);
        const passenger = joined.get(PASSENGER);
        const result = saved
          ? await resumedPatrol(driver, passenger, car, world.getEntity(saved.robber), gold, entry)
          : await initialPatrol(dimension, driver, passenger, car, gold, entry);
        console.warn("COPS_JOINED_VISIT " + JSON.stringify(result));
        cue(driver, "complete", "done");
        cue(passenger, "complete", "done");
      } catch (error) {
        console.warn("COPS_TEST_FAIL " + error + " " + (error.stack ?? ""));
      }
    });
    console.warn("COPS_JOINED_READY");
  } catch (error) {
    console.warn("COPS_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});

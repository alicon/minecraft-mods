import { BlockVolume, GameMode, ItemStack, PlayerPermissionLevel, system, world } from "@minecraft/server";
import { startSurvivalObserver } from "./survival-observer.js";

const DOG = "mushroom_yorkie:mushroom_yorkie";
const KNOT = "minecraft:leash_knot";
const STATE = "qa_expedition_lead";
const FLOOR_Y = 220;
const TETHER_POST = false;
const LEAD_PHASE = { owner_lead: 11, owner_release: 12, guest_lead: 13, guest_walk: 14, guest_release: 15, complete: 16 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const readState = () => JSON.parse(world.getDynamicProperty(STATE) ?? "{}");
const writeState = state => world.setDynamicProperty(STATE, JSON.stringify(state));
const health = dog => dog.getComponent("minecraft:health")?.currentValue ?? 0;

startSurvivalObserver({ when: players => {
  if (players.length !== 2) return false;
  const { phase, owner, guest } = readState();
  return Boolean(phase && players.some(player => player.id === owner) && players.some(player => player.id === guest));
} });

function inputMode(player) {
  try {
    return player.inputInfo.lastInputModeUsed;
  } catch {
    return null;
  }
}

let running = false;
let loadedCompletedWorld = false;
let reopened = false;
let waitingForDogSince;
let guestAbsentWithOwner = false;
let guestRejoined = false;

function log(marker, state, dog) {
  const line = marker + " " + JSON.stringify({
    owner: state.owner, guest: state.guest, dog: dog.id, health: health(dog),
    guestPermission: "member", ownerLeadInput: state.ownerLeadInput ?? null,
    guestLeadInput: state.guestLeadInput ?? null, guestWalkInput: state.guestWalkInput ?? null,
  });
  console.warn(line);
  world.sendMessage(line);
}

function showAim(player, target, phase, rejoined) {
  // The action bar reports the live view ray. The runner still uses ordinary input.
  const eyes = player.getHeadLocation();
  const rotation = player.getRotation();
  const { location, label: kind, entity } = target;
  const dx = location.x - eyes.x;
  const dz = location.z - eyes.z;
  const horizontal = Math.hypot(dx, dz);
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  const pitch = Math.atan2(eyes.y - location.y, horizontal) * 180 / Math.PI;
  const turn = Math.round((yaw - rotation.y + 540) % 360 - 180) + 200;
  const tilt = Math.round(pitch - rotation.x) + 200;
  const range = Math.min(999, Math.round(horizontal * 100));
  const block = target.block ? player.getBlockFromViewDirection({ maxDistance: 4 })?.block : undefined;
  const hit = entity
    ? player.getEntitiesFromViewDirection({ maxDistance: 3 })[0]?.entity.id === entity.id
    : block && distance(block.location, target.block) === 0;
  const label = rejoined ? "RETURN 17" : phase === "complete" ? "DONE 16" : `${kind} ${LEAD_PHASE[phase]}`;
  player.onScreenDisplay.setActionBar(`QA ${label} ${turn} ${tilt} ${range} ${hit ? 1 : 0}`);
}

function aimTarget(state, dog, knot) {
  if (state.phase === "guest_walk" && state.walkPoint) {
    return { label: "PATH", location: state.walkPoint };
  }
  const releasing = state.phase === "owner_release" || state.phase === "guest_release";
  if (knot && (state.phase === "guest_lead" || state.phase === "guest_release")) {
    return { label: "KNOT", location: knot.location, entity: knot };
  }
  if (state.post && releasing) {
    const { x, y, z } = state.post;
    return { label: "POST", location: { x: x + .5, y: y + .7, z: z + .5 }, block: state.post };
  }
  return { label: "LEAD", location: { ...dog.location, y: dog.location.y + .25 }, entity: dog };
}

async function prepare(owner, guest) {
  const dimension = world.getDimension("overworld");
  if (owner.dimension.id !== dimension.id || guest.dimension.id !== dimension.id) {
    throw new Error("Both players must join the Overworld in the disposable world");
  }
  const x = Math.floor(owner.location.x);
  const z = Math.floor(owner.location.z);
  const from = { x: x - 5, y: FLOOR_Y, z: z - 6 };
  const to = { x: x + 15, y: FLOOR_Y, z: z + 7 };
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  // Generate the course independently of where the world placed its initial spawn.
  await world.tickingAreaManager.createTickingArea("qa_expedition_lead", {
    dimension, from, to: { ...to, y: FLOOR_Y + 3 },
  });
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:grass_block");
  const post = TETHER_POST ? { x: x + 3, y: FLOOR_Y + 1, z: z + 1 } : undefined;
  if (post) dimension.setBlockType(post, "minecraft:oak_fence");
  const pathMarker = { x: x + 13, y: FLOOR_Y, z: z + 1 };
  const walkPoint = { x: pathMarker.x + .5, y: FLOOR_Y + 1.5, z: pathMarker.z + .5 };
  dimension.setBlockType(pathMarker, "minecraft:yellow_concrete");
  const dogAt = { x: x + 0.5, y: FLOOR_Y + 1, z: z + 0.5 };
  const ownerAt = { ...dogAt, x: x - 1.5 };
  const guestAt = { ...dogAt, z: z + 3.5 };
  for (const [player, at] of [[owner, ownerAt], [guest, guestAt]]) {
    player.teleport(at, { dimension, facingLocation: dogAt });
    const inventory = player.getComponent("minecraft:inventory")?.container;
    if (!inventory || inventory.addItem(new ItemStack("minecraft:lead", 2))) {
      throw new Error("Could not provision leads in the test inventory");
    }
  }
  const dog = dimension.spawnEntity(DOG, dogAt);
  await system.waitTicks(5);
  if (!dog.getComponent("minecraft:tameable")?.tame(owner)) throw new Error("Could not tame the fixture dog");
  dog.nameTag = "Mushroom";
  dog.triggerEvent("mushroom_yorkie:equip_harness");
  for (let tick = 0; tick < 30 && !dog.hasComponent("minecraft:leashable"); tick += 2) {
    await system.waitTicks(2);
  }
  if (!dog.hasComponent("minecraft:leashable")) throw new Error("The fixture harness did not enable the native lead");
  world.setDefaultSpawnLocation(ownerAt);
  for (const [player, at] of [[owner, ownerAt], [guest, guestAt]]) {
    player.setSpawnPoint({ ...at, dimension });
  }
  const state = { owner: owner.id, guest: guest.id, dog: dog.id, phase: "owner_lead", post, walkPoint };
  writeState(state);
  log("MUSHROOM_LEAD_PAIR_READY", state, dog);
  owner.sendMessage(post
    ? "Attach the lead to Mushroom, then use the oak fence to tie him for the guest."
    : "Attach Mushroom's lead, then release him with an empty hand so the guest can attach theirs.");
  guest.sendMessage(post
    ? "Take Mushroom's lead from the oak fence, then walk toward the yellow marker."
    : "After the owner releases Mushroom, attach your lead and walk toward the yellow marker.");
}

async function observePair() {
  const players = world.getAllPlayers();
  const state = readState();
  if (state.phase === "complete" && !loadedCompletedWorld) {
    const onlyOwner = players.length === 1 && players[0].id === state.owner
      && players[0].getGameMode() === GameMode.Survival;
    if (onlyOwner) guestAbsentWithOwner = true;
    else if (!players.some(player => player.id === state.owner)) guestAbsentWithOwner = false;
  }
  if (players.length !== 2 || players.some(player => player.getGameMode() !== GameMode.Survival)) return;
  const owner = players.find(player => player.id === state.owner) ?? (state.phase ? undefined : players[0]);
  const guest = players.find(player => state.phase ? player.id === state.guest : player.id !== owner?.id);
  if (!owner || !guest) return;
  if (guest.playerPermissionLevel !== PlayerPermissionLevel.Member) {
    throw new Error("The guest must join as a Survival member");
  }
  if (!state.phase) {
    await prepare(owner, guest);
    return;
  }
  const dog = world.getEntity(state.dog);
  if (!dog?.isValid) {
    waitingForDogSince ??= system.currentTick;
    if (system.currentTick - waitingForDogSince > 240) throw new Error("Original Mushroom did not load");
    return;
  }
  waitingForDogSince = undefined;
  if (health(dog) <= 0 || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== owner.id) {
    throw new Error("Mushroom died or ownership changed");
  }
  const ownedDogs = dog.dimension.getEntities({ type: DOG })
    .filter(candidate => health(candidate) > 0 && candidate.getComponent("minecraft:is_tamed")?.tamedToPlayerId === owner.id);
  if (ownedDogs.length !== 1 || ownedDogs[0].id !== state.dog) {
    throw new Error("Expected exactly one living dog with the recorded identity and owner");
  }
  const lead = dog.getComponent("minecraft:leashable");
  if (!lead) throw new Error("The harnessed dog lost its native lead component");
  const holder = lead.leashHolder?.id ?? lead.leashHolderEntityId;
  const leashEntity = lead.leashHolder ?? (holder ? world.getEntity(holder) : undefined);
  const tether = state.post && leashEntity?.typeId === KNOT && distance(leashEntity.location, state.post) < 2
    ? leashEntity : undefined;
  const previousPhase = state.phase;
  if (LEAD_PHASE[previousPhase]) {
    const target = aimTarget(state, dog, tether);
    showAim(owner, target, previousPhase, guestRejoined);
    showAim(guest, target, previousPhase, guestRejoined);
  }
  switch (state.phase) {
    case "owner_lead":
      if (holder === owner.id) {
        state.ownerLeadInput = inputMode(owner);
        state.phase = "owner_release";
      }
      break;
    case "owner_release":
      if (!lead.isLeashed || tether) state.phase = "guest_lead";
      break;
    case "guest_lead":
      if (holder === guest.id) {
        state.guestLeadInput = inputMode(guest);
        state.guestLeadStart = dog.location;
        state.phase = "guest_walk";
      }
      break;
    case "guest_walk":
      if (holder !== guest.id) throw new Error("Mushroom lost the guest's lead during the walk");
      if (distance(dog.location, state.guestLeadStart) >= 3) {
        state.guestWalkInput = inputMode(guest);
        state.phase = "guest_release";
        guest.sendMessage(state.post
          ? "Mushroom walked with you. Tie him to the oak fence and break the knot to release him."
          : "Mushroom walked with you. Release his lead with an empty hand.");
      }
      break;
    case "guest_release":
      if (!lead.isLeashed) {
        state.phase = "complete";
        log("MUSHROOM_LEAD_HANDOFF_VERIFIED", state, dog);
        owner.sendMessage("Stay connected while the guest leaves and rejoins. Then save and reopen the world.");
      }
      break;
    case "complete":
      if (guestAbsentWithOwner && !guestRejoined) {
        guestRejoined = true;
        log("MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED", state, dog);
      }
      if (loadedCompletedWorld && !reopened) {
        reopened = true;
        log("MUSHROOM_LEAD_REOPEN_VERIFIED", state, dog);
      }
      return;
  }
  if (state.phase !== previousPhase) writeState(state);
}

world.afterEvents.worldLoad.subscribe(() => {
  loadedCompletedWorld = readState().phase === "complete";
  guestAbsentWithOwner = false;
  guestRejoined = false;
  console.warn("MUSHROOM_LEAD_CLIENT_WORLD_READY");
  const interval = system.runInterval(async () => {
    if (running) return;
    running = true;
    try {
      await observePair();
    } catch (error) {
      system.clearRun(interval);
      const message = "MUSHROOM_LEAD_TEST_FAIL " + String(error);
      console.warn(message);
      world.sendMessage(message);
    } finally {
      running = false;
    }
  }, 4);
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (initialSpawn && player.getGameMode() === GameMode.Survival && !readState().owner) {
    writeState({ owner: player.id });
    player.sendMessage("Waiting for a second Survival player in this disposable lead test.");
  }
});

world.afterEvents.playerLeave.subscribe(({ playerId }) => {
  if (playerId === readState().owner) guestAbsentWithOwner = false;
});

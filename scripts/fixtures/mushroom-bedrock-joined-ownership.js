import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import * as profile from "./meadow-profile.js";

const { daycare, frozenDaycareClock } = profile;

const OWNER = "MeadowOwner";
const GUEST = "MeadowGuest";
const DOG = "mushroom_yorkie:mushroom_yorkie";
const EGG = "mushroom_yorkie:adoption_tag";
const HARNESS = "mushroom_yorkie:yorkie_harness";
const BALL = "mushroom_yorkie:yorkie_ball";
const TOY_OWNER = "mushroom_yorkie:fetch_thrower";
const BALL_NAMES = { owner: "Meadow Owner Ball", guest: "Meadow Guest Ball" };
const SAVE = "meadow_ownership_rejoin";
const start = {
  [OWNER]: { x: 53.5, y: 101, z: 60.5 },
  [GUEST]: { x: 59.5, y: 101, z: 60.5 },
};

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const distance3D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const inventory = player => player.getComponent("minecraft:inventory").container;
const tamedTo = dog => dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId;
const seated = dog => dog.getProperty("mushroom_yorkie:ordered_sit");
const harnessed = dog => dog.getProperty("mushroom_yorkie:wearing_harness");

function items(player) {
  const contents = inventory(player);
  const result = { eggs: 0, harnesses: 0, leads: 0, guides: 0 };
  const names = { [EGG]: "eggs", [HARNESS]: "harnesses", "minecraft:lead": "leads", "mushroom_yorkie:field_guide": "guides" };
  for (let slot = 0; slot < contents.size; slot++) {
    const item = contents.getItem(slot);
    if (item && Object.hasOwn(names, item.typeId)) result[names[item.typeId]] += item.amount;
  }
  return result;
}

function playerState(player) {
  return { name: player.name, id: player.id, position: player.location, survival: player.getGameMode() === GameMode.Survival,
    inventory: items(player) };
}

function dogState(dog) {
  return {
    id: dog.id, owner: tamedTo(dog), position: dog.location, health: dog.getComponent("minecraft:health").currentValue,
    harnessed: harnessed(dog), seated: seated(dog), holder: holder(dog) ?? null,
  };
}

function holder(dog) {
  const leash = dog.getComponent("minecraft:leashable");
  return leash?.leashHolder?.id ?? leash?.leashHolderEntityId;
}

function cue(player, stage, action, { dog, slot = 8, at = start[OWNER] } = {}) {
  player.onScreenDisplay.setActionBar("Meadow QA " + JSON.stringify({ stage, action, dog: dog?.id, slot, x: at.x, z: at.z }));
}

async function waitFor(message, predicate, details, ticks = 100) {
  for (let i = 0; i < ticks; i += 2) {
    if (predicate()) return;
    await system.waitTicks(2);
  }
  throw new Error(message + " " + JSON.stringify(details()));
}

async function walk(player, stage, at) {
  cue(player, stage, "walk", { at });
  await waitFor(stage, () => distance(player.location, at) <= 0.9, () => ({ player: player.location, at }), 160);
}

async function approach(player, stage, dog) {
  if (distance(player.location, dog.location) < 2.7) return;
  const pet = dog.location;
  const from = player.location;
  const scale = 1.25 / distance(from, pet);
  const at = { x: pet.x + (from.x - pet.x) * scale, z: pet.z + (from.z - pet.z) * scale };
  await walk(player, stage, at);
}

function pups(dimension, player) {
  return dimension.getEntities({ type: DOG }).filter(dog => tamedTo(dog) === player.id);
}

async function adoptPair(dimension, owner, guest) {
  const before = { owner: playerState(owner), guest: playerState(guest), dogs: dimension.getEntities({ type: DOG }).length };
  for (const [player, x] of [[owner, 53], [guest, 59]]) {
    dimension.setBlockType({ x, y: 100, z: 58 }, "minecraft:grass_block");
    await system.waitTicks(4);
    cue(player, "adopt", "adopt", { slot: 0 });
  }
  await waitFor("Two native eggs did not create distinct owned dogs", () => dimension.getEntities({ type: DOG }).length === 2
    && pups(dimension, owner).length === 1 && pups(dimension, guest).length === 1
    && [owner, guest].every(player => items(player).eggs === 1 && items(player).guides === 1),
  () => ({ owner: playerState(owner), guest: playerState(guest), pets: dimension.getEntities({ type: DOG }).map(dogState) }));
  const [ownerDog] = pups(dimension, owner);
  const [guestDog] = pups(dimension, guest);
  const adopted = { owner: dogState(ownerDog), guest: dogState(guestDog) };
  console.warn("MEADOW_JOINED_ADOPTED " + JSON.stringify(adopted));
  return { before, adopted, ownerDog, guestDog };
}

async function nativeAdoption(dimension, owner, guest) {
  const { before, adopted, ownerDog, guestDog } = await adoptPair(dimension, owner, guest);
  cue(owner, "duplicate-adoption", "adopt", { slot: 4 });
  cue(guest, "duplicate-adoption", "adopt", { slot: 4 });
  await system.waitTicks(18);
  const duplicates = { owner: items(owner), guest: items(guest), pets: dimension.getEntities({ type: DOG }).map(dog => dog.id).sort() };

  await approach(guest, "guest-approaches-owners-dog", ownerDog);
  let wrongHarnessInput = false;
  world.beforeEvents.playerInteractWithEntity.subscribe(({ player, target, itemStack }) => {
    if (player.id === guest.id && target.id === ownerDog.id && itemStack?.typeId === HARNESS) wrongHarnessInput = true;
  });
  cue(guest, "guest-harness-refused", "harness", { dog: ownerDog, slot: 1 });
  await waitFor("Guest did not try a real harness interaction", () => wrongHarnessInput,
    () => ({ guest: guest.location, dog: ownerDog.location }));
  await system.waitTicks(12);
  const refused = { attempted: wrongHarnessInput, ownerDog: dogState(ownerDog), guest: items(guest) };

  await approach(guest, "guest-approaches-own-dog", guestDog);
  cue(owner, "owner-equips-harness", "harness", { dog: ownerDog, slot: 1 });
  cue(guest, "guest-equips-own-harness", "harness", { dog: guestDog, slot: 1 });
  await waitFor("Both owners did not equip correct harnesses",
    () => [ownerDog, guestDog].every(harnessed) && [owner, guest].every(player => items(player).harnesses === 0),
    () => ({ owner: dogState(ownerDog), guest: dogState(guestDog), ownerItems: items(owner), guestItems: items(guest) }));
  const harnesses = { owner: dogState(ownerDog), guest: dogState(guestDog) };
  console.warn("MEADOW_JOINED_HARNESSED " + JSON.stringify(harnesses));

  await approach(guest, "guest-approaches-for-walk", ownerDog);
  cue(guest, "guest-attaches-lead", "lead", { dog: ownerDog, slot: 5 });
  await waitFor("Guest could not attach a native lead", () => holder(ownerDog) === guest.id,
    () => ({ guest: guest.location, dog: dogState(ownerDog), items: items(guest) }));
  const leadStart = dogState(ownerDog);
  const walkTo = { x: 52.5, z: 74.5 };
  const ownerStart = owner.location;
  const guestStart = guest.location;
  cue(guest, "guest-walks-owners-dog", "walk", { at: walkTo });
  await waitFor("The guest's lead did not guide the original dog",
    () => holder(ownerDog) === guest.id && distance(leadStart.position, ownerDog.location) >= 3
      && distance(guestStart, guest.location) >= 5,
    () => ({ dog: dogState(ownerDog), guest: guest.location, owner: owner.location }), 200);
  const lead = { start: leadStart, end: dogState(ownerDog), guestMoved: distance(guestStart, guest.location),
    ownerMoved: distance(ownerStart, owner.location) };
  cue(guest, "stop-walk", "hold");
  await approach(guest, "guest-reaches-lead", ownerDog);
  cue(guest, "guest-releases-lead", "release", { dog: ownerDog });
  await waitFor("The guest could not release the native lead", () => !holder(ownerDog),
    () => ({ guest: guest.location, dog: dogState(ownerDog) }));
  // Let ordinary pickup finish before taking the saved-inventory witness.
  const returnedLead = () => dimension.getEntities({
    type: "minecraft:item", location: guest.location, maxDistance: 5,
  }).find(entity => entity.getComponent("minecraft:item")?.itemStack?.typeId === "minecraft:lead");
  const startingLeads = before.guest.inventory.leads;
  await waitFor("Released lead did not appear", () => items(guest).leads === startingLeads || returnedLead(),
    () => ({ guest: guest.location, item: items(guest) }));
  const loose = returnedLead();
  if (loose && items(guest).leads < startingLeads) await walk(guest, "guest-recovers-returned-lead", loose.location);
  await waitFor("Guest did not pick up the released lead", () => items(guest).leads === startingLeads,
    () => ({ guest: guest.location, item: items(guest), loose: returnedLead()?.location }));
  cue(guest, "recovered-lead-settle", "hold");
  lead.recovered = items(guest).leads;
  console.warn("MEADOW_JOINED_RECOVERED_LEAD " + JSON.stringify({ guest: guest.id, leads: lead.recovered }));
  const atSave = { owner: playerState(owner), guest: playerState(guest), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog) };
  world.setDynamicProperty(SAVE, JSON.stringify({ owner: owner.id, guest: guest.id, ownerDog: ownerDog.id, guestDog: guestDog.id }));
  return { visit: 1, before, adopted, duplicates, refused, harnesses, lead, atSave };
}

async function reopenedOwnership(dimension, owner, guest, saved) {
  const [ownerDog] = pups(dimension, owner);
  const [guestDog] = pups(dimension, guest);
  if (owner.id !== saved.owner || guest.id !== saved.guest || ownerDog?.id !== saved.ownerDog || guestDog?.id !== saved.guestDog) {
    throw new Error("The original owners or dogs changed at rejoin");
  }
  const entry = { owner: playerState(owner), guest: playerState(guest), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog) };
  for (const [role, player, pup] of [["owner", owner, ownerDog], ["guest", guest, guestDog]]) {
    await approach(player, role + "-finds-own-dog-after-rejoin", pup);
    const wasSeated = seated(pup);
    cue(player, role + "-orders-own-dog-after-rejoin", "touch", { dog: pup });
    await waitFor(role + " could not order their own dog after rejoin",
      () => seated(pup) !== wasSeated && tamedTo(pup) === player.id,
      () => ({ player: player.location, dog: dogState(pup) }));
  }
  return { visit: 2, entry, after: { owner: playerState(owner), guest: playerState(guest), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog) } };
}

function balls(player) {
  const contents = inventory(player);
  const result = [];
  for (let slot = 0; slot < contents.size; slot++) {
    const item = contents.getItem(slot);
    if (item?.typeId === BALL) result.push({ slot, name: item.nameTag, amount: item.amount });
  }
  return result;
}

async function nativeDaycare(dimension, owner, guest, saved) {
  if (!saved) await adoptPair(dimension, owner, guest);
  const pair = { owner: { player: owner, dog: pups(dimension, owner)[0] },
    guest: { player: guest, dog: pups(dimension, guest)[0] } };
  const snapshot = () => Object.fromEntries(Object.entries(pair).map(([role, { player, dog }]) =>
    [role, { player: playerState(player), dog: dogState(dog), balls: balls(player) }]));
  const before = snapshot();
  const time = () => ({ tick: system.currentTick, absolute: world.getAbsoluteTime() });
  const started = time();
  const clock = () => ({ daylight: world.gameRules.doDayLightCycle, started, latest: time() });
  let overlap;
  const carried = {};
  const observedDrops = {};
  for (const [role, member] of Object.entries(before)) {
    if (member.balls.length !== 1 || member.balls[0].name !== BALL_NAMES[role] || member.balls[0].amount !== 1
        || (saved && (member.player.id !== saved[role] || member.dog.id !== saved[role + "Dog"]))) {
      throw new Error("Daycare needs the two original owners, dogs and their own balls " + JSON.stringify(before));
    }
    cue(pair[role].player, "daycare-throw", "throw", { slot: member.balls[0].slot, at: { x: 56.5, z: 66.5 } });
  }
  await waitFor("The original dogs did not return the two thrown balls", () => {
    const throws = {};
    for (const item of dimension.getEntities({ type: "minecraft:item", tags: ["mushroom_fetch_toy"] })) {
      const name = item.getComponent("minecraft:item").itemStack.nameTag;
      const role = Object.keys(BALL_NAMES).find(key => BALL_NAMES[key] === name);
      if (!role) continue;
      // The product's ownership property can be hidden from a separate behavior pack.
      const credited = item.getDynamicProperty(TOY_OWNER);
      if (credited !== undefined && credited !== pair[role].player.id) {
        throw new Error("A thrown ball was credited to another owner " + JSON.stringify({ role, credited, name }));
      }
      const position = item.location;
      throws[role] = { id: item.id, name, credited: credited ?? null, position };
      const separation = distance3D(pair[role].dog.location, position);
      const seen = observedDrops[role] ??= { first: position, nearest: separation };
      seen.last = position;
      seen.nearest = Math.min(seen.nearest, separation);
    }
    if (!overlap && throws.owner && throws.guest) {
      overlap = { tick: system.currentTick, throws,
        ownerToGuestBall: distance3D(pair.owner.dog.location, throws.guest.position),
        guestToOwnerBall: distance3D(pair.guest.dog.location, throws.owner.position) };
    }
    for (const [role, { dog }] of Object.entries(pair)) {
      const item = dog.getComponent("minecraft:inventory").container.getItem(0);
      if (item?.typeId !== BALL) continue;
      if (item.nameTag !== BALL_NAMES[role]) throw new Error("A dog carried another owner's ball");
      carried[role] ??= { dog: dog.id, ball: item.nameTag, tick: system.currentTick };
    }
    return overlap && Object.entries(pair).every(([role, { player, dog }]) => {
      const returned = balls(player);
      return carried[role] && returned.length === 1 && returned[0].name === BALL_NAMES[role]
        && returned[0].amount === 1 && !dog.getComponent("minecraft:inventory").container.getItem(0);
    });
  }, () => ({ clock: clock(), overlap, observedDrops, carried, players: snapshot(), dogGoals: Object.fromEntries(
    Object.entries(pair).map(([role, { dog }]) => [role, { home: dog.getProperty("mushroom_yorkie:home_goal"),
      seeking: dog.getProperty("mushroom_yorkie:fetch_seeking"), busy: dog.getProperty("mushroom_yorkie:fetch_busy") }]),
  ) }), 250);

  const after = snapshot();
  world.setDynamicProperty(SAVE, JSON.stringify({ owner: owner.id, guest: guest.id,
    ownerDog: pair.owner.dog.id, guestDog: pair.guest.dog.id }));
  return { visit: saved ? 2 : 1, before, after, overlap, carried, clock: clock() };
}

if (!profile.walkInterruption) world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 46, y: 100, z: 50 };
    const to = { x: 74, y: 107, z: 82 };
    await world.tickingAreaManager.createTickingArea("meadow_ownership", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.doDayLightCycle = daycare && !frozenDaycareClock;
    world.gameRules.spawnRadius = 0;
    world.setTimeOfDay(1000);
    const saved = JSON.parse(world.getDynamicProperty(SAVE) ?? "null");
    if (!saved) {
      dimension.fillBlocks(new BlockVolume(from, { ...to, y: 100 }), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 55, y: 101, z: 60 });
    }
    const connected = new Map();
    let running = false;
    world.afterEvents.playerSpawn.subscribe(async ({ player, initialSpawn }) => {
      if (!initialSpawn || !Object.hasOwn(start, player.name)) return;
      try {
        await system.waitTicks(10);
        if (!player.isValid) return;
        if (!saved) {
          player.teleport(start[player.name], { dimension });
          inventory(player).setItem(0, new ItemStack(EGG));
          inventory(player).setItem(1, new ItemStack(HARNESS));
          inventory(player).setItem(4, new ItemStack(EGG));
          if (player.name === GUEST) inventory(player).setItem(5, new ItemStack("minecraft:lead", 2));
          if (daycare) {
            const ball = new ItemStack(BALL);
            ball.nameTag = BALL_NAMES[player.name === OWNER ? "owner" : "guest"];
            inventory(player).setItem(2, ball);
          }
        }
        connected.set(player.name, player);
        console.warn("MEADOW_JOINED_PLAYER " + player.name);
        if (running || connected.size !== 2) return;
        running = true;
        await system.waitTicks(12);
        const owner = connected.get(OWNER);
        const guest = connected.get(GUEST);
        const visit = daycare ? await nativeDaycare(dimension, owner, guest, saved)
          : saved ? await reopenedOwnership(dimension, owner, guest, saved) : await nativeAdoption(dimension, owner, guest);
        console.warn("MEADOW_JOINED_VISIT " + JSON.stringify(visit));
        for (const member of connected.values()) cue(member, "complete", "done");
      } catch (error) {
        console.warn("MUSHROOM_TEST_FAIL " + error + " " + (error.stack ?? ""));
      }
    });
    console.warn("MEADOW_JOINED_READY");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});

export { OWNER, GUEST, DOG, EGG, HARNESS, start, inventory, items, playerState, dogState,
  holder, seated, harnessed, tamedTo, cue, waitFor, walk, approach, adoptPair, distance };

import { BlockVolume, EntityDamageCause, GameMode, ItemStack, system, world } from "@minecraft/server";
import { OWNER, GUEST, DOG, EGG, HARNESS, start, inventory, items, playerState, dogState,
  holder, seated, harnessed, tamedTo, cue, waitFor, walk, approach, adoptPair, distance } from "./mushroom-bedrock-joined-ownership.js";

const LEAD = "minecraft:lead";
const attempts = [];
const member = name => world.getAllPlayers().find(player => player.name === name);

function leads(dimension) {
  return dimension.getEntities({ type: "minecraft:item" }).flatMap(entity => {
    const item = entity.getComponent("minecraft:item")?.itemStack;
    return item?.typeId === LEAD ? [{ id: entity.id, at: entity.location, count: item.amount }] : [];
  });
}

function seenBy(player, dog, sneak, since) {
  return attempts.find(row => row.player === player.id && row.dog === dog.id && row.sneak === sneak
    && row.tick >= since && row.item === null);
}

world.beforeEvents.playerInteractWithEntity.subscribe(({ player, target, itemStack }) => {
  if (target.typeId === DOG && (player.name === OWNER || player.name === GUEST)) {
    attempts.push({ player: player.id, dog: target.id, item: itemStack?.typeId ?? null,
      sneak: player.isSneaking, tick: system.currentTick, distance: distance(player.location, target.location) });
  }
});

async function equip(owner, guest, ownerDog, guestDog) {
  cue(owner, "owner-harness", "harness", { dog: ownerDog, slot: 1 });
  cue(guest, "guest-harness", "harness", { dog: guestDog, slot: 1 });
  await waitFor("Owners could not fit their harnesses", () => [ownerDog, guestDog].every(harnessed)
    && [owner, guest].every(player => items(player).harnesses === 0), () => [dogState(ownerDog), dogState(guestDog)]);
}

async function exchangeWalks(owner, guest, ownerDog, guestDog) {
  const pairs = { owner: { player: owner, dog: guestDog, target: { x: 69.5, z: 66.5 } },
    guest: { player: guest, dog: ownerDog, target: { x: 48.5, z: 71.5 } } };
  for (const [role, { player, dog }] of Object.entries(pairs)) {
    await approach(player, role + "-approaches-other-dog", dog);
    cue(player, role + "-leashes-other-dog", "lead", { dog, slot: 5 });
    await waitFor("The other owner's Yorkie did not accept a lead", () => holder(dog) === player.id, () => dogState(dog));
    cue(player, role + "-holds-lead", "hold");
  }
  const snapshot = ({ player, dog }) => ({ player: playerState(player), dog: dogState(dog) });
  const before = Object.fromEntries(Object.entries(pairs).map(([role, pair]) => [role, snapshot(pair)]));
  for (const [role, { player, target }] of Object.entries(pairs)) cue(player, role + "-walks-other-dog", "walk", { at: target });
  await waitFor("Both swapped dogs did not walk together", () => Object.entries(pairs).every(([role, { player, dog }]) =>
    holder(dog) === player.id && distance(dog.location, before[role].dog.position) >= 3
      && distance(player.location, before[role].player.position) >= 5), () => Object.values(pairs).map(snapshot), 230);
  for (const [role, { player }] of Object.entries(pairs)) cue(player, role + "-stops-walk", "hold");
  const after = Object.fromEntries(Object.entries(pairs).map(([role, pair]) => [role, snapshot(pair)]));
  return { before, after };
}

async function testForeignControl(player, dog, stage, sneak = false) {
  await approach(player, stage + "-approach", dog);
  const before = dogState(dog);
  const tick = system.currentTick;
  cue(player, stage, sneak ? "crouch-touch" : "touch", { dog });
  await waitFor("Foreign dog input did not reach the server " + stage, () => seenBy(player, dog, sneak, tick),
    () => ({ player: playerState(player), dog: dogState(dog), attempts }));
  await system.waitTicks(9);
  const after = dogState(dog);
  cue(player, stage + "-hold", "hold");
  if (before.seated !== after.seated || before.owner !== after.owner
      || before.harnessed !== after.harnessed || after.position.y - before.position.y > 0.4) {
    throw new Error("A foreign player controlled the dog " + JSON.stringify({ stage, before, after }));
  }
  return { before, after, attempt: seenBy(player, dog, sneak, tick) };
}

async function carryInterruptedByDeath(owner, guest, dog) {
  cue(owner, "owner-stands-after-set-down", "hold");
  await system.waitTicks(10);
  await approach(owner, "owner-approaches-dog-before-death", dog);
  const floor = owner.location;
  const id = owner.id;
  cue(owner, "owner-lifts-before-death", "crouch-touch", { dog });
  await waitFor("The owner did not lift their dog before the death probe", () => dog.location.y - floor.y >= 0.45,
    () => ({ owner: playerState(owner), dog: dogState(dog) }));
  const lifted = dogState(dog);
  let died;
  let respawned;
  const onDeath = ({ deadEntity, damageSource }) => {
    if (deadEntity.id === id) died = { id, cause: damageSource.cause, tick: system.currentTick };
  };
  const onSpawn = ({ player, initialSpawn }) => {
    if (player.id === id && !initialSpawn) respawned = { player: playerState(player), tick: system.currentTick };
  };
  world.afterEvents.entityDie.subscribe(onDeath);
  world.afterEvents.playerSpawn.subscribe(onSpawn);
  try {
    // Stage a real owner death on dry land beside the owner’s dog. Never damage the dog.
    world.gameRules.keepInventory = true;
    owner.applyDamage(100, { cause: EntityDamageCause.fall });
    await waitFor("The staged owner death was not observed", () => !!died, () => dogState(dog));
    await waitFor("The same carried dog did not return to the last dry ground", () =>
      Math.abs(dog.location.y - floor.y) < 0.1 && distance(dog.location, floor) < 1.5,
    () => ({ dog: dogState(dog), floor }));
    const lowered = { ...dogState(dog), tick: system.currentTick };
    console.warn("MEADOW_WALK_DEATH_GROUNDED " + JSON.stringify({ died, lifted, floor, lowered }));
    await waitFor("The original owner did not respawn through native input", () => !!respawned,
      () => ({ members: world.getAllPlayers().map(playerState), lowered }), 220);
    owner = member(OWNER);
    if (owner.id !== id) throw new Error("A different player respawned");
    const refused = await testForeignControl(guest, dog, "guest-tries-lift-after-owner-death", true);
    await approach(owner, "respawned-owner-finds-original-dog", dog);
    const wasSeated = seated(dog);
    cue(owner, "respawned-owner-orders-original-dog", "touch", { dog });
    await waitFor("The respawned owner could not command the original dog", () => seated(dog) !== wasSeated,
      () => ({ owner: playerState(owner), dog: dogState(dog) }));
    return { floor, lifted, died, lowered, respawned, refused, ownerCue: { wasSeated, dog: dogState(dog) } };
  } finally {
    world.gameRules.keepInventory = false;
    world.afterEvents.entityDie.unsubscribe(onDeath);
    world.afterEvents.playerSpawn.unsubscribe(onSpawn);
  }
}

async function run(dimension, owner, guest) {
  const { adopted, ownerDog, guestDog } = await adoptPair(dimension, owner, guest);
  await equip(owner, guest, ownerDog, guestDog);
  const walkExchange = await exchangeWalks(owner, guest, ownerDog, guestDog);
  const ownerId = owner.id;
  cue(owner, "owner-leaves-with-reciprocal-lead", "done");
  await waitFor("The active lead holder did not disconnect", () => !member(OWNER), () => world.getAllPlayers().map(playerState), 180);
  await system.waitTicks(12);
  const absent = { online: world.getAllPlayers().map(playerState), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog), loose: leads(dimension) };
  if (holder(ownerDog) !== guest.id) throw new Error("The continuing handler lost their lead on the other dog " + JSON.stringify(absent));

  // The guest is still allowed to walk the original dog while that dog's owner is offline.
  const origin = ownerDog.location;
  const guestOrigin = guest.location;
  cue(guest, "guest-continues-offline-owner-walk", "walk", { at: { x: 50.5, z: 78.5 } });
  await waitFor("Guest could not continue the other dog's walk", () => holder(ownerDog) === guest.id
    && distance(origin, ownerDog.location) >= 3 && distance(guestOrigin, guest.location) >= 5,
  () => ({ guest: playerState(guest), dog: dogState(ownerDog) }), 175);
  const continued = { origin, end: dogState(ownerDog), guestMoved: distance(guestOrigin, guest.location) };
  cue(guest, "guest-stops-offline-walk", "hold");
  await approach(guest, "guest-reaches-offline-owner-dog", ownerDog);
  const beforeRelease = leads(dimension).map(item => item.id);
  cue(guest, "guest-releases-offline-owner-dog", "release", { dog: ownerDog });
  await waitFor("The guest could not remove their own lead", () => !holder(ownerDog), () => dogState(ownerDog));
  const returned = () => leads(dimension).find(item => !beforeRelease.includes(item.id) && distance(item.at, guest.location) <= 5);
  await waitFor("Released lead was not returned", () => items(guest).leads === 1 || returned(), () => leads(dimension));
  const toRecover = returned();
  if (toRecover && items(guest).leads === 0) await walk(guest, "guest-recovers-offline-lead", toRecover.at);
  await waitFor("Guest did not pick up the released lead", () => items(guest).leads === 1, () => items(guest));
  const released = { guest: playerState(guest), dog: dogState(ownerDog), loose: leads(dimension) };
  const whileAway = await testForeignControl(guest, ownerDog, "guest-tries-sit-while-owner-away");
  console.warn("MEADOW_WALK_REJOIN_READY");
  await waitFor("The original owner did not rejoin", () => member(OWNER), () => world.getAllPlayers().map(playerState), 900);
  owner = member(OWNER);
  if (owner.id !== ownerId) throw new Error("A different owner returned");
  await system.waitTicks(28);
  const rejoined = { owner: playerState(owner), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog), loose: leads(dimension) };
  const roundTripLead = rejoined.loose.find(item => absent.loose.some(previous => previous.id === item.id));
  if (!roundTripLead || roundTripLead.count !== 1) throw new Error("The disconnected handler's lead is missing");
  await walk(owner, "owner-recovers-the-lead-from-disconnect", roundTripLead.at);
  await waitFor("The returning handler could not pick up their dropped lead", () => items(owner).leads === 1,
    () => ({ owner: playerState(owner), loose: leads(dimension) }));
  const recovered = { owner: playerState(owner), guest: playerState(guest), loose: leads(dimension), id: roundTripLead.id };
  const afterRejoin = await testForeignControl(guest, ownerDog, "guest-tries-sit-after-owner-return");
  await approach(owner, "owner-finds-original-dog", ownerDog);
  const wasSeated = seated(ownerDog);
  cue(owner, "returning-owner-sit", "touch", { dog: ownerDog });
  await waitFor("The returning owner's cue did not change the original dog's posture", () => seated(ownerDog) !== wasSeated,
    () => dogState(ownerDog));
  const ownCue = { wasSeated, dog: dogState(ownerDog) };
  if (!seated(ownerDog)) {
    cue(owner, "returning-owner-idles", "hold");
    await system.waitTicks(9);
    cue(owner, "returning-owner-sits-before-lift", "touch", { dog: ownerDog });
    await waitFor("The original owner could not sit the dog", () => seated(ownerDog), () => dogState(ownerDog));
  }
  const foreignLift = await testForeignControl(guest, ownerDog, "guest-tries-lift-after-owner-return", true);
  await approach(owner, "original-owner-at-lift", ownerDog);
  const ground = ownerDog.location;
  cue(owner, "returning-owner-lifts-own-dog", "crouch-touch", { dog: ownerDog });
  await waitFor("The returning owner could not lift the same seated dog", () => ownerDog.location.y - ground.y >= 0.45,
    () => ({ dog: dogState(ownerDog), owner: playerState(owner), attempts }));
  const lifted = { ground, dog: dogState(ownerDog) };
  cue(owner, "returning-owner-stands", "hold");
  await system.waitTicks(10);
  cue(owner, "returning-owner-sets-down-own-dog", "crouch");
  await waitFor("The original dog did not return to the floor", () => Math.abs(ownerDog.location.y - ground.y) < 0.1,
    () => dogState(ownerDog));
  const putDown = dogState(ownerDog);
  const death = await carryInterruptedByDeath(owner, guest, ownerDog);
  owner = member(OWNER);
  const final = { owner: playerState(owner), guest: playerState(guest), ownerDog: dogState(ownerDog), guestDog: dogState(guestDog),
    loose: leads(dimension), dogs: dimension.getEntities({ type: DOG }).map(dog => dog.id).sort() };
  if (tamedTo(ownerDog) !== owner.id || tamedTo(guestDog) !== guest.id || final.dogs.length !== 2) {
    throw new Error("The original ownership or dog count changed");
  }
  console.warn("MEADOW_WALK_SCENARIO " + JSON.stringify({ adopted, walkExchange, absent, continued, released, whileAway, rejoined,
    recovered, afterRejoin, ownCue, foreignLift, lifted, putDown, death, final }));
  for (const player of [owner, guest]) cue(player, "complete", "done");
}

world.afterEvents.playerSpawn.subscribe(async ({ player, initialSpawn }) => {
  if (!initialSpawn || (player.name !== OWNER && player.name !== GUEST)) return;
  console.warn("MEADOW_WALK_PLAYER " + player.name);
});

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 46, y: 100, z: 50 };
    const to = { x: 74, y: 108, z: 82 };
    await world.tickingAreaManager.createTickingArea("meadow_reciprocal_walk", { dimension, from, to });
    dimension.fillBlocks(new BlockVolume(from, { ...to, y: 100 }), "minecraft:stone");
    world.gameRules.doMobSpawning = false;
    world.gameRules.doDayLightCycle = false;
    world.gameRules.spawnRadius = 0;
    world.setTimeOfDay(1000);
    world.setDefaultSpawnLocation({ x: 55, y: 101, z: 60 });
    console.warn("MEADOW_WALK_READY");
    await waitFor("Both members did not join", () => member(OWNER) && member(GUEST), () => world.getAllPlayers().map(playerState), 1500);
    const owner = member(OWNER);
    const guest = member(GUEST);
    for (const player of [owner, guest]) {
      if (player.getGameMode() !== GameMode.Survival) throw new Error("Both members must use Survival");
      player.teleport(start[player.name], { dimension });
      inventory(player).setItem(0, new ItemStack(EGG));
      inventory(player).setItem(1, new ItemStack(HARNESS));
      inventory(player).setItem(4, new ItemStack(EGG));
      inventory(player).setItem(5, new ItemStack(LEAD));
    }
    await system.waitTicks(16);
    await run(dimension, owner, guest);
  } catch (error) {
    console.warn("MEADOW_WALK_TEST_FAIL " + error + " " + (error.stack ?? ""));
  }
});

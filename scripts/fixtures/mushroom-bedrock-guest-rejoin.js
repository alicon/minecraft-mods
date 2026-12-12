import { BlockVolume, system, world } from "@minecraft/server";

// Two independently connected clients on a disposable local server. Only setup uses fixture actions.
const OWNER = "PicklesBot";
const GUEST = "PoppyGuest";
const RECORD = "mushroom_qa:guest_visit";
const DOG = "mushroom_yorkie:mushroom_yorkie";

async function visit(player, previous) {
  // Initial spawn floats one block above the platform. Measure walking only after landing.
  for (let i = 0; i < 20 && !player.isOnGround; i++) await system.waitTicks(1);
  if (!player.isOnGround) throw new Error("Client did not land on the test platform");
  const start = player.location;
  const owner = player.name === OWNER;
  if (previous && previous[owner ? "owner" : "guest"] !== player.id) throw new Error("Player identity changed");
  let dog;
  if (owner && !previous) {
    dog = player.dimension.spawnEntity(DOG, { ...start, x: start.x + 2 });
    await system.waitTicks(4);
    if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Taming failed");
  }
  for (let i = 0; i < 100; i++) {
    await system.waitTicks(2);
    const pair = world.getAllPlayers();
    const host = pair.find(p => p.name === OWNER);
    const record = JSON.parse(world.getDynamicProperty(RECORD) ?? "{}");
    if (!host || (!owner && host.id === player.id)) throw new Error("Expected a distinct, connected owner");
    dog ??= record.dog && world.getEntity(record.dog);
    if (!dog?.isValid || player.location.z - start.z < 2) continue;
    const id = dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId;
    if (!id && owner && !previous) continue;
    const health = dog.getComponent("minecraft:health").currentValue;
    if (id !== host.id || health <= 0 || dog.getProperty("mushroom_yorkie:ordered_sit")
        || (previous && dog.id !== previous.dog)) throw new Error("Dog identity, follow order, health or owner changed");
    if (!owner && pair.length !== 2) throw new Error("The guest walked without the owner present");
    const result = { owner: host.id, guest: owner ? record.guest : player.id, dog: dog.id,
      health, start, end: player.location, players: pair.length, rejoined: Boolean(previous) };
    world.setDynamicProperty(RECORD, JSON.stringify(result));
    console.warn((owner ? "PAIR_OWNER " : "PAIR_GUEST ") + JSON.stringify(result));
    return;
  }
  throw new Error("Did not observe forward movement and the original Yorkie for " + player.name);
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 79, y: 100, z: 79 };
    await world.tickingAreaManager.createTickingArea("paired_walk", { dimension, from, to });
    const saved = world.getDynamicProperty(RECORD);
    if (!saved) {
      world.gameRules.doMobSpawning = false;
      world.gameRules.spawnRadius = 0;
      dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
      world.setDefaultSpawnLocation({ x: 64, y: 101, z: 61 });
    }
    world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
      if (!initialSpawn || ![OWNER, GUEST].includes(player.name)) return;
      system.run(() => visit(player, saved && JSON.parse(saved))
        .catch(error => console.warn("MUSHROOM_TEST_FAIL " + String(error))));
    });
    console.warn("PAIR_READY");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

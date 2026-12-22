import { BlockVolume, system, world } from "@minecraft/server";

const roles = { owner: "PoppyGuest", helper: "PicklesBot", bystander: "CloverVisitor" };
const starts = { owner: { x: 64.5, y: 101, z: 61.5 }, helper: { x: 64.5, y: 101, z: 57.5 },
  bystander: { x: 68.5, y: 101, z: 57.5 } };
const dogType = "mushroom_yorkie:mushroom_yorkie";
const readyMessage = "Mushroom QA teammate ready";

async function exercise(dimension) {
  const players = {};
  for (let i = 0; i < 300; i++) {
    const online = world.getAllPlayers();
    for (const [role, name] of Object.entries(roles)) players[role] = online.find(p => p.name === name);
    if (Object.values(players).every(Boolean)) break;
    await system.waitTicks(1);
  }
  if (!Object.values(players).every(Boolean)) throw new Error("Missing owner, helper or bystander");
  const identities = Object.fromEntries(Object.entries(players).map(([role, player]) => [role, player.id]));
  if (new Set(Object.values(identities)).size !== 3) throw new Error("Expected three distinct player identities");
  for (const [role, start] of Object.entries(starts)) players[role].teleport(start, { dimension });
  const dog = dimension.spawnEntity(dogType, { x: 62.5, y: 101, z: 61.5 });
  await system.waitTicks(4);
  if (!dog.getComponent("minecraft:tameable")?.tame(players.owner)) throw new Error("Taming failed");
  await system.waitTicks(10);

  const dogId = dog.id;
  const dogOwner = dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId;
  if (dogOwner !== identities.owner) throw new Error("The fixture did not retain the owner’s tame action");
  for (const player of Object.values(players)) player.onScreenDisplay.setActionBar(readyMessage);
  const samples = [];
  for (let tick = 0; tick <= 243; tick += 3) {
    if (!dog.isValid || dog.id !== dogId) throw new Error(`Original dog missing at tick ${tick}`);
    const health = dog.getComponent("minecraft:health").currentValue;
    if (!(health > 0)) throw new Error("Mushroom did not survive the exercise");
    const online = world.getAllPlayers();
    const points = Object.fromEntries(Object.entries(identities).map(([role, id]) => {
      const player = online.find(p => p.id === id);
      return [role, player?.location ?? null];
    }));
    // Bedrock may hide the tame-owner ID while that player is offline.
    const currentOwner = dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId ?? null;
    if ((points.owner || currentOwner) && currentOwner !== dogOwner) throw new Error(`Dog ownership changed at tick ${tick}`);
    if (!points.helper || !points.bystander) throw new Error("Helper or bystander disconnected early");
    samples.push({ tick, ...points, dog: dog.location, dogOwner: currentOwner, health });
    await system.waitTicks(3);
  }
  return { identities, dog: dogId, dogOwner, samples };
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 79, y: 100, z: 111 };
    await world.tickingAreaManager.createTickingArea("teammate_meadow", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.spawnRadius = 0;
    dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
    world.setDefaultSpawnLocation({ x: 64, y: 101, z: 61 });
    console.warn("TEAMMATE_READY");
    const receipt = await exercise(dimension);
    console.warn("TEAMMATE_VISIT " + JSON.stringify(receipt));
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

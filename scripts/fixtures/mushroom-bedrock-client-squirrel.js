import { BlockVolume, GameMode, system, world } from "@minecraft/server";

const KEY = "mushroom_squirrel_client:scene";
const SQUIRREL = "mushroom_yorkie:squirrel";
const POSE = "mushroom_yorkie:tree_pose";
const FLOOR = 220;

function report(player, marker, message, squirrel) {
  console.warn(marker + " " + JSON.stringify({ squirrel: squirrel.id, pose: squirrel.getProperty(POSE),
    position: squirrel.location, health: squirrel.getComponent("minecraft:health").currentValue }));
  player.onScreenDisplay.setActionBar(message);
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  console.warn("MUSHROOM_SQUIRREL_CLIENT_WORLD_READY");
});

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (!initialSpawn) return;
  system.run(() => {
    if (!player.isValid || world.getDynamicProperty(KEY)) return;
    const { dimension, location } = player;
    const x = Math.floor(location.x);
    const z = Math.floor(location.z);
    const at = (dx, y, dz) => ({ x: x + dx, y, z: z + dz });
    const fill = (from, to, type) => dimension.fillBlocks(new BlockVolume(from, to), type);
    fill(at(-9, FLOOR, -8), at(9, FLOOR, 8), "minecraft:grass_block");
    const edge = FLOOR + 1;
    for (const [from, to] of [[at(-9, edge, -8), at(9, edge, -8)], [at(-9, edge, 8), at(9, edge, 8)],
      [at(-9, edge, -8), at(-9, edge, 8)], [at(9, edge, -8), at(9, edge, 8)]]) {
      fill(from, to, "minecraft:oak_fence");
    }
    fill(at(0, FLOOR + 1, 2), at(0, FLOOR + 5, 2), "minecraft:oak_log");
    fill(at(0, FLOOR + 6, 1), at(2, FLOOR + 6, 3), "minecraft:oak_leaves");
    const spawn = at(-2.5, FLOOR + 1, -4.5);
    player.setGameMode(GameMode.Survival);
    player.teleport(spawn, { facingLocation: at(0.5, FLOOR + 3, 2.5) });
    player.setSpawnPoint({ ...spawn, dimension });
    const squirrel = dimension.spawnEntity(SQUIRREL, at(-3.5, FLOOR + 1, 2.5));
    squirrel.nameTag = "Acorn";
    world.setDynamicProperty(KEY, JSON.stringify({ squirrel: squirrel.id, last: "ground" }));
    report(player, "MUSHROOM_SQUIRREL_CLIENT_START", "Watch Acorn on the oak trunk.", squirrel);
  });
});

system.runInterval(() => {
  const [player] = world.getAllPlayers();
  const saved = world.getDynamicProperty(KEY);
  if (!player || typeof saved !== "string") return;
  const scene = JSON.parse(saved);
  const squirrel = world.getEntity(scene.squirrel);
  if (!squirrel?.isValid) return;
  const pose = squirrel.getProperty(POSE);
  if (pose === scene.last) return;
  if (pose === "climbing") report(player, "MUSHROOM_SQUIRREL_CLIENT_CLIMB", "Acorn is climbing.", squirrel);
  if (pose === "perched") report(player, "MUSHROOM_SQUIRREL_CLIENT_PERCH", "Acorn reached the crown.", squirrel);
  if (pose === "descending") report(player, "MUSHROOM_SQUIRREL_CLIENT_DESCEND", "Acorn is climbing down.", squirrel);
  if (pose === "ground" && scene.last === "descending") {
    if (!squirrel.isOnGround) return;
    report(player, "MUSHROOM_SQUIRREL_CLIENT_LANDED", "Acorn is back on the ground.", squirrel);
  }
  world.setDynamicProperty(KEY, JSON.stringify({ ...scene, last: pose }));
}, 2);

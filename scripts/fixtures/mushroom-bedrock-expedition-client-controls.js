import { BlockVolume, GameMode, PlayerPermissionLevel, system, world } from "@minecraft/server";
import { startSurvivalObserver } from "./survival-observer.js";

let staging = false;
let readyPair;

async function prepare(owner, guest) {
  const dimension = owner.dimension;
  const x = Math.floor(owner.location.x);
  const z = Math.floor(owner.location.z);
  const floor = 220;
  const from = { x: x - 9, y: floor, z: z - 6 };
  const to = { x: x + 13, y: floor + 3, z: z + 6 };
  world.gameRules.doMobSpawning = false;
  await world.tickingAreaManager.createTickingArea("qa_fleet_controls", { dimension, from, to });
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:air");
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: floor }), "minecraft:grass_block");

  for (const [player, offset] of [[owner, -3], [guest, 3]]) {
    const at = { x: x + offset + 0.5, y: floor + 1, z: z + 0.5 };
    player.teleport(at, { dimension, facingLocation: { ...at, x: at.x + 1 } });
  }
  readyPair = new Set([owner.id, guest.id]);
  const witness = "MUSHROOM_FLEET_CONTROLS_PAIR_READY " + JSON.stringify({ owner: owner.id, guest: guest.id });
  console.warn(witness);
  world.sendMessage(witness);
}

startSurvivalObserver({ when: players => players.length === 2 && players.every(player => readyPair?.has(player.id)) });

world.afterEvents.worldLoad.subscribe(() => {
  console.warn("MUSHROOM_FLEET_CONTROLS_WORLD_READY");
  const interval = system.runInterval(async () => {
    if (staging) return;
    const players = world.getAllPlayers();
    const owner = players.find(player => player.playerPermissionLevel !== PlayerPermissionLevel.Member);
    const guest = players.find(player => player.playerPermissionLevel === PlayerPermissionLevel.Member);
    if (players.length !== 2 || !owner || !guest || players.some(player => player.getGameMode() !== GameMode.Survival)
        || owner.dimension.id !== guest.dimension.id || owner.dimension.id !== "minecraft:overworld") return;
    staging = true;
    try {
      await prepare(owner, guest);
    } catch (error) {
      console.warn("MUSHROOM_FLEET_CONTROLS_SETUP_ERROR " + error);
    } finally {
      system.clearRun(interval);
    }
  }, 4);
});

import { BlockVolume, GameMode, ItemStack, PlayerPermissionLevel, system, world } from "@minecraft/server";
import { startSurvivalObserver } from "./survival-observer.js";

let staging = false;
let readyPair;

async function prepare(owner, guest, { shareDedicatedServer }) {
  const dimension = owner.dimension;
  const x = Math.floor(owner.location.x);
  const z = Math.floor(owner.location.z);
  const floor = 220;
  const from = { x: x - 9, y: floor, z: z - 6 };
  const to = { x: x + 13, y: floor + 3, z: z + (shareDedicatedServer ? 15 : 6) };
  world.gameRules.doMobSpawning = false;
  await world.tickingAreaManager.createTickingArea("qa_fleet_controls", { dimension, from, to });
  dimension.fillBlocks(new BlockVolume(from, to), "minecraft:air");
  dimension.fillBlocks(new BlockVolume(from, { ...to, y: floor }), "minecraft:grass_block");

  for (const [player, offset] of [[owner, -3], [guest, 3]]) {
    const at = { x: x + offset + 0.5, y: floor + 1, z: z + 0.5 };
    player.teleport(at, { dimension, facingLocation: { ...at, x: at.x + 1 } });
    if (shareDedicatedServer) {
      dimension.spawnItem(new ItemStack("minecraft:cooked_beef"), { ...at, x: at.x + 2 });
    }
  }
  if (shareDedicatedServer) {
    // An immobilized melee mob provides a genuine, visible threat across the deck.
    const husk = dimension.spawnEntity("minecraft:husk", { x: x + 3.5, y: floor + 1, z: z + 12.5 });
    husk.addEffect("slowness", 12_000, { amplifier: 255, showParticles: false });
  }
  readyPair = new Set([owner.id, guest.id]);
  const witness = "MUSHROOM_FLEET_CONTROLS_PAIR_READY " + JSON.stringify({ owner: owner.id, guest: guest.id });
  console.warn(witness);
  world.sendMessage(witness);
}

startSurvivalObserver({ when: players => players.length === 2 && players.every(player => readyPair?.has(player.id)) });

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.showCoordinates = true;
  console.warn("MUSHROOM_FLEET_CONTROLS_WORLD_READY");
  const interval = system.runInterval(async () => {
    if (staging) return;
    const players = world.getAllPlayers();
    if (players.length !== 2 || players.some(player => player.getGameMode() !== GameMode.Survival
        || player.dimension.id !== "minecraft:overworld")) return;
    const host = players.find(player => player.playerPermissionLevel !== PlayerPermissionLevel.Member);
    // An allow-listed dedicated server can host the same test with two ordinary members.
    const [owner, guest] = host ? [host, players.find(player => player.playerPermissionLevel === PlayerPermissionLevel.Member)]
      : players.sort((first, second) => first.name.localeCompare(second.name));
    if (!guest) return;
    staging = true;
    try {
      await prepare(owner, guest, { shareDedicatedServer: !host });
    } catch (error) {
      console.warn("MUSHROOM_FLEET_CONTROLS_SETUP_ERROR " + error);
    } finally {
      system.clearRun(interval);
    }
  }, 4);
});

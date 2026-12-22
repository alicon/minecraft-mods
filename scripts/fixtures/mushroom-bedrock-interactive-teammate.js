import { BlockVolume, system, world } from "@minecraft/server";
import { ownerName, proof } from "./teammate-profile.js";

const helperName = "PicklesBot";
const guestName = "CloverVisitor";
const ready = "Mushroom QA interactive teammate ready";
const starts = {
  owner: { x: 64.5, y: 101, z: 60.5 },
  helper: { x: 64.5, y: 101, z: 56.5 },
  guest: { x: 69.5, y: 101, z: 58.5 },
};

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 95, y: 100, z: 111 };
    await world.tickingAreaManager.createTickingArea("interactive_teammate", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.spawnRadius = 0;
    dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
    world.setDefaultSpawnLocation({ x: 64, y: 101, z: 60 });
    let dog;
    let ownerId;
    let ownerVisits = 0;
    let ownerReady = 0;
    const introduced = new Set();

    async function introduce(player) {
      const role = player.name === ownerName ? "owner" : player.name === helperName ? "helper" : "guest";
      if (!introduced.has(player.id) && (proof || role === "helper")) {
        introduced.add(player.id);
        player.teleport(starts[role], { dimension });
      }
      if (role === "owner") {
        ownerReady = 0;
        ownerVisits++;
        if (!dog) {
          ownerId = player.id;
          dog = dimension.spawnEntity("mushroom_yorkie:mushroom_yorkie", { x: 62.5, y: 101, z: 60.5 });
          await system.waitTicks(4);
          if (!dog.getComponent("minecraft:tameable")?.tame(player)) throw new Error("Taming failed");
        }
        await system.waitTicks(10);
        if (!player.isValid || !dog.isValid || player.id !== ownerId ||
            dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== ownerId) {
          throw new Error("The original living dog did not settle with the same owner");
        }
        ownerReady = system.currentTick;
      } else {
        await system.waitTicks(12);
      }
      player.onScreenDisplay.setActionBar(ready);
    }

    world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
      if (initialSpawn) system.run(() => introduce(player).catch(error => console.warn("MUSHROOM_TEST_FAIL " + String(error))));
    });
    if (proof) {
      system.runInterval(() => {
        const online = world.getAllPlayers();
        const owner = online.find(player => player.name === ownerName);
        const helper = online.find(player => player.name === helperName);
        const guest = online.find(player => player.name === guestName);
        if (!dog?.isValid || !ownerReady) return;
        console.warn("TEAM_SESSION_SAMPLE " + JSON.stringify({
          tick: system.currentTick, visit: ownerVisits, elapsed: system.currentTick - ownerReady,
          owner: owner?.location ?? null, helper: helper?.location ?? null, guest: guest?.location ?? null,
          ownerId: owner?.id ?? null, helperId: helper?.id ?? null, guestId: guest?.id ?? null,
          dog: dog.id, dogOwner: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId ?? null,
          dogHealth: dog.getComponent("minecraft:health").currentValue,
        }));
      }, 3);
    }
    console.warn("TEAM_SESSION_SETUP");
  } catch (error) {
    console.warn("MUSHROOM_TEST_FAIL " + String(error));
  }
});

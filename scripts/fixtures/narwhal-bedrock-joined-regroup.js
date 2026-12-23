import { BlockVolume, GameMode, ItemStack, system, world } from "@minecraft/server";
import { crafting } from "./regroup-profile.js";

const charm = "narwhal_together:regroup_charm";
const ingredients = ["minecraft:paper", "minecraft:copper_ingot"];
const table = { x: 55, y: 101, z: 58 };
const hostName = "NarwhalHost";
const guestName = "NarwhalGuest";
const starts = {
  [hostName]: { x: 70.5, y: 101, z: 60.5 },
  [guestName]: { x: 55.5, y: 101, z: 60.5 },
};

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function snapshot(player) {
  const slots = player.getComponent("minecraft:inventory").container;
  const amounts = { [charm]: 0, [ingredients[0]]: 0, [ingredients[1]]: 0 };
  for (let slot = 0; slot < slots.size; slot++) {
    const item = slots.getItem(slot);
    if (item && Object.hasOwn(amounts, item.typeId)) amounts[item.typeId] += item.amount;
  }
  return {
    name: player.name, id: player.id, position: player.location, dimension: player.dimension.id,
    survival: player.getGameMode() === GameMode.Survival,
    charms: amounts[charm], paper: amounts[ingredients[0]], copper: amounts[ingredients[1]],
  };
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 48, y: 100, z: 48 };
    const to = { x: 79, y: 100, z: 79 };
    await world.tickingAreaManager.createTickingArea("joined_regroup", { dimension, from, to });
    world.gameRules.doMobSpawning = false;
    world.gameRules.spawnRadius = 0;
    dimension.fillBlocks(new BlockVolume(from, to), "minecraft:stone");
    world.setDefaultSpawnLocation({ x: 64, y: 101, z: 60 });

    const joined = new Map();
    let before;
    let beforeCraft;
    let finished = false;
    world.afterEvents.playerSpawn.subscribe(async ({ player, initialSpawn }) => {
      if (!initialSpawn || !Object.hasOwn(starts, player.name)) return;
      try {
        await system.waitTicks(6);
        if (!player.isValid) return;
        const saved = player.getDynamicProperty("narwhal_qa_joined") === true;
        const entry = snapshot(player);
        if (!saved) {
          player.setDynamicProperty("narwhal_qa_joined", true);
          if (!crafting && player.name === guestName) {
            // Represent adult preparation in the disposable starting inventory.
            player.getComponent("minecraft:inventory").container.setItem(0, new ItemStack(charm));
          }
        }
        const prepared = snapshot(player);
        const expectedCharms = player.name === guestName && (!crafting || saved) ? 1 : 0;
        if (prepared.charms !== expectedCharms || prepared.paper || prepared.copper) {
          throw new Error("Unexpected inventory on join " + JSON.stringify({ saved, entry, prepared }));
        }
        player.teleport(starts[player.name], { dimension });
        if (crafting && !saved && player.name === guestName) {
          // Furnish ingredients in the world. The guest picks them up normally.
          for (const ingredient of ingredients) dimension.spawnItem(new ItemStack(ingredient), starts[guestName]);
        }
        joined.set(player.name, { player, saved, entry, readyAt: system.currentTick + 12 });
        console.warn("NARWHAL_JOINED_PLAYER " + player.name);
      } catch (error) {
        console.warn("NARWHAL_TEST_FAIL " + error);
      }
    });

    // Sample the server independently of packet and action-bar observations on each client.
    system.runInterval(() => {
      const host = joined.get(hostName);
      const guest = joined.get(guestName);
      if (finished || !host?.player.isValid || !guest?.player.isValid || system.currentTick < guest.readyAt) return;
      const now = { host: snapshot(host.player), guest: snapshot(guest.player) };
      const separation = distance(now.host.position, now.guest.position);
      if (crafting && !guest.saved && !beforeCraft) {
        if (now.guest.charms || now.guest.paper !== 1 || now.guest.copper !== 1) return;
        beforeCraft = now.guest;
        dimension.getBlock(table).setType("minecraft:crafting_table");
        console.warn("NARWHAL_CRAFT_INGREDIENTS " + JSON.stringify(beforeCraft));
        guest.player.onScreenDisplay.setActionBar("NARwhal QA ready");
        return;
      }
      if (crafting && !guest.saved && (now.guest.charms !== 1 || now.guest.paper || now.guest.copper)) return;
      if (!before) {
        if (separation <= 10 || now.guest.charms !== 1) {
          finished = true;
          console.warn("NARWHAL_TEST_FAIL Invalid pre-Use positions or inventory " + JSON.stringify(now));
          return;
        }
        before = now;
        if (!beforeCraft) guest.player.onScreenDisplay.setActionBar("NARwhal QA ready");
        return;
      }
      if (separation <= 5) {
        finished = true;
        console.warn("NARWHAL_JOINED_REGROUP " + JSON.stringify({
          before, after: now, beforeDistance: distance(before.host.position, before.guest.position),
          afterDistance: separation,
          saved: { host: host.saved, guest: guest.saved },
          entry: { host: host.entry, guest: guest.entry },
          online: world.getAllPlayers().map(player => player.name).sort(),
          ...(beforeCraft ? { beforeCraft } : {}),
        }));
      }
    }, 5);
    console.warn("NARWHAL_JOINED_READY");
  } catch (error) {
    console.warn("NARWHAL_TEST_FAIL " + error);
  }
});

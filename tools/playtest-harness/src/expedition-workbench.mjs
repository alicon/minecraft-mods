import { setTimeout } from 'node:timers/promises';
import { openWorkbench } from './expedition-crafting.mjs';
import {
  breakVisible, clearPickupLeaves, FIELD_CAMP_WORK_END, packQuarryCraftingKit, placeBeside,
  quarryCraftingSupplies, safeToLightShelter, WOOD_LOGS,
} from './expedition-home.mjs';
import { withControllerWheel } from './expedition-wheel.mjs';

const TABLE = 'minecraft:crafting_table';
const hasTable = stock => stock.slots.some(stack => stack.id === TABLE);
const interrupted = result => result?.reason?.startsWith('interrupted:');
const safeToPack = player => player?.inWorld && player.onGround && !player.dead && !player.inWater
  && !player.onFire && player.health >= 14 && !player.threats?.some(threat => threat.distance <= 8);

// jcV6UD: use the first cobblestone from the climb before the wooden pick wears out.
export async function upgradeScoutingPickaxe(action, craft, player, inventory) {
  if (!(player.timeOfDay < FIELD_CAMP_WORK_END) || !safeToLightShelter(player)
      || !inventory.slots.some(stack => stack.id === 'minecraft:cobblestone' && stack.count >= 3)
      || inventory.slots.some(stack => stack.id.endsWith('_pickaxe') && stack.id !== 'minecraft:wooden_pickaxe')) return false;
  const { needsTable, wood, planksNeeded } = quarryCraftingSupplies(inventory);
  // Keep the planks for the bed, even if we need to make sticks first.
  if (needsTable || wood < planksNeeded + 3) return false;
  if (!await packQuarryCraftingKit(action, craft, { carriedOnly: true })) return false;
  return craftScoutingTool(action, craft, 'minecraft:stone_pickaxe');
}

export async function craftScoutingTool(action, craft, item) {
  const table = await placeBeside(action, TABLE, { required: false });
  if (!table) return false;
  try {
    if (!safeToPack(await action('observe')) || !await openWorkbench(action, table)) return false;
    await craft(item, 1);
    return true;
  } finally {
    await action('stop', { closeScreen: true });
    await recoverWorkbench(action, table);
  }
}

// P4crJa: a food search can take us well beyond camp before the first quarry.
export async function packCampTableForForage(action, camp) {
  if (!camp.table) return false;
  const inventory = await action('get_inventory');
  const has = id => inventory.slots.some(stack => stack.id === id);
  if (has('minecraft:stone_pickaxe') && has('minecraft:furnace')) return false;
  const { needsTable, planksNeeded, wood } = quarryCraftingSupplies(inventory);
  if (!needsTable || wood >= planksNeeded) return false;
  const player = await action('observe');
  if (!safeToPack(player)) return false;
  const { x, y, z } = player.position;
  const [tx, ty, tz] = camp.table;
  if (Math.hypot(x - tx - 0.5, y - ty, z - tz - 0.5) > 3.5) return false;
  const view = await action('get_blocks', { center: camp.table, size: [1, 1, 1], format: 'json' });
  if (!view?.cells?.some(cell => cell.b === TABLE) || !await recoverWorkbench(action, camp.table)) return false;
  delete camp.table;
  return true;
}

export async function recoverOrReplaceWorkbench(action, pos, replace) {
  if (await recoverWorkbench(action, pos)) return true;
  // Replacing the table can take a timber trip. Wait for safe footing before starting it.
  if (!replace || !safeToPack(await action('observe'))) return false;
  await replace();
  return true;
}

export async function recoverWorkbench(action, pos) {
  if (hasTable(await action('get_inventory'))) return true;
  if (!safeToPack(await action('observe'))) return false;
  // dmqXUa: finish breaking and collecting the workbench before switching tasks.
  return withControllerWheel('packing the workbench', () => breakAndCollectWorkbench(action, pos));
}

async function breakAndCollectWorkbench(action, pos) {
  let removed = await breakVisible(action, pos);
  if (interrupted(removed)) return false;
  if (!removed?.broken) {
    const player = await action('observe');
    if (!safeToPack(player)) return false;
    const { position } = player;
    const [x, y, z] = pos;
    // An uphill corner can hide the center while the top is visible. A
    // hanging log can hide the top while leaving the near face reachable.
    const near = (player, block) => Math.max(block + 0.02, Math.min(player, block + 0.98));
    const visibleFaces = [[x + 0.5, y + 0.98, z + 0.5],
      [near(position.x, x), y + 0.55, near(position.z, z)]];
    for (const [tx, ty, tz] of visibleFaces) {
      const dx = tx - position.x;
      const dy = ty - position.y - 1.62;
      const dz = tz - position.z;
      removed = await breakVisible(action, pos, {
        yaw: Math.atan2(-dx, dz) * 180 / Math.PI,
        pitch: -Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI,
      });
      if (interrupted(removed) || !safeToPack(await action('observe'))) return false;
      if (removed?.broken) break;
    }
  }
  if (!removed?.broken) removed = await breakVisible(action, pos, undefined, { clearNearbyLeaves: true });
  if (!removed?.broken) {
    // Mining can finish after the bridge's response deadline. Check the block before abandoning pickup.
    const view = await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' });
    if (interrupted(removed) || view?.stats?.unloadedChunks !== 0 || !view.cells
        || view.cells.some(cell => cell.b === TABLE)) return false;
  }
  await setTimeout(400);
  if (hasTable(await action('get_inventory'))) return true;
  if (!safeToPack(await action('observe'))) return false;
  const approach = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 55 });
  const overhead = [pos[0], pos[1] + 1, pos[2]];
  if (approach?.reason?.includes(`at ${overhead.join(',')} (head)`)) {
    const view = await action('get_blocks', { center: overhead, size: [1, 1, 1], format: 'json' });
    if (WOOD_LOGS.includes(view?.cells[0]?.b.replace(/^minecraft:/, ''))
        && (await breakVisible(action, overhead))?.broken) {
      await action('go_to', { pos, stopDistance: 0.3, maxTicks: 55 });
    }
  }
  await setTimeout(400);
  if (hasTable(await action('get_inventory'))) return true;

  // The dropped table can roll off the tile where it was placed.
  const triedLeaves = new Set();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!safeToPack(await action('observe'))) return false;
    const drops = await action('get_entities', { type: 'item', radius: 8 });
    const table = drops?.entities.find(entity => entity.item?.id === TABLE);
    if (!table) break;
    const pickup = { entityId: table.id, stopDistance: 0.3, maxTicks: 55 };
    const approach = await action('go_to', pickup);
    // saDGmp: clear the leaf blocking a nearby drop before retrying the pickup.
    if (await clearPickupLeaves(action, approach, triedLeaves, table) && !hasTable(await action('get_inventory'))
        && safeToPack(await action('observe'))) {
      await action('go_to', pickup);
    }
    await setTimeout(400);
    if (hasTable(await action('get_inventory'))) return true;
  }
  return false;
}

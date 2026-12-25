import { setTimeout } from 'node:timers/promises';
import { withControllerWheel } from './expedition-wheel.mjs';

const PLAYER_STORAGE_START = new Map([
  ['inventory', 9],
  ['minecraft:crafting', 10],
]);
const PLAYER_STORAGE_SLOTS = 36;

// 2gHMao: stripping the bark changes the ingredient, not the plank recipe's output.
export function planksFromWood(id) {
  const species = /^minecraft:(?:stripped_)?([a-z_]+)_(?:log|wood)$/.exec(id)?.[1];
  return species && `minecraft:${species}_planks`;
}

export async function openWorkbench(action, pos) {
  return withControllerWheel('opening the crafting table', async () => {
    let clicked = await action('interact_block', { pos });
    // ARrAVr: the aim can time out while the view is still turning (a zombie was nearby).
    // A player just looks at the table again, so retry the click once.
    if (clicked?.error === 'target moved before the view settled') clicked = await action('interact_block', { pos });
    if (clicked?.screenOpened) return clicked.screenOpened === 'CraftingScreen';
    if (!clicked?.success || clicked.blockAtPos !== 'minecraft:crafting_table') return false;

    // A slow server can acknowledge the click before the crafting menu reaches the client.
    for (let attempt = 0; attempt < 8; attempt++) {
      await setTimeout(250);
      const menu = await action('get_container');
      if (menu?.open && menu.type !== 'inventory') return menu.type === 'minecraft:crafting';
    }
    return false;
  });
}

export async function recoverBlockedCraft(action, args, failure) {
  if (failure?.reason === 'crafting menu was closed') {
    return resumeInterruptedCraft(action, args, failure);
  }
  // lobirZ: put the held stack back into inventory when it blocks crafting, then retry the recipe once.
  if (failure?.error !== 'an item is on the cursor; put it down with click_slot first') return null;
  const menu = await action('get_container');
  const first = PLAYER_STORAGE_START.get(menu?.type);
  if (!menu?.carried || !menu.slots || first === undefined) return null;

  const occupied = new Set(menu.slots.map(({ slot }) => slot));
  for (let slot = first + PLAYER_STORAGE_SLOTS - 1; slot >= first; slot--) {
    if (occupied.has(slot)) continue;
    const placed = await action('click_slot', { slot, action: 'left' });
    if (!placed || placed.carried || placed.slot?.id !== menu.carried.id || placed.slot.count !== menu.carried.count) {
      return null;
    }
    return action('craft', args);
  }
  return null;
}

async function resumeInterruptedCraft(action, args, failure) {
  const remaining = args.count - failure.crafted;
  if (!Number.isInteger(failure.crafted) || failure.crafted < 0 || !(remaining > 0)) return null;

  // fOjE0w: release the held Use before continuing the recipe in a confirmed workbench menu.
  if (!await action('stop', { closeScreen: false })) return null;
  const menu = await action('get_container');
  if (menu?.type !== 'minecraft:crafting' || !menu.open || menu.carried) return null;

  const retry = await action('craft', { ...args, count: remaining });
  if (!retry) return null;
  return { ...retry, crafted: failure.crafted + retry.crafted, requested: args.count };
}

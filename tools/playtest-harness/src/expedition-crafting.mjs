const PLAYER_STORAGE_START = new Map([
  ['inventory', 9],
  ['minecraft:crafting', 10],
]);
const PLAYER_STORAGE_SLOTS = 36;

export async function recoverBlockedCraft(action, args, failure) {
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

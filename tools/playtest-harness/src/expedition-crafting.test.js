const assert = require('node:assert/strict');
const test = require('node:test');

const blocked = { error: 'an item is on the cursor; put it down with click_slot first' };

test('lobirZ puts the table back before making four spruce planks', async () => {
  const { recoverBlockedCraft } = await import('./expedition-crafting.mjs');
  const table = { id: 'minecraft:crafting_table', count: 1 };
  const recipe = { item: 'minecraft:spruce_planks', count: 4 };
  const slots = [
    { slot: 36, section: 'player', invSlot: 0, id: 'minecraft:spruce_log', count: 6 },
    { slot: 37, section: 'player', invSlot: 1, id: 'minecraft:spruce_sapling', count: 1 },
  ];
  let carried = table;
  const crafted = { item: recipe.item, crafted: 4, requested: 4, success: true };
  const action = async (name, args) => {
    switch (name) {
      case 'get_container':
        return { containerId: 0, type: 'inventory', open: false, slots, carried, emptyContainerSlots: [0, 1, 2, 3, 4] };
      case 'click_slot':
        assert.deepEqual(args, { slot: 44, action: 'left' });
        slots.push({ slot: 44, section: 'player', invSlot: 8, ...carried });
        carried = null;
        return { slot: table, carried };
      case 'craft':
        assert.deepEqual(args, recipe);
        return carried ? null : crafted;
      default:
        assert.fail(`Unexpected action ${name}`);
    }
  };
  assert.deepEqual(await recoverBlockedCraft(action, recipe, blocked), crafted);
  assert.deepEqual(slots.at(-1), { slot: 44, section: 'player', invSlot: 8, ...table });
});

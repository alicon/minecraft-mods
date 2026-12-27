const assert = require('node:assert/strict');
const test = require('node:test');

const blocked = { error: 'an item is on the cursor; put it down with click_slot first' };

test('d0QAE8 waits for the workbench menu after the block click succeeds', async () => {
  const { openNearbyExpeditionTable } = await import('./expedition-home.mjs');
  const pos = [66, 65, 128];
  const block = 'minecraft:crafting_table';
  const actions = [];
  const menus = [{ type: 'inventory', open: false }, { type: 'minecraft:crafting', open: true }];
  const action = async (name, args) => {
    actions.push(name);
    switch (name) {
      case 'observe': return { position: { x: 67, y: 66, z: 129 }, crosshair: { pos, block } };
      case 'get_blocks': return { cells: [{ x: 66, y: 65, z: 128, b: block }] };
      case 'look': return { success: true };
      case 'interact_block':
        assert.deepEqual(args, { pos });
        return { success: true, result: 'Success', clicked: pos, face: 'up', blockAtPos: block };
      case 'get_container': return menus.shift();
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  assert.deepEqual(await openNearbyExpeditionTable(action), pos);
  assert.deepEqual(actions.slice(-3), ['interact_block', 'get_container', 'get_container']);
});

test('a different open menu cannot confirm the crafting table', async () => {
  const { openWorkbench } = await import('./expedition-crafting.mjs');
  const action = async name => name === 'interact_block'
    ? { success: true, blockAtPos: 'minecraft:crafting_table' }
    : { type: 'minecraft:generic_9x3', open: true };
  assert.equal(await openWorkbench(action, [66, 65, 128]), false);
});

test('ARrAVr looks at the crafting table again when the first aim times out', async () => {
  const { openWorkbench } = await import('./expedition-crafting.mjs');
  let clicks = 0;
  const action = async name => {
    if (name === 'interact_block') {
      return ++clicks === 1
        ? { error: 'target moved before the view settled' }
        : { success: true, screenOpened: 'CraftingScreen', blockAtPos: 'minecraft:crafting_table' };
    }
    assert.fail(`Unexpected action ${name}`);
  };
  assert.equal(await openWorkbench(action, [3, 69, -11]), true);
  assert.equal(clicks, 2);
});

test('fOjE0w completes the bed after the workbench menu changes', async () => {
  const { recoverBlockedCraft } = await import('./expedition-crafting.mjs');
  const recipe = { item: 'minecraft:white_bed', count: 1 };
  const interrupted = { item: recipe.item, crafted: 0, requested: 1, success: false, reason: 'crafting menu was closed' };
  const slots = [
    { id: 'minecraft:white_wool', count: 3, slot: 37 },
    { id: 'minecraft:oak_planks', count: 6, slot: 44 },
  ];
  const crafted = { item: recipe.item, crafted: 1, requested: 1, success: true };
  let useTicksLeft = 11;
  const action = async (name, args) => {
    switch (name) {
      case 'stop':
        assert.deepEqual(args, { closeScreen: false });
        useTicksLeft = 0;
        return { use: true };
      case 'get_container':
        return { type: 'minecraft:crafting', open: true, carried: null, slots };
      case 'craft':
        assert.deepEqual(args, recipe);
        assert.equal(useTicksLeft, 0);
        assert.equal(slots[0].count, 3);
        assert.equal(slots[1].count, 6);
        return crafted;
      default:
        assert.fail(`Unexpected action ${name}`);
    }
  };
  assert.deepEqual(await recoverBlockedCraft(action, recipe, interrupted), crafted);
});

test('an interrupted batch retries only the uncrafted items in an open workbench', async () => {
  const { recoverBlockedCraft } = await import('./expedition-crafting.mjs');
  const recipe = { item: 'minecraft:white_bed', count: 2 };
  const interrupted = { item: recipe.item, crafted: 1, requested: 2, success: false, reason: 'crafting menu was closed' };
  let menu = { type: 'inventory', open: false };
  const action = async (name, args) => {
    if (name === 'stop') return { use: false };
    if (name === 'get_container') return menu;
    assert.equal(name, 'craft');
    assert.equal(menu.open, true);
    assert.deepEqual(args, { ...recipe, count: 1 });
    return { item: recipe.item, crafted: 1, requested: 1, success: true };
  };
  assert.equal(await recoverBlockedCraft(action, recipe, interrupted), null);
  menu = { type: 'minecraft:crafting', open: true, carried: null };
  assert.deepEqual(await recoverBlockedCraft(action, recipe, interrupted), {
    item: recipe.item, crafted: 2, requested: 2, success: true,
  });
});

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

test('prXiyA: use an exposed workbench face when the bed hides the center', async () => {
  const { openNearbyExpeditionTable } = await import('./expedition-home.mjs');
  const pos = [89, 83, 109];
  for (const ok of [true, false]) {
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return { position: { x: 86.5, y: 82, z: 110.526 },
          crosshair: { pos: [88, 83, 110], block: 'minecraft:white_bed' } };
        case 'get_blocks': return { cells: [{ x: 89, y: 83, z: 109, b: 'minecraft:crafting_table' }] };
        case 'look': return { success: true };
        case 'can_reach':
          assert.deepEqual(args, { pos, operation: 'block' });
          return { ok };
        case 'interact_block':
          assert.ok(ok);
          assert.deepEqual(args.pos, pos);
          return { screenOpened: 'CraftingScreen' };
        default: assert.fail(`Unexpected action ${name}`);
      }
    };
    assert.deepEqual(await openNearbyExpeditionTable(action), ok ? pos : undefined);
  }
});

test('aafRM8: find the reachable table four blocks across the camp bed', async () => {
  const { openNearbyExpeditionTable } = await import('./expedition-home.mjs');
  const pos = [116, 70, -68];
  const table = { x: 116, y: 70, z: -68, b: 'minecraft:crafting_table' };
  const action = async (name, args) => {
    switch (name) {
      case 'observe': return { position: { x: 116.411, y: 69, z: -63.402 }, crosshair: { pos } };
      case 'get_blocks': {
        const inside = pos.every((v, i) => Math.abs(v - args.center[i]) <= Math.floor(args.size[i] / 2));
        return { cells: inside ? [table] : [] };
      }
      case 'look': return { success: true };
      case 'interact_block':
        assert.deepEqual(args.pos, pos);
        return { screenOpened: 'CraftingScreen' };
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  assert.deepEqual(await openNearbyExpeditionTable(action), pos);
});

test('2gHMao: three oak planks plus stripped oak logs can supply the starter table', async () => {
  const { ensurePlanks } = await import('./expedition-home.mjs');
  const slots = [{ id: 'minecraft:oak_planks', count: 3 }, { id: 'minecraft:stripped_oak_log', count: 3 }];
  const action = async name => {
    assert.equal(name, 'get_inventory');
    return { slots };
  };
  const craft = async (item, count) => {
    assert.equal(item, 'minecraft:oak_planks');
    assert.equal(count, 4);
    slots[1].count--;
    slots[0].count += count;
  };
  assert.ok(await ensurePlanks(action, craft, 4));
  assert.equal(slots[1].count, 2);
});

test('4q9rhO one carried stick plus one plank cannot craft sticks; the recipe needs two planks', async () => {
  const { stickRecipe, quarryCraftingSupplies } = await import('./expedition-home.mjs');
  // Real inventory at the failure: 1 stick, 1 oak plank, 1 oak log.
  const stock = { slots: [{ id: 'minecraft:stick', count: 1 }, { id: 'minecraft:oak_planks', count: 1 }, { id: 'minecraft:oak_log', count: 1 }] };
  assert.deepEqual(stickRecipe(), { planks: 2, yields: 4 });
  assert.equal(quarryCraftingSupplies(stock, true).planksNeeded, 2);
});

test('DTyOmK: trees remembered 60 blocks off still draw the bot back when no log is in view', async () => {
  const { rememberedTimber } = await import('./expedition-home.mjs');
  const site = [190, 78, 110];
  assert.deepEqual(rememberedTimber(site, { x: 218.5, y: 88, z: 68.5 }), site);
  assert.equal(rememberedTimber(site, { x: 600, y: 88, z: 68.5 }), undefined);
});

test('w5CAsQ: a grove 196 blocks behind the wool chase is still remembered', async () => {
  const { rememberedTimber } = await import('./expedition-home.mjs');
  const site = [-230, 72, -284];
  assert.deepEqual(rememberedTimber(site, { x: -42.4, y: 64, z: -222.5 }), site);
});

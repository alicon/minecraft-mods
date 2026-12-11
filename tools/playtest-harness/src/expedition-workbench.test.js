const assert = require('node:assert/strict');
const test = require('node:test');

test('packing a workbench stops when a zombie interrupts the first break', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-169, 69, 302];
  const tasks = [];
  const action = async name => {
    if (name === 'observe') return {
      inWorld: true, health: 15, onGround: true, position: { x: -166.98, y: 69, z: 303.19 },
      crosshair: { pos, block: 'minecraft:crafting_table' }, threats: [],
    };
    if (name === 'get_inventory') return { slots: [] };
    tasks.push(name);
    if (name === 'break_block') return { broken: false, reason: 'interrupted: defending against minecraft:zombie' };
    if (name === 'get_blocks') return { stats: { unloadedChunks: 0 }, cells: [{ b: 'minecraft:crafting_table' }] };
    return {};
  };
  assert.equal(await recoverWorkbench(action, pos), false);
  assert.deepEqual(tasks, ['look', 'break_block']);
});

test('a table hidden below the current ledge can remain in place', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [-30, 75, -17];
  const action = async name => {
    if (name === 'observe') return {
      inWorld: true, health: 20, onGround: true, position: { x: -27.8, y: 76, z: -17.5 },
      crosshair: { pos: [-29, 75, -18], block: 'minecraft:dirt' }, threats: [],
    };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'get_blocks') return { stats: { unloadedChunks: 0 }, cells: [{ b: 'minecraft:crafting_table' }] };
    assert.equal(name, 'look');
    return {};
  };
  assert.equal(await recoverWorkbench(action, pos), false);
});

test('recover a dropped workbench behind the leaves that block its pickup', async () => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const pos = [36, 70, -28];
  const leaves = [36, 71, -28];
  const table = { id: 863, pos: [37.41, 70, -28.17], distance: 1.87,
    item: { id: 'minecraft:crafting_table', count: 1 } };
  const broken = [];
  let pickedUp = false;
  const action = async (name, args) => {
    switch (name) {
      case 'observe':
        return { inWorld: true, health: 20, onGround: true, position: { x: 35.7, y: 70, z: -27.42 },
          crosshair: { pos, block: table.item.id }, threats: [] };
      case 'get_inventory': return { slots: pickedUp ? [table.item] : [] };
      case 'get_blocks': return { cells: [{ x: 36, y: 71, z: -28, b: 'minecraft:spruce_leaves' }] };
      case 'get_entities': return { entities: [table] };
      case 'look': return {};
      case 'break_block':
        broken.push(args.pos);
        return { broken: true };
      case 'go_to':
        if (args.entityId === table.id && broken.length === 2) {
          pickedUp = true;
          return { arrived: true, position: table.pos };
        }
        return { arrived: false, position: [35.7, 70, args.entityId ? -27.72 : -27.42],
          reason: 'blocked by minecraft:spruce_leaves at 36,71,-28 (head); break it or go around' };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverWorkbench(action, pos), true);
  assert.deepEqual(broken, [pos, leaves]);
});

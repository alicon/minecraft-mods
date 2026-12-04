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

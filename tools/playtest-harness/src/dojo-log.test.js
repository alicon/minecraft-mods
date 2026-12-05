const assert = require('node:assert/strict');
const { test } = require('node:test');
const log = import('./dojo-log.mjs');

test('direct log approach stops near the log without cutting it', async () => {
  const { LOG_DEFAULTS, reachLog } = await log;
  const calls = [];
  const action = async (name, args) => { calls.push([name, args]); };
  const arena = { start: [0, 60, 0], target: [7, 60, 0], variant: 'leaves' };
  await reachLog(action, arena, { position: { x: 0.5, y: 60, z: 0.5 } }, LOG_DEFAULTS, {});
  assert.deepEqual(calls, [['go_to', { pos: arena.target, maxTicks: 28, stopDistance: 1.6 }]]);
});

test('dig approach clears leaves in the direction of the log and preserves other blocks', async () => {
  const { LOG_DEFAULTS, reachLog } = await log;
  const broken = [];
  const action = async (name, args) => {
    if (name === 'observe') return { position: { x: 4.5, y: 60, z: 0.5 } };
    if (name === 'get_blocks') return { cells: [
      { x: 5, y: 60, z: 0, b: 'minecraft:oak_leaves' },
      { x: 5, y: 61, z: 0, b: 'minecraft:oak_log' },
    ] };
    if (name === 'break_block') broken.push(args.pos);
  };
  const arena = { start: [0, 60, 0], target: [7, 60, 0], variant: 'leaves' };
  await reachLog(action, arena, {}, { ...LOG_DEFAULTS, logRoute: 'dig' }, {});
  assert.deepEqual(broken, [[5, 60, 0]]);
});

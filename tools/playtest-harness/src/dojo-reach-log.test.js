const assert = require('node:assert/strict');
const { test } = require('node:test');
const log = import('./dojo-reach-log.mjs');

test('direct log approach stops near the log without cutting it', async () => {
  const { REACH_LOG_DEFAULTS, reachLog } = await log;
  const calls = [];
  const action = async (name, args) => { calls.push([name, args]); };
  const arena = { start: [0, 60, 0], target: [7, 60, 0], variant: 'leaves' };
  await reachLog(action, arena, { position: { x: 0.5, y: 60, z: 0.5 } },
    { ...REACH_LOG_DEFAULTS, logRoute: 'direct', approachTicks: 28 }, {});
  assert.deepEqual(calls, [['go_to', { pos: arena.target, maxTicks: 28, stopDistance: 1.6 }]]);
});

test('dig approach clears leaves in the direction of the log and preserves other blocks', async () => {
  const { REACH_LOG_DEFAULTS, reachLog } = await log;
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
  await reachLog(action, arena, {}, { ...REACH_LOG_DEFAULTS, logRoute: 'dig' }, {});
  assert.deepEqual(broken, [[5, 60, 0]]);
});

test('the default control clears a reported leaf with the production approach and retries', async () => {
  const { REACH_LOG_DEFAULTS, reachLog } = await log;
  const arena = { start: [0, 60, 0], target: [7, 60, 0], variant: 'leaves' };
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'break_block') return { broken: true };
    return calls.length === 1 ? { reason: 'blocked by minecraft:oak_leaves at 5,61,0 (head)' }
      : { arrived: true };
  };
  await reachLog(action, arena, {}, REACH_LOG_DEFAULTS, {});
  const motion = { pos: arena.target, maxTicks: 65, stopDistance: 2.1 };
  assert.deepEqual(calls, [['go_to', motion], ['break_block', { pos: [5, 61, 0], maxTicks: 30 }], ['go_to', motion]]);
});

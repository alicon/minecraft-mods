import assert from 'node:assert/strict';
import test from 'node:test';
import { clearSoftWalkObstruction } from './soft-walk-recovery.mjs';

const player = {
  inWorld: true, onGround: true, health: 20, position: { x: 0.5, y: 64, z: 0.5 },
};
const state = {
  cells: [
    { x: 1, y: 63, z: 0, b: 'minecraft:dirt' },
    { x: 1, y: 64, z: 0, b: 'minecraft:oak_leaves' },
    { x: 1, y: 65, z: 0, b: 'minecraft:oak_leaves' },
  ],
};
const args = { pos: [4, 64, 0], maxTicks: 28, stopDistance: 1.6 };
const blockage = { arrived: false, reason: 'blocked by minecraft:oak_leaves at 1,64,0 (feet)' };

function bridgeFor(area, actor = player) {
  const calls = [];
  async function action(name, args) {
    calls.push([name, args]);
    if (name === 'observe') return actor;
    if (name === 'get_blocks') return area;
    if (name === 'break_block') return { broken: true };
    if (name === 'go_to') return { arrived: true };
    throw new Error(name);
  }
  return { calls, action };
}

test('a confirmed leaf obstruction clears both body-height blocks before retrying the original walk', async () => {
  const { calls, action } = bridgeFor(state);
  assert.deepEqual(await clearSoftWalkObstruction(action, args, blockage), { arrived: true });
  assert.deepEqual(calls.filter(([name]) => ['break_block', 'go_to'].includes(name)), [
    ['break_block', { pos: [1, 64, 0], maxTicks: 14 }],
    ['break_block', { pos: [1, 65, 0], maxTicks: 14 }],
    ['go_to', args],
  ]);
});

test('ordinary arrivals and unknown blocks skip recovery, and unsafe footing stays intact', async () => {
  const unsafe = { cells: state.cells.map(cell => cell.y === 63 ? { ...cell, b: 'minecraft:lava' } : cell) };
  const threatened = { ...player, threats: [{ distance: 4 }] };
  for (const [result, area, actor] of [
    [{ arrived: true }, state, player],
    [{ arrived: false, reason: 'blocked by minecraft:oak_log at 1,64,0 (feet)' }, state, player],
    [blockage, unsafe, player],
    [blockage, state, threatened],
  ]) {
    const { calls, action } = bridgeFor(area, actor);
    assert.equal(await clearSoftWalkObstruction(action, args, result), result);
    assert.ok(calls.every(([name]) => ['observe', 'get_blocks'].includes(name)));
  }
});

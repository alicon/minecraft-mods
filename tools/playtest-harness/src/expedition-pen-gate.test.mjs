import test from 'node:test';
import assert from 'node:assert/strict';
import { nearestFenceGate, openFenceGate } from './expedition-shelter.mjs';

// fJxMAW: pen at x 63-71, z 23-30 with its gate at 68,79,23; player paced inside at 64,79,27.
const cells = [
  { x: 68, y: 79, z: 23, b: 'minecraft:oak_fence_gate' },
  { x: 67, y: 79, z: 23, b: 'minecraft:oak_fence' },
  { x: 90, y: 79, z: 23, b: 'minecraft:oak_fence_gate' },
];

test('picks the nearest closed gate within reach and skips tried ones', () => {
  assert.deepEqual(nearestFenceGate(cells, [64, 79, 27]), [68, 79, 23]);
  assert.equal(nearestFenceGate(cells, [64, 79, 27], new Set(['68,79,23'])), undefined);
});

test('walks to the gate and uses it', async () => {
  const calls = [];
  const action = async (name, args) => { calls.push(name); return { success: true }; };
  assert.equal(await openFenceGate(action, [68, 79, 23]), true);
  assert.deepEqual(calls, ['go_to', 'interact_block']);
});

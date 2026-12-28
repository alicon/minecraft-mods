import test from 'node:test';
import assert from 'node:assert/strict';
import { clearOverlappingFence } from './expedition-home.mjs';

// 7EPX3x: wedged in the oak fence at -867,79,408 of a snowy village pen; every open neighbour held a snow layer.
test('a snow layer beside an overlapping fence post still counts as a way out', async () => {
  const fence = 'minecraft:oak_fence';
  const cells = [];
  for (let x = -869; x <= -865; x++) for (let z = 406; z <= 410; z++) {
    cells.push({ x, y: 78, z, b: 'minecraft:grass_block' });
    cells.push({ x, y: 79, z, b: 'minecraft:snow' });
  }
  const set = (x, y, z, b) => { cells.splice(cells.findIndex(c => c.x === x && c.y === y && c.z === z), 1, { x, y, z, b }); };
  set(-867, 79, 408, fence);
  set(-866, 79, 408, fence);
  const calls = [];
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, position: { x: -866.07, y: 79, z: 408.07 } };
    if (name === 'get_blocks') return { cells, stats: {} };
    return null;
  };
  await clearOverlappingFence(action, [-867, 79, 408], fence);
  assert.ok(calls.length > 2, `expected an attempt to break the post, saw ${calls}`);
});

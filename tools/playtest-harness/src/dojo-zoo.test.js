const test = require('node:test');
const assert = require('node:assert/strict');

test('keep both sheep on leads until the pen is secured, then feed each parent once', async () => {
  const { tendPen } = await import('./dojo-zoo.mjs');
  const calls = [];
  const arena = { parents: [12, 18], work: [[0, 0, 0], [5, 0, 1], [5, 0, -1], [5, 0, 0]], target: [10, 0, 0] };
  const action = async (name, args) => {
    if (name === 'get_entities') return { entities: arena.parents.map(id => ({ id, distance: 2 })) };
    if (name === 'get_inventory' || name === 'select_slot') return { slots: [{ id: 'minecraft:wheat', slot: 0, count: 1 }], selectedSlot: 0, mainHand: { id: 'minecraft:wheat' } };
    calls.push([name, args]);
  };
  const state = { led: [true, true], inside: [true, false], fed: [false, false], secured: false };
  await tendPen(action, arena, state);
  assert.deepEqual(calls.pop()[1].pos, arena.target);
  state.inside[1] = true;
  state.secured = true;
  state.led.fill(false);
  state.fed[0] = true;
  await tendPen(action, arena, state);
  assert.deepEqual(calls.pop(), ['interact_entity', { entityId: 18 }]);
  state.fed[1] = true;
  await tendPen(action, arena, state);
  assert.deepEqual(calls, []);
});

test('a delayed placement observation does not void a pen after the last fence is consumed', async () => {
  const { tendPen } = await import('./dojo-zoo.mjs');
  const arena = { work: [[0, 0, 0], [5, 0, 1], [5, 0, -1], [5, 0, 0]], target: [10, 0, 0] };
  const action = async name => {
    if (name === 'get_inventory') return { slots: [] };
    assert.equal(name, 'go_to');
  };
  await tendPen(action, arena, { led: [true, true], inside: [true, true], placed: [true, false, false] });
});

test('a sheep in the fence sightline prompts a different approach inside the pen', async () => {
  const { tendPen } = await import('./dojo-zoo.mjs');
  const arena = { work: [[0, 0, 0], [5, 0, 1], [5, 0, -1], [5, 0, 0]], target: [10, 0, 0] };
  const stances = [];
  const action = async (name, args) => {
    const fence = { id: 'minecraft:oak_fence', slot: 1, count: 2 };
    if (name === 'get_inventory' || name === 'select_slot') return { slots: [fence], mainHand: fence };
    if (name === 'go_to') stances.push(args.pos);
    if (name === 'place_block') {
      assert.deepEqual(args.pos, arena.work[1]);
      return { success: false, reason: 'blocked' };
    }
  };
  const state = { led: [true, true], inside: [true, true], placed: [false, false, false] };
  const memory = {};
  await tendPen(action, arena, state, memory);
  await tendPen(action, arena, state, memory);
  assert.notDeepEqual(stances[1], stances[0]);
  assert.ok(stances.every(([x]) => x > 5 && x <= 10));
});

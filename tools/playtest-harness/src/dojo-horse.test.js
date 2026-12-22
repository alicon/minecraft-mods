const test = require('node:test');
const assert = require('node:assert/strict');

test('wait for the server to see an equipped saddle before remounting', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  const arena = { drill: 'horse', horse: 235, target: [7, 288, -8], level: 1, max_ticks: 1500 };
  const actions = [];
  const states = [{}, { mounted: true }, {}, { mounted: true, tamed: true },
    // gJ7VzB saw a successful interaction and then the consumed saddle before the server receipt caught up.
    { tamed: true }, { tamed: true }, { tamed: true, saddled: true }, { mounted: true, driving: true },
    { completed: true, progress: 1 }];
  let selectedSlot = 1;
  let looseSaddle = true;
  const result = await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: 3, y: 288, z: -8 } };
    if (name === 'get_entities') return { entities: [{ id: 235, distance: 2, pos: [5, 288, -8] }] };
    if (name === 'select_slot') selectedSlot = args.slot;
    if (name === 'get_inventory' || name === 'select_slot') {
      const saddle = { slot: 0, id: 'minecraft:saddle', count: 1 };
      return { slots: looseSaddle ? [saddle] : [], selectedSlot,
        mainHand: looseSaddle && selectedSlot === 0 ? saddle : undefined };
    }
    if (name === 'interact_entity') {
      assert.equal(args.entityId, 235);
      const equipping = selectedSlot === 0;
      actions.push(equipping ? 'saddle' : 'mount');
      if (equipping) looseSaddle = false;
      return { success: true, result: 'Success' };
    }
    if (name === 'move') actions.push(args.sneak ? 'dismount' : 'ride');
  }, arena, PRODUCTION_LESSON, { say: async () => {}, readState: async () =>
    ({ required: 1, progress: 0, ticks: 12, health: 20, ...states.shift() }) });
  assert.equal(result.completed, true);
  assert.deepEqual(actions, ['mount', 'mount', 'dismount', 'saddle', 'mount', 'ride']);
});

test('a missing saddle cannot complete the horse lesson without server confirmation', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  const arena = { drill: 'horse', horse: 235, target: [7, 288, -8], level: 1, max_ticks: 1500 };
  const interactions = [];
  let ticks = 1490;
  const result = await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: 3, y: 288, z: -8 } };
    if (name === 'get_entities') return { entities: [{ id: 235, distance: 2 }] };
    if (name === 'get_inventory') return { slots: [] };
    if (name === 'interact_entity') interactions.push(args.entityId);
  }, arena, PRODUCTION_LESSON, { say: async () => {}, readState: async () =>
    ({ required: 1, progress: 0, ticks: ticks += 5, health: 20, tamed: true, saddled: false, completed: false }) });
  assert.equal(result.completed, false);
  assert.equal(result.progress, 0);
  assert.deepEqual(interactions, []);
});

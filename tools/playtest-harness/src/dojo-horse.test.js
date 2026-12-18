const test = require('node:test');
const assert = require('node:assert/strict');

test('ride only after a wild mount, buck, tame, dismount, saddle and remount', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  const arena = { drill: 'horse', horse: 42, target: [12, 64, 0], level: 1, max_ticks: 100 };
  const actions = [];
  const states = [{}, { mounted: true }, {}, { mounted: true, tamed: true },
    { tamed: true }, { tamed: true, saddled: true }, { mounted: true, driving: true },
    { completed: true, progress: 1 }];
  let selectedSlot = 1;
  const result = await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: 1, y: 64, z: 0 } };
    if (name === 'get_entities') return { entities: [{ id: 42, distance: 2, pos: [3, 64, 0] }] };
    if (name === 'select_slot') selectedSlot = args.slot;
    if (name === 'get_inventory' || name === 'select_slot') {
      const saddle = { slot: 0, id: 'minecraft:saddle', count: 1 };
      return { slots: [saddle], selectedSlot, mainHand: selectedSlot === 0 ? saddle : undefined };
    }
    if (name === 'interact_entity') {
      assert.equal(args.entityId, 42);
      actions.push(selectedSlot === 0 ? 'saddle' : 'mount');
    }
    if (name === 'move') actions.push(args.sneak ? 'dismount' : 'ride');
  }, arena, PRODUCTION_LESSON, { say: async () => {}, readState: async () =>
    ({ required: 1, progress: 0, ticks: 12, health: 20, ...states.shift() }) });
  assert.equal(result.completed, true);
  assert.deepEqual(actions, ['mount', 'mount', 'dismount', 'saddle', 'mount', 'ride']);
});

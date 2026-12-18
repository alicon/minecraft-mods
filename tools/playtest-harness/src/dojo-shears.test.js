const test = require('node:test');
const assert = require('node:assert/strict');

test('craft shears, dye the same sheep before shearing and collect its pink wool', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  const arena = { drill: 'shears', sheep: 16, level: 1, max_ticks: 80 };
  const steps = [];
  const states = [{}, { crafted: true }, { crafted: true, dyed: true },
    { crafted: true, dyed: true, sheared: true }, { completed: true, progress: 1 }];
  const slots = ['pink_dye', 'shears'].map((item, slot) => ({ id: 'minecraft:' + item, slot, count: 1 }));
  let selectedSlot = 0;
  const result = await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: 1, y: 64, z: 0 } };
    if (name === 'get_entities') return { entities: args.type === 'item'
      ? [{ id: 60, item: { id: 'minecraft:white_wool' } }, { id: 61, item: { id: 'minecraft:pink_wool' } }]
      : [{ id: 15, distance: 1 }, { id: 16, distance: 2 }] };
    if (name === 'select_slot') selectedSlot = args.slot;
    if (name === 'get_inventory' || name === 'select_slot') return { slots, selectedSlot, mainHand: slots[selectedSlot] };
    if (name === 'craft') steps.push(args.item);
    if (name === 'interact_entity') steps.push([args.entityId, slots[selectedSlot].id]);
    if (name === 'go_to') steps.push(args.entityId);
  }, arena, PRODUCTION_LESSON, { say: async () => {}, readState: async () =>
    ({ required: 1, progress: 0, ticks: 10, health: 20, ...states.shift() }) });
  assert.equal(result.completed, true);
  assert.deepEqual(steps, ['minecraft:shears', [16, 'minecraft:pink_dye'], [16, 'minecraft:shears'], 61]);
});

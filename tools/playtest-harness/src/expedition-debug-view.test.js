const assert = require('node:assert/strict');
const test = require('node:test');

test('projects read-only observations and distinguishes attempted from dropped advice', async () => {
  const { project } = await import('./expedition-debug-view.mjs');
  const dog = { type: 'mushroom_yorkie:mushroom_yorkie', uuid: 'original', health: 12.5, distance: 3.4 };
  const actions = [
    { action: 'controller_restored_save', dog: 'original' },
    { action: 'get_entities', observation: { entities: [{ ...dog, uuid: 'other' }, dog] } },
  ].map(row => JSON.stringify(row));
  const reviews = [
    { event: 'attempted', goal: 'find-food' },
    { event: 'outcome', goal: 'ask-for-help', result: 'expired' },
    { event: 'selected', goal: 'read-the-map' },
  ].map(row => JSON.stringify(row));
  const view = project(['[2026-12-03T18:00:00Z] Objective | Walk to §camp.'], actions, reviews);
  assert.deepEqual(view.lines, [
    'Objective · Walk to camp.',
    'Acted on · find food',
    'Dropped · ask for help (expired)',
    'Mushroom last seen · 12.5 HP, 3 blocks away',
  ]);
  assert.deepEqual(project([], ['partial JSON'], [], view).lines, view.lines);
});

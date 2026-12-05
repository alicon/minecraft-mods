const test = require('node:test');
const assert = require('node:assert/strict');

test('a temporary missing pose does not discard a native movement attempt', async () => {
  const { PRODUCTION_LESSON, lessonTry } = await import('./dojo-lesson.mjs');
  let acted = false;
  let observations = 0;
  const arena = { drill: 'regroup', level: 1, max_ticks: 60, target: [2, 0, 0], origin: 'assisted' };
  const result = await lessonTry(async name => {
    if (name === 'observe') {
      return ++observations === 1 ? null : { position: { x: 0, y: 0, z: 0 } };
    }
    if (name === 'go_to') acted = true;
  }, arena, PRODUCTION_LESSON, {
    say: async () => {},
    readState: async () => ({ completed: acted, dead: false, required: 1, progress: Number(acted), ticks: 10, health: 20 }),
  });
  assert.equal(observations, 2);
  assert.equal(result.completed, true);
});

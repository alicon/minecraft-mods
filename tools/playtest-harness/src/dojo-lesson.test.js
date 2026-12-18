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

test('clutch rewards a real landing and retained health, never a healthy timeout on the ledge', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const arena = { drill:'clutch', level:5, max_ticks:650, drop:60, origin:'assisted' };
  for (const [landed, health, score] of [[true,20,100],[true,12,80],[false,20,0],[false,0,0]]) {
    const result = await lessonTry(async () => {}, arena, {}, {
      say: async () => {},
      readState: async () => ({ landed, completed:landed && health === 20, health, dead:health === 0,
        required:1, progress:Number(landed && health === 20), ticks:650 }),
    });
    assert.equal(result.score, score);
    assert.equal(result.drop, 60);
  }
});

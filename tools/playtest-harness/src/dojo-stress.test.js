const assert = require('node:assert/strict');
const test = require('node:test');

test('latency is seeded, bounded and applies to player inputs only in a practice session', async () => {
  const { inputDelays } = await import('./dojo-identity.mjs');
  const run = async (axis, seed) => {
    const waits = [];
    const lag = inputDelays(axis, seed, ms => waits.push(ms));
    for (const name of ['observe','get_blocks','move','look','get_entities','go_to','attack_entity']) await lag.before(name);
    return [waits, lag.receipt()];
  };
  const [waits, stats] = await run('input-jitter', 40);
  assert.equal(waits.length, 4);
  assert.ok(waits.every(ms => ms >= 40 && ms <= 120));
  assert.equal(stats.requested_ms, waits.reduce((a,b) => a+b, 0));
  assert.deepEqual(waits, (await run('input-jitter', 40))[0]);
  assert.notDeepEqual(waits, (await run('input-jitter', 41))[0]);
  assert.deepEqual((await run('clean', 40))[0], []);
});

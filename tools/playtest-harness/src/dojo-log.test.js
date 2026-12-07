const assert = require('node:assert/strict');
const test = require('node:test');

let log;
test.before(async () => {
  log = await import('./dojo-log.mjs');
});

test('production knobs match the harvest defaults and fit the search space', () => {
  for (const [key, dim] of Object.entries(log.LOG_SPACE)) {
    const value = log.PRODUCTION_LOG[key];
    if (dim.type === 'enum') {
      assert.ok(dim.values.includes(value), key);
      continue;
    }
    assert.ok(Number.isFinite(value), key);
    assert.ok(value >= dim.min && value <= dim.max, `${key}=${value}`);
  }
});

test('collecting beats not collecting and faster beats slower', () => {
  assert.equal(log.logScore({ collected: false, ticks: 10 }), 0);
  assert.ok(log.logScore({ collected: true, ticks: 1199 }) >= 60);
  assert.ok(log.logScore({ collected: true, ticks: 100 }) > log.logScore({ collected: true, ticks: 900 }));
});

test('a try that expires or errors scores zero and never throws', async () => {
  let time = 0;
  const calls = [];
  const action = async name => {
    calls.push(name);
    if (name === 'observe') {
      time += 400;
      return { gameTime: time, position: { x: 0, y: 64, z: 0 }, inWorld: true, onGround: true, health: 20 };
    }
    if (name === 'scan_blocks') return { matches: [] };
    if (name === 'get_entities') return { entities: [] };
    return {};
  };
  const outcome = await log.logTry(action, {}, { ...log.PRODUCTION_LOG, maxScouting: 48, searchLimit: 32 });
  assert.equal(outcome.collected, false);
  assert.match(outcome.reason, /^(timeout|gave_up|error: )/);
  assert.ok(calls.includes('stop') || outcome.reason === 'gave_up');
  assert.equal(outcome.score, 0);
});

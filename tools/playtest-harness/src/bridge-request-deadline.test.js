const assert = require('node:assert/strict');
const { test } = require('node:test');

test('Java walking requests outlive the native deadline, including game-thread calls', async () => {
  const { bridgeRequestTimeout } = await import('./bridge-request-deadline.mjs');
  const walk = (args = {}) => bridgeRequestTimeout('tools/call', { name: 'go_to', arguments: args });

  assert.equal(walk(), 32_000);
  assert.equal(walk({ maxTicks: 400 }), 32_000);
  assert.equal(walk({ maxTicks: 600 }), 42_000);
  assert.equal(walk({ maxTicks: 35 }), 20_000);
  assert.equal(walk({ maxTicks: 'malformed' }), 20_000);
  assert.equal(walk({ maxTicks: 601 }), 20_000);
  assert.equal(bridgeRequestTimeout('tools/call', { name: 'observe' }), 20_000);
  assert.equal(bridgeRequestTimeout('initialize'), 20_000);
});

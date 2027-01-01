const assert = require('node:assert/strict');
const test = require('node:test');

// vuLXPP: the scout fist-cut 83 stone blocks (157 ticks each) up one hill; only real breaks spend the budget.
test('countBrokenBlocks counts only successful break_block calls', async () => {
  const { countBrokenBlocks } = await import('./count-broken-blocks.mjs');
  const results = [{ broken: true }, { broken: false }, { arrived: true }, { broken: true }];
  const names = ['break_block', 'break_block', 'go_to', 'break_block'];
  const action = async () => results.shift();
  const { counting, broken } = countBrokenBlocks(action);
  for (const name of names) await counting(name, {});
  assert.equal(broken(), 2);
});

// zqlqQc: 36 fist-cut blocks up a sealed cave tunnel were abandoned at the 24 limit; rock overhead triples the budget.
test('handCutClimbLimit gives a scout sealed under rock a longer dig', async () => {
  const { handCutClimbLimit } = await import('./count-broken-blocks.mjs');
  assert.equal(handCutClimbLimit(false), 24);
  assert.ok(36 < handCutClimbLimit(true));
});

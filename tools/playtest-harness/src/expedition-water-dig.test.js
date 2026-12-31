const assert = require('node:assert/strict');
const test = require('node:test');

test('tcT23v: a swimmer with air gets a longer swing with the swim reflex off, then the reflex returns', async () => {
  const { retryBreakUnderwater } = await import('./expedition-water-dig.mjs');
  let escapeFluids = true;
  const calls = [];
  const action = async (name, args) => {
    calls.push([name, args]);
    if (name === 'observe') return { inWater: true, air: 300 };
    if (name === 'set_reflexes') { escapeFluids = args.escapeFluids ?? escapeFluids; return { escapeFluids }; }
    assert.equal(escapeFluids, false);
    return { broken: true };
  };
  const out = await retryBreakUnderwater(action, { pos: [71, 64, 108], maxTicks: 115 },
    { broken: false, reason: 'timed out after 115 ticks (block still minecraft:stone)' });
  assert.deepEqual(out, { broken: true });
  assert.deepEqual(calls.find(([n]) => n === 'break_block')[1], { pos: [71, 64, 108], maxTicks: 200 });
  assert.equal(escapeFluids, true);
});

test('tcT23v: low air or dry land leaves the result alone', async () => {
  const { retryBreakUnderwater } = await import('./expedition-water-dig.mjs');
  for (const view of [{ inWater: true, air: 100 }, { inWater: false, air: 300 }]) {
    const action = async name => { assert.equal(name, 'observe'); return view; };
    const result = { broken: false, reason: 'interrupted: swimming up for air' };
    assert.equal(await retryBreakUnderwater(action, { pos: [0, 0, 0] }, result), result);
  }
});

const assert = require('node:assert/strict');
const test = require('node:test');

// zaMkLo: retreats began at -681,-899 over and over.
test('zaMkLo: stop trident retreats that never leave the spot', async () => {
  const { tridentRetreatStalled } = await import('./expedition-home.mjs');
  const h = [];
  const at = { x: -681.2, z: -898.9 };
  assert.equal(tridentRetreatStalled(h, at), false);
  assert.equal(tridentRetreatStalled(h, { x: -680.5, z: -899.1 }), false);
  assert.equal(tridentRetreatStalled(h, at), true);
  assert.equal(tridentRetreatStalled(h, { x: -650, z: -899 }), false);
});

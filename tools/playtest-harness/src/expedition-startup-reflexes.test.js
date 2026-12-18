const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

test('GFHB1M: put a packed weapon in reach before restoring automatic defense', async t => {
  const { enableRestoredReflexes } = await import('./expedition-startup-reflexes.mjs');
  const root = await mkdtemp(join(tmpdir(), 'restore-defense-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handoff = join(root, 'restored-reflexes.json');
  const weapon = { slot: 9, id: 'minecraft:wooden_sword', count: 1 };
  let slots = [weapon];
  const calls = [];
  const action = async (name, args) => {
    if (name === 'get_inventory') return { slots, selectedSlot: 2 };
    if (name === 'get_container') return { slots: [{ section: 'player', slot: 9, invSlot: 9 }] };
    calls.push(name);
    if (name === 'click_slot') {
      assert.deepEqual(args, { slot: 9, action: 'swap', hotbar: 2 });
      weapon.slot = 2;
    } else if (name === 'select_slot') return { mainHand: weapon };
    else assert.equal(name, 'set_reflexes');
    return args;
  };
  await enableRestoredReflexes(root, action);
  assert.deepEqual(calls, []);
  await writeFile(handoff, JSON.stringify({ autoDefend: true }));
  await enableRestoredReflexes(root, action);
  assert.deepEqual(calls.splice(0), ['click_slot', 'select_slot', 'set_reflexes']);
  await enableRestoredReflexes(root, action);
  assert.deepEqual(calls.splice(0), ['set_reflexes']);
  slots = [];
  await enableRestoredReflexes(root, action);
  assert.deepEqual(calls.splice(0), ['set_reflexes']);
  weapon.slot = 9;
  slots = [weapon];
  await writeFile(handoff, JSON.stringify({ autoDefend: false }));
  await enableRestoredReflexes(root, action);
  assert.deepEqual(calls, ['set_reflexes']);
});

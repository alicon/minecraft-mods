const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

test('a blocked rescue pour moves closer after the autonomous watch, then regroups', async t => {
  const { runForestFire } = await import('./expedition-forest-fire.mjs');
  const report = await mkdtemp(join(tmpdir(), 'forest-fire-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const ignition = { item: 'minecraft:flint_and_steel', target: [-18, 64, -48] };
  const rescue = [-17, 64, -49];
  const assembly = [-22, 64, -50];
  await writeFile(join(report, 'forest-fire-fixture.json'), JSON.stringify({
    pattern: 'front', assembly, rescue, ignitions: [ignition],
  }));
  const live = phase => writeFile(join(report, 'forest-fire-live.json'), JSON.stringify({
    phase, burning: true, dog_state: 'Mushroom fleeing', health: 12, max_health: 12,
  }));
  await live('rescue');

  const slots = [{ id: ignition.item, slot: 0 }, { id: 'minecraft:water_bucket', slot: 3 }];
  const blocks = new Map();
  const markers = [];
  let hand;
  let aim;
  let approachedRescue = false;
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory': return { slots };
      case 'select_slot':
        hand = slots.find(stack => stack.slot === args.slot);
        return { mainHand: hand };
      case 'get_blocks': {
        const block = blocks.get(String(args.center));
        return { cells: block ? [{ b: block }] : [] };
      }
      case 'interact_block':
        if (hand.id === 'minecraft:water_bucket') return { success: false, result: 'Pass' };
        assert.deepEqual(args, { pos: [-18, 63, -48], face: 'up' });
        blocks.set(String(ignition.target), 'minecraft:fire');
        return { success: true };
      case 'stop': return {};
      case 'look': aim = args.at; return {};
      case 'observe':
        return { onGround: true, crosshair: approachedRescue ? { pos: aim, face: 'up' } : null };
      case 'use_item':
        assert.equal(hand.id, 'minecraft:water_bucket');
        assert.deepEqual(aim, [-17, 63, -49]);
        blocks.set(String(rescue), 'minecraft:water');
        return { success: true };
      case 'go_to':
        if (String(args.pos) === String(rescue)) {
          assert.deepEqual(markers, ['forest-fire-rescue']);
          approachedRescue = true;
          return { arrived: true };
        }
        assert.deepEqual(args.pos, assembly);
        return { arrived: true };
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  await runForestFire(action, report, async () => {}, async marker => {
    markers.push(marker);
    if (marker === 'forest-fire-regroup') await live('finished');
  });
  assert.equal(approachedRescue, true);
  assert.deepEqual(markers, ['forest-fire-rescue', 'forest-fire-rescue-water', 'forest-fire-regroup']);
});

for (const clear of [true, false]) test(clear
  ? 'q8n1Rx aims over the near lip and pours on the basin floor without leaving the lookout'
  : 'a bucket stays full when the containment wall still blocks the intended floor', async t => {
  const { runForestFire } = await import('./expedition-forest-fire.mjs');
  const report = await mkdtemp(join(tmpdir(), 'forest-fire-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const item = 'minecraft:lava_bucket';
  await writeFile(join(report, 'forest-fire-fixture.json'), JSON.stringify({
    pattern: 'creep', ignitions: [{ item, target: [3, 72, -2] }],
  }));
  let poured = false;
  const looks = [];
  const ready = new Error('watch begins');
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: poured ? [{ b: 'minecraft:lava' }] : [] };
      case 'get_inventory': return { slots: [{ id: item, slot: 1 }] };
      case 'select_slot': return { mainHand: { id: item } };
      case 'look': looks.push(args.at); return {};
      case 'observe': return { crosshair: clear && looks.length === 2
        ? { pos: [3, 71, -2], face: 'up' }
        : { pos: [3, 72, -1], face: 'up' } };
      case 'use_item':
        assert.ok(clear && !poured && looks.length === 2);
        poured = true;
        return { success: true };
      case 'stop': throw ready;
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  await assert.rejects(runForestFire(action, report, () => {}, () => {}),
    clear ? error => error === ready : /Could not aim the .* bucket at the floor/);
  assert.deepEqual(looks, [[3, 71, -2], [3, 72, -2]]);
  assert.equal(poured, clear);
});

for (const interrupted of [false, true]) test(interrupted
  ? 'zMdFzj resumes an interrupted walk to safety before asking Mushroom to regroup'
  : 'the player watches the original dog during the escape and after walking to safety', async t => {
  const { runForestFire } = await import('./expedition-forest-fire.mjs');
  const report = await mkdtemp(join(tmpdir(), 'forest-fire-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const assembly = [4, 72, -8];
  const target = [10, 72, -8];
  await writeFile(join(report, 'forest-fire-fixture.json'), JSON.stringify({
    pattern: 'front', dogId: 217, assembly, ignitions: [{ item: 'minecraft:flint_and_steel', target }],
  }));
  const live = phase => writeFile(join(report, 'forest-fire-live.json'), JSON.stringify({
    phase, burning: true, dog_state: 'Mushroom clear', health: 12, max_health: 12,
  }));
  const actions = [];
  let walks = 0;
  await live('watch');
  const action = async (name, args) => {
    if (name === 'get_blocks') return { cells: [{ b: 'minecraft:fire' }] };
    actions.push([name, args]);
    if (name === 'stop') return {};
    if (name === 'look') return {};
    if (name === 'go_to') {
      assert.deepEqual(args.pos, assembly);
      if (++walks === 1 && interrupted) return { arrived: false, reason: 'interrupted: escaping fire' };
      return { arrived: true };
    }
    assert.fail(name);
  };
  await runForestFire(action, report, async () => {
    if (actions.length === 1) await live('regroup');
  }, async marker => {
    assert.equal(marker, 'forest-fire-regroup');
    assert.equal(walks, interrupted ? 2 : 1);
    await live('finished');
  });
  const walk = actions.findIndex(([name]) => name === 'go_to');
  assert.equal(actions[0][0], 'stop');
  assert.ok(walk > 1 && walk < actions.length - 1);
  assert.deepEqual(actions[walk][1].pos, assembly);
  for (const [name, args] of actions.slice(1).filter(([name]) => name !== 'go_to')) {
    assert.deepEqual([name, args], ['look', { entityId: 217 }]);
  }
});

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

test('a bucket stays full when the containment wall blocks the intended floor', async t => {
  const { runForestFire } = await import('./expedition-forest-fire.mjs');
  const report = await mkdtemp(join(tmpdir(), 'forest-fire-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const item = 'minecraft:lava_bucket';
  await writeFile(join(report, 'forest-fire-fixture.json'), JSON.stringify({
    pattern: 'creep', ignitions: [{ item, target: [3, 71, -2] }],
  }));
  const action = async (name, args) => {
    switch (name) {
      case 'get_blocks': return { cells: [] };
      case 'get_inventory': return { slots: [{ id: item, slot: 1 }] };
      case 'select_slot': return { mainHand: { id: item } };
      case 'look':
        assert.deepEqual(args.at, [3, 70, -2]);
        return {};
      case 'observe': return { crosshair: { pos: [2, 71, -2], face: 'west' } };
      case 'use_item': assert.fail('The wall face would spill lava onto the approach');
      default: assert.fail(`Unexpected action ${name}`);
    }
  };
  await assert.rejects(runForestFire(action, report, () => {}, () => {}),
    /Could not aim the .* bucket at the floor/);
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

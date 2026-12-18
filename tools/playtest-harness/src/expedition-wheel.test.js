const assert = require('node:assert/strict');
const { access, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

async function fixture(t) {
  const report = await mkdtemp(join(tmpdir(), 'watcher-wheel-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  return report;
}

test('the controller yields the wheel until the watcher hands back', async t => {
  const { shareBridge, watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  await shareBridge(report, 25575, 'token');
  assert.deepEqual(JSON.parse(await readFile(join(report, 'bridge.json'))), { port: 25575, token: 'token' });
  let clock = Date.parse('2026-12-05T19:00:00Z');
  const rows = [];
  let polls = 0;
  const request = join(report, 'watcher-wheel.json');
  const wait = async () => {
    clock += 500;
    polls++;
    assert.ok(await readFile(join(report, 'watcher-wheel-granted.json')));
    if (polls === 3) await rm(request);
    else await writeFile(request, JSON.stringify({ at: new Date(clock).toISOString(), id: 'a', intent: 'dig a hole and nap' }));
  };
  const yieldIfAsked = watcherWheel(report, { now: () => clock, wait, log: row => rows.push(row) });
  assert.equal(await yieldIfAsked(), false);
  await writeFile(request, JSON.stringify({ at: new Date(clock).toISOString(), id: 'a', intent: 'dig a hole and nap' }));
  assert.equal(await yieldIfAsked(), true);
  assert.deepEqual(rows.map(row => row.state), ['yielded', 'resumed']);
  assert.equal(rows[0].intent, 'dig a hole and nap');
  await assert.rejects(access(join(report, 'watcher-wheel-granted.json')));
});

test('y9ReYI: handle each timestamp-only request once and accept the next one', async t => {
  const { watcherWheel, withControllerWheel, requestName, grantName } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const request = join(report, requestName);
  let clock = Date.parse('2026-12-11T12:54:01.067Z');
  const ask = () => writeFile(request, JSON.stringify({ at: new Date(clock).toISOString() }));
  const wait = async () => {
    assert.equal(JSON.parse(await readFile(join(report, grantName), 'utf8')).id, null);
    await rm(request);
  };
  const check = watcherWheel(report, { now: () => clock, wait, log: () => {} });
  await ask();
  assert.equal(await withControllerWheel('Following the sheep', check), false);
  assert.equal(await check(), false);
  clock += 1000;
  await ask();
  assert.equal(await check(), true);
});

test('a silent watcher loses the wheel', async t => {
  const { watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  let clock = Date.parse('2026-12-05T19:00:00Z');
  await writeFile(join(report, 'watcher-wheel.json'), JSON.stringify({ at: new Date(clock).toISOString() }));
  const yieldIfAsked = watcherWheel(report, { now: () => clock, wait: async () => { clock += 10_000; }, log: () => {} });
  assert.equal(await yieldIfAsked(), true);
  await writeFile(join(report, 'watcher-wheel.json'), JSON.stringify({ at: '2026-12-05T18:00:00Z' }));
  assert.equal(await yieldIfAsked(), false);
});

test('20T3fI: finish the verified timber harvest and collect its drops before yielding', async t => {
  const { chopStarterTrunk } = await import('./expedition-home.mjs');
  const { watcherWheel, requestName } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const pending = join(report, requestName);
  let clock = Date.parse('2026-12-10T22:14:26.964Z');
  const rows = [];
  const yieldIfAsked = watcherWheel(report, { now: () => clock, log: row => rows.push(row),
    wait: async () => { await rm(pending); } });
  const logs = [68, 69, 70].map(y => [-52, y, -55]);
  let broken = 0;
  const action = async (name, args) => {
    await yieldIfAsked();
    if (name === 'observe') return { inWorld: true, onGround: true, health: 20, threats: [] };
    if (name === 'get_entities') return { entities: [] };
    assert.equal(name, 'break_block');
    assert.deepEqual(args.pos, logs[broken]);
    const ticks = [62, 67, 71][broken++];
    if (broken === logs.length) {
      clock = Date.parse('2026-12-10T22:14:37.360Z');
      await writeFile(pending, JSON.stringify({ id: 'stale-timber', at: new Date(clock).toISOString(),
        intent: 'Punch the nearby tree to collect wood' }));
    }
    return { broken: true, ticks };
  };
  let collected = false;
  const collectDrops = async () => {
    await action('get_entities', { type: 'item', radius: 6 });
    collected = true;
  };
  const harvest = await chopStarterTrunk(action, logs, [], new Set(), collectDrops);
  assert.equal(harvest, true);
  assert.ok(collected);
  assert.deepEqual(rows.map(row => row.state), ['declined']);
  await writeFile(pending, JSON.stringify({ id: 'fresh', at: new Date(clock).toISOString() }));
  assert.equal(await yieldIfAsked(), true);
});

test('dmqXUa: finish picking up the workbench before switching tasks', async t => {
  const { recoverWorkbench } = await import('./expedition-workbench.mjs');
  const { watcherWheel, requestName } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const pending = join(report, requestName);
  const at = '2026-12-12T09:03:00.053Z';
  const request = id => writeFile(pending, JSON.stringify({ id, at }));
  const yieldIfAsked = watcherWheel(report, { now: () => Date.parse(at), log: () => {}, wait: () => rm(pending) });
  const pos = [4, 72, -19];
  const table = { id: 'minecraft:crafting_table', count: 1 };
  const slots = [];
  let crosshair;
  const action = async (name, args) => {
    assert.equal(await yieldIfAsked(), false, 'handed off before collecting the table');
    switch (name) {
      case 'get_inventory': return { slots };
      case 'observe': return { inWorld: true, onGround: true, health: 20,
        position: { x: 6.26, y: 72, z: -17.55 }, crosshair };
      case 'look':
        // Leaves hid the center and top. The near face was visible at 38 degrees.
        crosshair = args.pitch > 30 ? { pos, block: table.id } : { pos: [5, 73, -19], block: 'minecraft:oak_leaves' };
        return {};
      case 'break_block':
        await request('back-out-of-leaves');
        return { broken: true, ticks: 82 };
      case 'go_to':
        assert.deepEqual(args.pos, pos);
        slots.push(table);
        return { arrived: false, reason: 'blocked by minecraft:oak_leaves at 4,73,-19 (head)' };
      case 'get_blocks': return { cells: [{ b: 'minecraft:oak_leaves' }] };
      default: assert.fail(name);
    }
  };
  assert.equal(await recoverWorkbench(action, pos), true);
  await request('fresh');
  assert.equal(await yieldIfAsked(), true);
});

test('continuous heartbeats cannot extend the raw wheel time limit', async t => {
  const { watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const request = join(report, 'watcher-wheel.json');
  const rows = [];
  let clock = 100_000;
  const heartbeat = () => writeFile(request, JSON.stringify({ id: 'drive', at: new Date(clock).toISOString() }));
  const yieldIfAsked = watcherWheel(report, { now: () => clock, log: row => rows.push(row),
    wait: async () => {
      clock += 500;
      await heartbeat();
    } });
  await heartbeat();
  assert.equal(await yieldIfAsked(), true);
  assert.equal(rows.at(-1).seconds, 45);
  assert.equal(rows.at(-1).reason, 'time_limit');
  assert.equal(await yieldIfAsked(), false);
});

test('the controller lets the watcher finish a held bite before it acts (5gnMeW)', async () => {
  const { letHeldUseFinish } = await import('./expedition-wheel.mjs');
  // 5gnMeW handback: useTicksLeft 19 with cooked beef in hand, counting down one tick per poll here.
  let left = 19;
  const observe = async () => ({ mainHand: { id: 'minecraft:cooked_beef' }, agent: { useTicksLeft: Math.max(0, left--) } });
  assert.equal(await letHeldUseFinish(observe, { wait: async () => {} }), 19);
  assert.equal(await letHeldUseFinish(async () => ({ agent: { useTicksLeft: 0 } }), { wait: async () => {} }), 0);
  assert.equal(await letHeldUseFinish(async () => ({ agent: { useTicksLeft: 32 } }), { wait: async () => {}, maxPolls: 3 }), 3);
});
test('a scoped watcher cedes a stalled route after twenty seconds and cannot immediately reclaim it', async t => {
  const { watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const request = join(report, 'watcher-wheel.json');
  const wire = join(report, 'watcher-wheel-granted.json');
  const rows = [];
  const calls = [];
  const handoff = { rejected: new Set(), goals: [[18, 64, 0]] };
  let clock = 100_000;
  const heartbeat = id => writeFile(request,
    JSON.stringify({ id, at: new Date(clock).toISOString(), walk_contract: 1, intent: 'craft a button' }));
  const mover = async name => {
    calls.push(name);
    return { position: { x: 0.5, y: 64, z: 0.5 }, inWorld: true, onGround: true };
  };
  const check = watcherWheel(report, { now: () => clock, monotonic: () => clock,
    wait: async () => {
      clock += 500;
      await heartbeat('door');
      assert.deepEqual(JSON.parse(await readFile(wire)).contract.goals, handoff.goals);
    }, log: row => rows.push(row) });
  await heartbeat('door');
  assert.equal(await check(handoff, mover), true);
  assert.equal(rows.at(-1).reason, 'no_progress');
  assert.equal(rows.at(-1).watcher_drive_seconds, 19.5);
  assert.equal(rows.at(-1).watcher_progress, 0);
  assert.equal(calls.at(-1), 'stop');
  assert.equal(handoff.needsRecovery, true);
  await heartbeat('another-door');
  assert.equal(await check(handoff, mover), false);
  assert.match(JSON.parse(await readFile(wire)).denied, /recovering/);
});

test('only a new best distance extends a scoped lease, even if the player backtracks', async t => {
  const { watcherWheel } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  const request = join(report, 'watcher-wheel.json');
  const rows = [];
  const handoff = { rejected: new Set(), goals: [[18, 64, 0]] };
  let elapsed = 0;
  const clock = () => 100_000 + elapsed;
  const heartbeat = () => writeFile(request,
    JSON.stringify({ id: 'gain', at: new Date(clock()).toISOString(), walk_contract: 1 }));
  const mover = async () => ({
    position: { x: elapsed === 15_000 ? 1.5 : 0.5, y: 64, z: 0.5 }, inWorld: true, onGround: true,
  });
  const check = watcherWheel(report, { now: clock, monotonic: clock,
    wait: async () => { elapsed += 500; await heartbeat(); }, log: row => rows.push(row) });
  await heartbeat();
  assert.equal(await check(handoff, mover), true);
  assert.equal(rows.at(-1).watcher_progress, 1);
  assert.equal(rows.at(-1).watcher_drive_seconds, 34.5);
  assert.equal(rows.at(-1).reason, 'no_progress');
});

test('a delayed last timer still returns a stalled portal route inside twenty seconds', async t => {
  const { watcherWheel, requestName } = await import('./expedition-wheel.mjs');
  const report = await fixture(t);
  let elapsed = 0;
  const rows = [];
  const clock = () => elapsed;
  await writeFile(join(report, requestName), JSON.stringify({
    at: new Date(0).toISOString(), id: 'slow', walk_contract: 1,
  }));
  const check = watcherWheel(report, { now: clock, monotonic: clock, log: row => rows.push(row),
    wait: async ms => { elapsed += ms + 5; } });
  await check({ goals: [[10, 64, 0]], rejected: new Set() }, async () => ({
    inWorld: true, onGround: true, position: { x: 0.5, y: 64, z: 0.5 },
  }));
  assert.equal(rows.at(-1).reason, 'no_progress');
  assert.ok(elapsed <= 20_000, String(elapsed));
});

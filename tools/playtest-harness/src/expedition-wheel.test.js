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
  assert.equal(rows.at(-1).watcher_drive_seconds, 20);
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
  assert.equal(rows.at(-1).watcher_drive_seconds, 35);
  assert.equal(rows.at(-1).reason, 'no_progress');
});

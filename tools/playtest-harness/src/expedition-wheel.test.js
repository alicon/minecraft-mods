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
    else await writeFile(request, JSON.stringify({ at: new Date(clock).toISOString(), intent: 'dig a hole and nap' }));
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

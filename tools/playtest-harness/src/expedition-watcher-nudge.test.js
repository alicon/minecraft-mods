const assert = require('node:assert/strict');
const { mkdtemp, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const player = { inWorld: true, onGround: true, health: 20 };

async function fixture(t) {
  const report = await mkdtemp(join(tmpdir(), 'watcher-nudge-'));
  t.after(() => rm(report, { recursive: true, force: true }));
  return report;
}

test('a fresh stuck notice stalls the step when a save can be rewound', async t => {
  const { WatcherStall, watcherNudge } = await import('./expedition-watcher-nudge.mjs');
  const { ExpeditionStall } = await import('./expedition-checkpoint.mjs');
  const report = await fixture(t);
  const now = () => Date.parse('2026-12-05T18:30:00Z');
  const check = watcherNudge(report, { canRewind: () => true, now });
  await check(player);
  await writeFile(join(report, 'watcher-stuck.json'), JSON.stringify({ at: '2026-12-05T18:29:40Z',
    kind: 'staring at wall', evidence: 'Same stone face in all four frames', suggestion: 'walk around it' }));
  await check({ ...player, threats: [{ distance: 4 }] });
  await assert.rejects(check(player), error => error instanceof WatcherStall && error instanceof ExpeditionStall
    && error.message === 'The live watcher saw the player stuck (staring_at_wall): Same stone face in all four frames');
  assert.deepEqual((await readdir(report)).filter(name => name.startsWith('watcher-stuck')).length, 1);
  await check(player);
});

test('stale notices and runs without a save are only noticed', async t => {
  const { watcherNudge } = await import('./expedition-watcher-nudge.mjs');
  const report = await fixture(t);
  const now = () => Date.parse('2026-12-05T18:30:00Z');
  await writeFile(join(report, 'watcher-stuck.json'), JSON.stringify({ at: '2026-12-05T18:20:00Z', kind: 'idle' }));
  await watcherNudge(report, { canRewind: () => true, now })(player);
  await writeFile(join(report, 'watcher-stuck.json'), JSON.stringify({ at: '2026-12-05T18:29:50Z', kind: 'idle' }));
  await watcherNudge(report, { canRewind: () => false, now })(player);
  await writeFile(join(report, 'watcher-stuck.json'), 'not json');
  await watcherNudge(report, { canRewind: () => true, now })(player);
});

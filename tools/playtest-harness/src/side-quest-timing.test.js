const assert = require('node:assert/strict');
const { test } = require('node:test');

test('the quest clock excludes client boot, long idle time, failed RPCs, and read-only observation', async () => {
  const { SideQuestTiming } = await import('./side-quest-timing.mjs');
  const play = new SideQuestTiming();
  play.record('move', 0, 10_000, true);
  assert.equal(play.snapshot(20_000), null);
  play.enterWorld(90_000);
  play.record('move', 91_000, 93_000, true);
  play.record('observe', 93_000, 95_000, true);
  play.record('go_to', 95_000, 100_000, true);
  play.record('break_block', 105_000, 110_000, false);
  play.record('craft', 200_000, 203_000, true);
  assert.deepEqual(play.snapshot(205_000), { elapsed_seconds: 115, active_seconds: 17 });
});

test('a repeated shelf shuttle cannot accumulate an hour of gameplay', async () => {
  const { SideQuestTiming } = await import('./side-quest-timing.mjs');
  const play = new SideQuestTiming();
  play.enterWorld(0);
  for (let index = 0; index < 60; index++) {
    play.record('go_to', index * 1000, (index + 1) * 1000, true, [index % 2, 61, 270]);
  }
  assert.deepEqual(play.snapshot(60_000), { elapsed_seconds: 60, active_seconds: 3 });
  play.record('go_to', 60_000, 61_000, true, [1, 61, 271]);
  play.record('break_block', 61_000, 62_000, true);
  assert.deepEqual(play.snapshot(62_000), { elapsed_seconds: 62, active_seconds: 5 });
});

test('a native routing reply that never moved cannot accumulate active time', async () => {
  const { SideQuestTiming } = await import('./side-quest-timing.mjs');
  const play = new SideQuestTiming();
  play.enterWorld(0, { x: 323.2, y: 82, z: 461.5 });
  play.record('go_to', 100, 4_100, true, [323.25, 82, 461.52]);
  play.record('go_to', 4_100, 9_000, true, [323.22, 82, 461.52]);
  play.record('go_to', 9_000, 11_000, true, [324.2, 82, 461.52]);
  assert.deepEqual(play.snapshot(11_000), { elapsed_seconds: 11, active_seconds: 2 });
});

test('circling a village room no longer gains time after repeating its footing', async () => {
  const { SideQuestTiming } = await import('./side-quest-timing.mjs');
  const play = new SideQuestTiming();
  play.enterWorld(0);
  const room = [[-403, 121, 94], [-403, 121, 95], [-402, 121, 95], [-402, 121, 96], [-403, 121, 96], [-404, 121, 96]];
  for (let index = 0; index < 60; index++) {
    play.record('go_to', index * 1_000, (index + 1) * 1_000, true, room[index % room.length]);
  }
  assert.deepEqual(play.snapshot(60_000), { elapsed_seconds: 60, active_seconds: 12 });
  play.record('go_to', 60_000, 61_000, true, [-403, 121, 98]);
  assert.deepEqual(play.snapshot(61_000), { elapsed_seconds: 61, active_seconds: 13 });
});

test('a native respawn keeps prior play time and excludes the reattachment gap', async () => {
  const { SideQuestTiming } = await import('./side-quest-timing.mjs');
  const play = new SideQuestTiming({ elapsed_seconds: 1500, active_seconds: 1192, recorded_at_millis: 40_000 });
  assert.equal(play.snapshot(2_000), null);
  play.enterWorld(3_000, { x: 6, y: 69, z: 111 }, 45_000);
  play.record('go_to', 3_000, 9_000, true, [5, 69, 111]);
  assert.deepEqual(play.snapshot(9_000), { elapsed_seconds: 1511, active_seconds: 1198 });
});

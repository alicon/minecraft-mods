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

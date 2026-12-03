const assert = require('node:assert/strict');
const test = require('node:test');

test('campaign chat keeps each source distinct and skips stale entries', async () => {
  const { latestDebugMessages } = await import('./expedition-chat-debug.mjs');
  const now = Date.parse('2026-12-02T20:00:00Z');
  const log = [
    '[2026-12-02T19:58:00Z] Companion | Old update',
    '[2026-12-02T19:59:32Z] Decision | Campaign coach chose gather food. The player has an empty inventory.',
    '[2026-12-02T19:59:34Z] Fortress | Scanning for food.',
    '[2026-12-02T19:59:54Z] Fortress | Following a pig.',
  ];
  const reviews = ['{"incomplete"', JSON.stringify({
    at: '2026-12-02T19:59:48Z', event: 'outcome', goal: 'gather-food', result: 'no-progress', evidence: { foodNow: 4 },
  })];
  assert.deepEqual(latestDebugMessages(log, reviews, now), [
    ['Adviser', '[Adviser] gather food. The player has an empty inventory.'],
    ['Watchdog', '[Watchdog] gather food → no progress (food 4/20).'],
    ['Rules', '[Rules] Following a pig.'],
  ]);
});

test('arbitrary narration stays plain text and fits within the native chat limit', async () => {
  const { latestDebugMessages } = await import('./expedition-chat-debug.mjs');
  const now = Date.parse('2026-12-02T20:00:00Z');
  const [, line] = latestDebugMessages([
    `[2026-12-02T19:59:50Z] Decision | Campaign coach chose /stop \u001f§a ${'x'.repeat(260)}`,
  ], [], now)[0];
  assert.match(line, /^\[Adviser\] \/stop a x+…$/u);
  assert.ok(line.length < 256);
});

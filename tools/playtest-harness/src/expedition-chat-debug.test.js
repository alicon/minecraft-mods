const assert = require('node:assert/strict');
const test = require('node:test');

test('campaign chat reserves space for recent milestones and character lines', async () => {
  const { latestDebugMessages } = await import('./expedition-chat-debug.mjs');
  const now = Date.parse('2026-12-02T20:00:00Z');
  const log = [
    '[2026-12-02T19:57:59Z] Companion | Old update',
    '[2026-12-02T19:59:32Z] Decision | Campaign coach chose gather food.',
    '[2026-12-02T19:59:34Z] Fortress | Scanning for food.',
    '[2026-12-02T19:59:54Z] Vision | Birch again.',
    '[2026-12-02T19:59:54Z] Milestone | Found the stronghold.',
  ];
  assert.deepEqual(latestDebugMessages(log, now), [['Milestone', '[Milestone] Found the stronghold.']]);
});

test('notable dialogue stays plain text and fits within the native chat limit', async () => {
  const { latestDebugMessages } = await import('./expedition-chat-debug.mjs');
  const now = Date.parse('2026-12-02T20:00:00Z');
  const [, line] = latestDebugMessages([
    `[2026-12-02T19:59:50Z] Avatar | /stop \u001f§a ${'x'.repeat(260)}`,
  ], now)[0];
  assert.match(line, /^\[Avatar\] \/stop a x+…$/u);
  assert.ok(line.length < 256);
});

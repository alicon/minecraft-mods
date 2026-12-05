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

test('ordinary quips and dojo reactions have separate cooldowns, without back-to-back repeats', async () => {
  const { createVoice } = await import('./expedition-chat-debug.mjs');
  const { captionFor } = await import('./expedition-narration.mjs');
  const start = Date.parse('2026-12-05T12:00:00Z');
  const select = createVoice(start, 1);
  const say = (elapsed, dojo = [], haveDog = false) => select({ now: start + elapsed, log: [], dojo, haveDog });
  const voiceEvent = elapsed => JSON.stringify({ at: new Date(start + elapsed), kind: 'fall', text: captionFor('fall', 1) });
  assert.equal(say(0).kind, 'start');
  assert.equal(say(8_000, [voiceEvent(6_000)]), null);
  const falling = say(12_000, [voiceEvent(6_000)]);
  assert.equal(falling.line, captionFor('fall', 1));
  const another = say(24_000, [voiceEvent(22_000)]);
  assert.notEqual(another.line, falling.line);
  assert.equal(say(25_000, [voiceEvent(22_000)]), null);
  const dog = say(130_000, [], true);
  assert.equal(dog.source, 'Mushroom');
  assert.equal(say(131_000, [], true), null);
});

test('the optional narrator sends one compact cue and rejects non-quips', async () => {
  const { generateQuip } = await import('./expedition-narration.mjs');
  const quip = await generateQuip('lava', 'configured-model', 'test-only', async (_, request) => {
    const body = JSON.parse(request.body);
    assert.equal(body.messages[1].content, 'Cue: lava.');
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'I have a very hot foot.' } }] }) };
  });
  assert.equal(quip, 'I have a very hot foot.');
  assert.equal(await generateQuip('lava', 'configured-model', 'test-only', async () => ({ ok: false })), null);
});

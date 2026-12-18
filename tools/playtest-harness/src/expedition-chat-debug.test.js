const assert = require('node:assert/strict');
const test = require('node:test');
const { execFile } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');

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

test('lava sensed nearby is not a lava mishap', async () => {
  const { latestCue } = await import('./expedition-narration.mjs');
  const now = Date.parse('2026-12-14T23:01:48Z');
  const cue = body => latestCue([`[2026-12-14T23:01:46.267Z] ${body}`], now, 90_000)?.kind;
  assert.equal(cue('Objective | Cave expedition Y=-37 · 0 diamonds · 0 redstone · lava nearby'), undefined);
  assert.equal(cue('Objective | Scout for natural lava pools in daylight before searching for distant ruins.'), undefined);
  assert.equal(cue('Failure | The player tried to swim in lava'), 'lava');
  assert.equal(cue('Failure | Took lava damage beside the portal'), 'lava');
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

test('staged startup publishes the avatar thought locally and only sends diagnostic chat', async t => {
  const report = await mkdtemp(join(tmpdir(), 'expedition-survival.'));
  t.after(() => rm(report, { recursive: true, force: true }));
  const messages = [];
  const server = createServer(async (request, response) => {
    let bytes = '';
    for await (const chunk of request) bytes += chunk;
    const body = JSON.parse(bytes);
    if (body.method === 'tools/call') {
      messages.push(body.params.arguments.message);
      await writeFile(join(report, 'status'), 'finished');
    }
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ result: { structuredContent: { sent: true, command: false } } }));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const port = server.address().port;
  const config = join(report, 'bridge.json');
  await Promise.all([
    writeFile(config, JSON.stringify({ bindAddress: '127.0.0.1', allowCommands: false, authToken: 'test', port })),
    writeFile(join(report, 'campaign-launch'), 'mode=staged\nstage=feeding\nchat_debug=1\n'),
    writeFile(join(report, 'controller-owner'), 'test-launcher'),
    writeFile(join(report, 'status'), 'ready'),
    writeFile(join(report, 'playtest.log'), `[${new Date().toISOString()}] Status | Local diagnostic.\n`),
    writeFile(join(report, 'game.log'), `MCP server listening on http://127.0.0.1:${port}/mcp (test)\n${'worldgen\n'.repeat(17500)}Starting integrated minecraft server\n`),
  ]);
  await promisify(execFile)(process.execPath, [join(__dirname, 'expedition-chat-debug.mjs'), report, config], { timeout: 15_000 });
  const record = JSON.parse(await readFile(join(report, 'narration.jsonl'), 'utf8'));
  assert.deepEqual(messages, ['[Rules] Local diagnostic.']);
  assert.match(record.line, /^\[Avatar\] .+/);
  assert.equal(record.delivered, false);
});

test('a fresh notice survives crafting updates within the same chat poll', async () => {
  const { latestDebugMessages } = await import('./expedition-chat-debug.mjs');
  const now = Date.parse('2026-12-18T10:30:24Z');
  const relay = latestDebugMessages([
    '[2026-12-18T10:30:22Z] Notice | Three tries against this oak log.',
    '[2026-12-18T10:30:23Z] Action | Crafted 4 × oak planks.',
  ], [], now);
  assert.deepEqual(relay[0], ['Notice','[Rules] Three tries against this oak log.']);
});

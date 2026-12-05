const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');

const epoch = Date.parse('2026-12-05T12:30:00Z');
const hit = 'blocked by minecraft:oak_log at -17,64,102 (feet); break it or go around';
const walk = (ms, reason = hit) => ({
  at: new Date(epoch + ms).toISOString(), action: 'go_to', ok: true,
  observation: { arrived: false, reason },
});

test('one repeated-block notice comes from three blocked attempts within 30 seconds', async () => {
  const { noticeRepeatedBlock } = await import('./expedition-noticing.mjs');
  const detect = noticeRepeatedBlock();
  assert.equal(detect(walk(0)), undefined);
  assert.equal(detect({ ...walk(200), action: 'observe' }), undefined);
  assert.equal(detect(walk(250)), undefined);
  assert.equal(detect({ ...walk(430), ok: false }), undefined);
  assert.deepEqual(detect(walk(500, 'stuck 2.3 blocks away: ' + hit)), {
    at: walk(500).at, action: 'noticed', kind: 'repeated_block', source: 'actions',
    count: 3, duration_ms: 500, block: 'minecraft:oak_log', position: { x: -17, y: 64, z: 102 }, stuck: true,
  });
  assert.equal(detect(walk(1000)), undefined);
  detect({ ...walk(1_100), observation: { arrived: true } });
  assert.equal(detect(walk(1_300)), undefined);
  assert.equal(detect(walk(1_600)), undefined);
  assert.ok(detect(walk(1_700)));
});

test('different obstacles and widely separated attempts do not count as one episode', async () => {
  const { noticeRepeatedBlock } = await import('./expedition-noticing.mjs');
  const detect = noticeRepeatedBlock();
  assert.equal(detect(walk(0)), undefined);
  assert.equal(detect(walk(500, hit.replace('-17', '-18'))), undefined);
  assert.equal(detect(walk(10_000)), undefined);
  assert.equal(detect(walk(29_999)), undefined);
  assert.equal(detect(walk(40_001)), undefined);
  assert.equal(detect(walk(40_500)).count, 3);
});

test('only fresh typed notices produce quips, using validated facts and unused lines', async () => {
  const { latestNotice, noticeQuip } = await import('./expedition-noticing.mjs');
  const at = new Date(epoch).toISOString();
  const seen = new Set();
  const row = { at, action: 'noticed', kind: 'repeated_block', count: 3, block: 'minecraft:oak_log',
    position: { x: -17, y: 64, z: 102 }, arbitrary: 'a raw log field' };
  const raw = JSON.stringify(row);
  assert.equal(latestNotice([raw], epoch, 1000, new Set([`${at}/repeated_block`])), undefined);
  assert.equal(latestNotice([raw], epoch + 1001, 1000, seen), undefined);
  assert.equal(latestNotice(['I keep walking into a log', JSON.stringify({ ...row, kind: 'something_else' })],
    epoch, 1000, seen), undefined);
  const notice = latestNotice([raw], epoch, 1000, seen);
  assert.equal(notice.block, 'oak log');

  const first = 'I tried walking through that oak log again. Still solid.';
  const voice = { model: 'test-narrator', key: 'test-key', fetcher: async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.deepEqual(JSON.parse(JSON.parse(options.body).messages[1].content),
      { behavior: 'repeated_block', block: 'oak log', observations: 3 });
    return { ok: true, json: async () => ({ choices: [{ message: { content: first } }] }) };
  }};
  assert.deepEqual(await noticeQuip(notice, seen, voice), { line: first, provider: voice.model });
  seen.add(first);
  for (let index = 0; index < 2; index++) {
    const quip = await noticeQuip(notice, seen, voice);
    assert.equal(quip.provider, 'template');
    assert.match(quip.line, /oak log/);
    assert.ok(!seen.has(quip.line));
    seen.add(quip.line);
  }
  assert.equal(await noticeQuip(notice, seen, voice), undefined);
  assert.equal((await noticeQuip(notice, new Set(), { ...voice, fetcher: async () => {
    throw new Error('provider unavailable');
  } })).provider, 'template');
});

test('the running chat relay delivers the noticed line and archives it for live views', { timeout: 20_000 }, async t => {
  const report = await mkdtemp(join(tmpdir(), 'expedition-survival.'));
  const { noticeRepeatedBlock } = await import('./expedition-noticing.mjs');
  const received = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (rpc.method === 'tools/call') received.push(rpc.params.arguments.message);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { sent: true } } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let child;
  t.after(async () => {
    child?.kill();
    server.close();
    await rm(report, { force: true, recursive: true });
  });

  const { port } = server.address();
  const configPath = join(report, 'mcagent.json');
  const detect = noticeRepeatedBlock();
  const attempts = [2_000, 1_000, 100].map(back => ({ ...walk(0), at: new Date(Date.now() - back).toISOString() }));
  const events = attempts.map(detect).filter(Boolean);
  const entry = event => JSON.stringify(event) + '\n';
  await Promise.all([
    writeFile(configPath, JSON.stringify({ bindAddress: '127.0.0.1', allowCommands: false, port, authToken: 'test' })),
    writeFile(join(report, 'controller-owner'), 'test'),
    writeFile(join(report, 'campaign-launch'), 'mode=staged\n'),
    writeFile(join(report, 'status'), 'ready'),
    writeFile(join(report, 'game.log'), `MCP server listening on http://127.0.0.1:${port}/mcp (test)\n`
      + 'x'.repeat(85_000) + '\nStarting integrated minecraft server\n'),
    writeFile(join(report, 'actions.jsonl'), [...attempts, ...events, { ...events[0], source: 'vision', block: 'minecraft:birch_log' }]
      .map(entry).join('')),
    writeFile(join(report, 'playtest.log'), `[${events[0].at}] Vision | Watching a birch\n`),
  ]);

  child = spawn(process.execPath, [join(__dirname, 'expedition-chat-debug.mjs'), report, configPath], {
    env: { ...process.env, OPENROUTER_API_KEY: '' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const exit = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  let archive = '';
  for (let tries = 0; tries < 100 && !archive && child.exitCode === null; tries++) {
    await sleep(100);
    archive = await readFile(join(report, 'narration.jsonl'), 'utf8').catch(() => '');
  }
  assert.ok(archive, stderr);
  const row = JSON.parse(archive);
  assert.equal(row.kind, 'repeated_block');
  assert.equal(row.provider, 'template');
  assert.equal(received.length, 1);
  assert.match(received[0], /^\[Avatar\].+oak log/);
  assert.equal(row.line, received[0]);
  await writeFile(join(report, 'status'), 'finished');
  assert.equal((await exit)[0], 0);
});

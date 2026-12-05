import assert from 'node:assert/strict';
import { appendFile, open, readFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { latestNotice, noticeQuip } from './expedition-noticing.mjs';

const historyBytes = 32_768;
const recentMillis = 90_000;
const intervalMillis = 6_000;
const avatarInterval = 42_000;
const rulesEvents = new Set(['Objective', 'Run', 'Decision', 'Action', 'Result', 'Fortress', 'Status', 'Scouting']);

async function tail(path, limit = historyBytes) {
  const file = await open(path, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, limit));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, size - bytes.length);
    const lines = bytes.toString('utf8', 0, bytesRead).split('\n');
    if (size > bytes.length) lines.shift();
    lines.pop(); // Only relay complete log entries.
    return lines;
  } finally {
    await file.close();
  }
}

function chatLine(source, message) {
  const plain = message.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim();
  const max = 240 - source.length;
  return `[${source}] ${plain.length > max ? plain.slice(0, max - 1).trimEnd() + '…' : plain}`;
}

export function latestDebugMessages(log, reviews, now) {
  const messages = new Map();
  const recent = timestamp => {
    const age = now - Date.parse(timestamp);
    return age >= 0 && age < recentMillis;
  };
  for (const line of log) {
    const match = /^\[([^\]]+)\] (\w+) \| (.+)$/.exec(line);
    if (!match || !recent(match[1])) continue;
    const [, , kind, body] = match;
    if (kind === 'Vision') messages.set('Vision', chatLine('Avatar', body));
    if (['Avatar', 'Companion', 'Design'].includes(kind)) messages.set(kind, chatLine(kind, body));
    if (kind === 'Decision' && body.startsWith('Campaign coach chose ')) {
      messages.set('Adviser', chatLine('Adviser', body.replace('Campaign coach chose ', '')));
    } else if (rulesEvents.has(kind)) {
      messages.set('Rules', chatLine('Rules', body));
    }
  }
  for (const line of reviews) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.event !== 'outcome' || !recent(row.at) || typeof row.goal !== 'string' || typeof row.result !== 'string') continue;
    const evidence = row.evidence ?? {};
    const details = [
      Number.isFinite(evidence.healthNow) ? `health ${Math.round(evidence.healthNow)}/20` : null,
      Number.isFinite(evidence.foodNow) ? `food ${evidence.foodNow}/20` : null,
      Number.isFinite(evidence.to) ? `${evidence.to} blocks from bed` : null,
    ].filter(Boolean).join(', ');
    messages.set('Watchdog', chatLine('Watchdog', `${row.goal.replaceAll('-', ' ')} → ${row.result.replaceAll('-', ' ')}${details ? ` (${details})` : ''}.`));
  }
  if (messages.has('Vision')) messages.set('Avatar', messages.get('Vision'));
  return ['Avatar', 'Companion', 'Design', 'Adviser', 'Watchdog', 'Rules'].flatMap(source => messages.has(source) ? [[source, messages.get(source)]] : []);
}

async function connect(configPath, gameLog) {
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  assert.ok(config.bindAddress === '127.0.0.1' && config.allowCommands === false && config.authToken
    && Number.isInteger(config.port) && config.port >= 1024 && config.port <= 65535, 'Expected the local Survival bridge');
  const url = `http://127.0.0.1:${config.port}/mcp`;
  const startup = await open(gameLog, 'r');
  try {
    const { size } = await startup.stat();
    const window = Math.min(size, 131_072);
    const buffer = Buffer.alloc(window);
    const logs = [];
    for (const offset of new Set([0, size - window])) {
      const { bytesRead } = await startup.read(buffer, 0, window, offset);
      logs.push(buffer.toString('utf8', 0, bytesRead));
    }
    const has = marker => logs.some(log => log.includes(marker));
    assert.ok(has(`MCP server listening on ${url} (`)
      && has('Starting integrated minecraft server'), 'Expected the expedition single-player world on this bridge');
  } finally {
    await startup.close();
  }
  const headers = { Authorization: `Bearer ${config.authToken}`, 'Content-Type': 'application/json' };
  let id = 0;
  async function rpc(method, params) {
    const response = await fetch(url, {
      method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(5_000),
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    if (!response.ok) throw new Error(`Chat bridge returned HTTP ${response.status}`);
    const session = response.headers.get('Mcp-Session-Id');
    if (session) headers['Mcp-Session-Id'] = session;
    const reply = await response.json();
    if (reply.error || reply.result?.isError) throw new Error('Local chat bridge rejected the request');
    return reply.result;
  }
  await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'expedition-chat-debug', version: '1' },
  });
  return async message => {
    const result = await rpc('tools/call', { name: 'chat', arguments: { message } });
    const receipt = result?.structuredContent ?? JSON.parse(result.content[0].text);
    assert.ok(receipt.sent && !receipt.command, 'Expected a local debug chat receipt');
  };
}

async function run(report, configPath) {
  assert.ok(report && isAbsolute(report) && basename(report).startsWith('expedition-survival.'), 'Expected an expedition report');
  const ownerPath = join(report, 'controller-owner');
  const owner = await readFile(ownerPath, 'utf8');
  assert.ok(owner.length);
  const launch = await readFile(join(report, 'campaign-launch'), 'utf8');
  assert.match(launch, /^mode=(assisted|fresh|restore|staged)\r?\n/m);
  const active = async () => ['ready', 'held'].includes((await readFile(join(report, 'status'), 'utf8')).trim())
    && await readFile(ownerPath, 'utf8') === owner;
  for (let attempt = 0; attempt < 30 && !await active(); attempt++) {
    const state = (await readFile(join(report, 'status'), 'utf8')).trim();
    if (['failed', 'finished', 'victory'].includes(state)) return;
    await setTimeout(1000);
  }
  if (!await active()) return;
  const send = await connect(configPath, join(report, 'game.log'));
  const sent = new Map();
  const narrationPath = join(report, 'narration.jsonl');
  const handledNotices = new Set();
  const spoken = new Set();
  const avatarPrefix = '[Avatar] ';
  let welcome = true;
  let lastAvatarAt = 0;
  const voice = { model: process.env.MUSHROOM_EXPEDITION_NARRATOR_MODEL || 'openai/gpt-4o-mini',
    key: process.env.OPENROUTER_API_KEY };
  const history = await readFile(narrationPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  for (const line of history.split('\n')) {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row?.source !== 'Avatar' || typeof row.line !== 'string') continue;
    if (typeof row.notice === 'string') handledNotices.add(row.notice);
    spoken.add(row.line.slice(avatarPrefix.length));
    const at = Date.parse(row.at);
    if (at >= lastAvatarAt && at <= Date.now()) {
      lastAvatarAt = at;
      sent.set('Avatar', row.line);
    }
  }
  while (await active()) {
    const now = Date.now();
    const avatarDue = now - lastAvatarAt >= avatarInterval;
    const [log, reviews, actions] = await Promise.all([
      tail(join(report, 'playtest.log')), tail(join(report, 'expedition-review-decisions.jsonl')),
      !welcome && avatarDue ? tail(join(report, 'actions.jsonl'), 262_144) : [],
    ]);
    const relay = latestDebugMessages(log, reviews, now);
    // Give a fresh behavior notice the next Avatar turn.
    const avatar = relay.find(([source, line]) => source === 'Avatar' && !spoken.has(line.slice(avatarPrefix.length)));
    const notice = avatar ? null : latestNotice(actions, now, recentMillis, handledNotices);
    const quip = notice ? await noticeQuip(notice, spoken, voice) : null;
    if (notice) handledNotices.add(notice.id);
    const message = welcome ? ['QA', `[QA] ${basename(report)}. Press T for the debug chat history.`]
      : quip ? ['Avatar', chatLine('Avatar', quip.line)]
        : relay.find(([source, line]) => (source !== 'Avatar' || avatarDue && !spoken.has(line.slice(avatarPrefix.length)))
          && sent.get(source) !== line);
    if (message) {
      const [source, line] = message;
      if (!await active()) break;
      // Record the attempt before I/O so a delayed receipt cannot cause duplicate chat.
      sent.set(source, line);
      welcome = false;
      if (source === 'Avatar') {
        lastAvatarAt = now;
        spoken.add(line.slice(avatarPrefix.length));
      }
      try {
        await send(line);
        if (source === 'Avatar' || source === 'Companion') {
          await appendFile(narrationPath, JSON.stringify({ at: new Date(now).toISOString(), source, line,
            ...(quip && { notice: notice.id, kind: notice.kind, provider: quip.provider }) }) + '\n');
        }
      } catch (error) {
        console.error(`[expedition chat] ${error.message}`);
      }
    }
    await setTimeout(intervalMillis);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , report, config = 'mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json'] = process.argv;
  await run(report, config);
}

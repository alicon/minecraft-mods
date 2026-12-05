import assert from 'node:assert/strict';
import { appendFile, open, readFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { captionFor, generateQuip, latestCue, recentDojoVoice } from './expedition-narration.mjs';

const historyBytes = 32_768;
const recentMillis = 90_000;
const intervalMillis = 3_000;
const avatarInterval = 42_000;
const reactionInterval = 12_000;
const companionInterval = 128_000;
const debugInterval = 18_000;
const rulesEvents = new Set(['Objective', 'Run', 'Decision', 'Action', 'Result', 'Fortress', 'Status', 'Scouting']);
const reactions = new Set(['creeper', 'blast', 'fall', 'lava', 'setback', 'record', 'belt']);

async function tail(path) {
  const file = await open(path, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(size, historyBytes));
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
  const seed = process.env.MUSHROOM_EXPEDITION_SEED;
  if (process.env.MUSHROOM_EXPEDITION_PRIVATE_RUN === '1' && /^[+-]?\d+$/.test(seed ?? '')) {
    message = seed.length >= 7 ? message.replaceAll(seed, 'held-out')
      : message.replace(new RegExp(`(seed(?: label)?[ :=#]+)${seed.replace('+', '\\+')}(?!\\d)`, 'gi'), '$1held-out');
  }
  const plain = message.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim();
  const max = 240 - source.length;
  return `[${source}] ${plain.length > max ? plain.slice(0, max - 1).trimEnd() + '…' : plain}`;
}

export function createVoice(now, firstIndex = Math.floor(now / 1000) % 4) {
  let index = firstIndex;
  let lastAt = 0;
  let lastDogAt = now;
  let lastEventAt = 0;
  let lastLine;
  let lastAvatar;
  return ({ log, dojo, now, explicit, haveDog }) => {
    const entries = recentDojoVoice(dojo, now, recentMillis);
    const natural = latestCue(log, now, recentMillis);
    const event = [...entries, ...(natural ? [natural] : [])].filter(item => item.at > lastEventAt)
      .sort((left, right) => right.at - left.at);
    const urgent = event.find(item => reactions.has(item.kind) && now - item.at < avatarInterval);
    const due = now - lastAt >= avatarInterval;
    if (!due && (now - lastAt < reactionInterval || !urgent)) return null;
    const dogDue = due && !urgent && haveDog && now - lastDogAt >= companionInterval;
    const next = urgent ?? event[0];
    const kind = dogDue ? 'bark' : next?.kind ?? (lastAt ? 'progress' : 'start');
    const source = dogDue ? 'Mushroom' : 'Avatar';
    let line = (dogDue ? null : next?.text || (due && !urgent ? explicit?.replace(/^\[Avatar\] /, '') : null)) || captionFor(kind, index++);
    while (line === lastLine || source === 'Avatar' && line === lastAvatar) line = captionFor(kind, index++);
    lastLine = line;
    lastAt = now;
    if (dogDue) lastDogAt = now;
    else {
      lastAvatar = line;
      if (next) lastEventAt = Math.max(lastEventAt, next.at);
    }
    return { source, line, kind, mayGenerate: due && !dogDue && !urgent && !next?.text && !explicit };
  };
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
  return ['Avatar', 'Companion', 'Design', 'Adviser', 'Watchdog', 'Rules'].flatMap(source => messages.has(source) ? [[source, messages.get(source)]] : []);
}

async function connect(configPath, gameLog) {
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  assert.ok(config.bindAddress === '127.0.0.1' && config.allowCommands === false && config.authToken
    && Number.isInteger(config.port) && config.port >= 1024 && config.port <= 65535, 'Expected the local Survival bridge');
  const url = `http://127.0.0.1:${config.port}/mcp`;
  const startup = await open(gameLog, 'r');
  try {
    const bound = 128 * 1024;
    const { size } = await startup.stat();
    const readAt = async position => {
      const buffer = Buffer.alloc(Math.min(size - position, bound));
      const { bytesRead } = await startup.read(buffer, 0, buffer.length, position);
      return buffer.toString('utf8', 0, bytesRead);
    };
    const first = await readAt(0);
    const world = 'Starting integrated minecraft server';
    assert.ok(first.includes(`MCP server listening on ${url} (`)
      && (first.includes(world) || size > bound && (await readAt(Math.max(0, size - bound))).includes(world)),
    'Expected the expedition single-player world on this bridge');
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
  const active = async () => ['ready', 'held', 'resuming'].includes((await readFile(join(report, 'status'), 'utf8')).trim())
    && await readFile(ownerPath, 'utf8') === owner;
  for (let attempt = 0; attempt < 30 && !await active(); attempt++) {
    const state = (await readFile(join(report, 'status'), 'utf8')).trim();
    if (['failed', 'finished', 'victory'].includes(state)) return;
    await setTimeout(1000);
  }
  if (!await active()) return;
  let send;
  for (let attempt = 0; attempt < 12 && await active(); attempt++) {
    try {
      send = await connect(configPath, join(report, 'game.log'));
      break;
    } catch (error) {
      if (attempt === 11) console.error(`[expedition chat] ${error.message}`);
      await setTimeout(500);
    }
  }
  if (!send) return;
  const sent = new Map();
  const voice = createVoice(Date.now());
  const model = process.env.MUSHROOM_EXPEDITION_NARRATOR_MODEL;
  const key = process.env.OPENROUTER_API_KEY;
  let lastAnyAt = 0;
  let lastAvatar;
  while (await active()) {
    const [log, reviews, dojo] = await Promise.all([
      tail(join(report, 'playtest.log')), tail(join(report, 'expedition-review-decisions.jsonl')),
      tail(join(report, 'dojo-voice.jsonl')),
    ]);
    const now = Date.now();
    const relay = latestDebugMessages(log, reviews, now);
    const explicit = relay.find(([source, line]) => source === 'Avatar' && sent.get(source) !== line)?.[1];
    const narration = voice({ log, dojo, now, explicit,
      haveDog: log.some(line => /\] (?:Companion|Decision|Objective|Result) \| .*\b(?:Mushroom|dog)\b/i.test(line)) });
    if (narration?.mayGenerate && model && key) {
      const quip = await generateQuip(narration.kind, model, key).catch(() => null);
      if (quip && quip !== lastAvatar) narration.line = quip;
    }
    const message = narration ? [narration.source, chatLine(narration.source, narration.line)]
      : now - lastAnyAt >= debugInterval && relay.find(([source, line]) => source !== 'Avatar' && sent.get(source) !== line);
    if (message) {
      const [source, line] = message;
      if (!await active()) break;
      // Record the attempt before I/O so a delayed receipt cannot cause duplicate chat.
      sent.set(source, line);
      if (narration?.source === 'Avatar' && explicit) sent.set('Avatar', explicit);
      lastAnyAt = now;
      if (source === 'Avatar') lastAvatar = narration.line;
      let delivered = false;
      try {
        await send(line);
        delivered = true;
      } catch (error) {
        console.error(`[expedition chat] ${error.message}`);
      }
      if (narration || source === 'Companion') {
        await appendFile(join(report, 'narration.jsonl'), JSON.stringify({ at: new Date(now).toISOString(), source, line, delivered }) + '\n');
      }
    }
    await setTimeout(intervalMillis);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , report, config = 'mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json'] = process.argv;
  await run(report, config);
}

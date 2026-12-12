import { createHash } from 'node:crypto';
import { appendFile, open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const running = new Set(['ready', 'held', 'resuming']);
const starting = new Set(['defense-config', 'starting']);
const benchmarkReport = /^expedition-survival\.(?:[A-Za-z0-9]{6,32}|win-[0-9]{8}-[0-9]{6}-[a-f0-9]{8})$/;
const dropped = new Set(['rules-only', 'expired', 'unsuitable-at-boundary', 'no-safe-task-boundary']);
const playerActions = new Set(['go_to', 'move', 'interact_block', 'break_block', 'use_item', 'attack', 'craft']);
import { dojoIdentity } from './dojo-identity.mjs';

const waits = {
  shelter: 'Waiting under cover', daylight: 'Waiting for daylight', healing: 'Recovering health',
  companion: 'Waiting for Mushroom', 'before-bed': 'Waiting for bedtime',
  cooking: 'Cooking food', charcoal: 'Making charcoal', smelting: 'Smelting ore',
};

function waitLabel(activity, timeOfDay) {
  const label = waits[activity];
  if (!Number.isFinite(timeOfDay)) return label;
  const minutes = Math.floor((timeOfDay + 6000) % 24000 * 60 / 1000);
  const clock = [Math.floor(minutes / 60), minutes % 60].map(part => String(part).padStart(2, '0')).join(':');
  return `${label} · ${clock} in game`;
}

const dojoGoals = {
  walk: 'Reach the drill target',
  log: 'Collect a log',
  'reach-log': 'Reach the log',
  survive: 'Survive the drill',
  parkour: 'Run the parkour course',
};
const dogType = 'mushroom_yorkie:mushroom_yorkie';

function plain(value) {
  return value.replace(/[\p{Cc}\p{Cf}§]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
}

async function tail(path, limit) {
  const file = await open(path, 'r').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - limit);
    const bytes = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, start);
    return bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '').split(/\r?\n/)
      .slice(start > 0 ? 1 : 0, -1);
  } finally {
    await file.close();
  }
}

function records(lines) {
  return lines.flatMap(line => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === 'object' ? [value] : [];
    } catch {
      return [];
    }
  });
}

function caption(narration, now, clean = plain) {
  if (!['Avatar', 'Mushroom', 'Companion'].includes(narration?.source) || typeof narration.line !== 'string') return null;
  const line = clean(narration.line.replace(/^\[(?:Avatar|Mushroom|Companion)\]\s*/, ''));
  if (!line) return null;
  const compact = line.length <= 96 ? line : `${line.slice(0, 95).replace(/\s+\S*$/, '')}…`;
  const started = Date.parse(narration.at);
  const expiresAt = started + Math.max(6000, Math.min(10000, 2500 + compact.split(' ').length * 450));
  return now >= started && now < expiresAt
    ? { at: narration.at, expiresAt, source: narration.source, line: compact } : null;
}

export function selectNarration(watched, fallback, now) {
  if (caption(watched, now)) return watched;
  const lastWatch = Date.parse(watched?.at);
  // Leave a gap after an observation instead of replacing it with an older canned line.
  if (now >= lastWatch && now - lastWatch < 27_000) return null;
  return fallback;
}

function describeCompanion(sample, cave) {
  const elsewhere = sample.sameDimension === false;
  const waiting = cave && !elsewhere && sample.sitting === true;
  const blocks = !waiting && !elsewhere && Number.isFinite(sample.distance) ? Math.round(sample.distance) : null;
  const distance = elsewhere ? ', in another dimension' : waiting ? ', waiting at entrance'
    : blocks === null ? '' : `, ${blocks} ${blocks === 1 ? 'block' : 'blocks'} away`;
  const recentlyHurt = sample.recentlyHurt === true;
  return {
    dog: `${Number(sample.health.toFixed(1))} HP${distance}${recentlyHurt ? ', recently hurt' : ''}`,
    mushroom: { health: sample.health, distance: blocks, recentlyHurt,
      ...(waiting ? { sitting: true } : {}), ...(elsewhere ? { sameDimension: false } : {}) },
  };
}

const companionStates = { pending: 'adoption pending', unavailable: 'location unavailable', dead: 'died' };

// The watcher's cortisol (cortisol.json): shown on the driver line when it matters, so you can see why the
// slow brain was called in or why he is fighting or running.
export function stressLabel(stress, now = Date.now()) {
  if (!stress || typeof stress.level !== 'number' || !(now - Date.parse(stress.at) <= 20_000)) return '';
  const mode = { danger: 'danger', alert: 'alert' }[stress.mode];
  if (stress.level < 0.3 && !mode) return '';
  const why = Array.isArray(stress.why) && typeof stress.why[0] === 'string' ? stress.why[0] : '';
  return [`stress ${stress.level.toFixed(1)}${why ? ` (${why})` : ''}`, mode].filter(Boolean).join(' · ');
}

export function project(log, actions, reviews, previous = {}, run = {}, dojo = null, narration = null,
  now = Date.now(), nativeCompanion = null, stress = null) {
  const { privateSeed, ...identity } = run;
  const clean = value => {
    if (privateSeed && /^[+-]?\d+$/.test(privateSeed)) {
      const seed = privateSeed.replace('+', '\\+').replace('-', '\\-');
      const pattern = seed.length >= 7 ? new RegExp(seed, 'g')
        : new RegExp(`(seed(?: label)?[ :=#]+)${seed}(?!\\d)`, 'gi');
      value = value.replace(pattern, match => seed.length >= 7 ? 'held-out' : match.slice(0, -privateSeed.length) + 'held-out');
    }
    return plain(value);
  };
  let { objective, acted, discarded, dog, companion, decision, decisionAt, advice, progress, player, mushroom, driver, wheel } = previous;
  driver ??= identity.driver ?? 'Rules';
  const cave = ['cave-expedition', 'creative-cave-expedition', 'creative-ravine-expedition'].includes(identity.stage);
  for (const line of log) {
    const found = /^\[([^\]]+)\] (Objective|Decision|Scouting|Progress) \| (.+)$/.exec(line);
    if (!found) continue;
    const [, at, kind, value] = found;
    if (kind === 'Objective') {
      // RQzFPX: the watcher kept chopping timber after the objective switched to a bed.
      if (clean(value) !== objective) progress = null;
      objective = clean(value);
      decision = undefined;
      decisionAt = at;
    }
    if (kind === 'Decision' || kind === 'Scouting') {
      decision = clean(value);
      decisionAt = at;
    }
    if (kind === 'Progress') progress = clean(value);
  }
  let waiting, timeOfDay;
  for (const row of records(actions)) {
    if (identity.stage === 'dojo' && row.action === 'dojo_say' && typeof row.text === 'string') {
      decision = clean(row.text);
      decisionAt = row.at;
    }
    if (identity.stage === 'dojo' && row.action === 'dojo_try' && Number.isInteger(row.try)) {
      progress = `Try ${row.try} scored`;
    }
    // Whoever holds the controls: the live watcher (Avatar) while it has the wheel, else Baritone or Rules.
    if (row.action === 'watcher_wheel' && row.state === 'yielded' || row.action === 'watcher_drive') {
      driver = 'Avatar driving';
      wheel = clean(String(row.intent ?? '')) || wheel || 'its own idea';
    } else if (row.action === 'watcher_wheel' && row.state === 'resumed' || row.action === 'watcher_hand_back') {
      driver = 'Rules';
      wheel = undefined;
    } else if (driver !== 'Avatar driving') {
      if (row.action === 'path-started' && row.status?.state === 'pathing') driver = 'Baritone';
      if (row.action === 'path-started' && row.status?.state !== 'pathing'
          || ['path-interrupted', 'path-terminal', 'path-released'].includes(row.action)
          || row.ok && playerActions.has(row.action)) driver = 'Rules';
    }
    if (row.action === 'controller_restored_save' && typeof row.dog === 'string') companion = row.dog;
    if (row.ok && playerActions.has(row.action)) {
      acted = row.action.replaceAll('_', ' ');
      waiting = undefined;
    }
    // QPnnrX: a throttled scouting message outlasted a whole night in the dugout.
    if (row.action === 'stationary_activity' && row.ok && Object.hasOwn(waits, row.activity)
        && (!decisionAt || row.at >= decisionAt) && now - Date.parse(row.at) <= 15_000) waiting = row;
    const actor = row.observation?.player ?? row.observation;
    if (actor?.dimension) timeOfDay = actor.dimension === 'minecraft:overworld' ? actor.timeOfDay : undefined;
    if (Number.isFinite(actor?.health) && Number.isFinite(actor?.food)) {
      player = { health: actor.health, maxHealth: Number.isFinite(actor.maxHealth) ? actor.maxHealth : 20, food: actor.food };
    }
    const sightings = row.observation?.entities;
    if (!Array.isArray(sightings)) continue;
    const nearby = sightings.find(entity => entity?.type === dogType && (!companion || entity.uuid === companion));
    if (!nearby || !Number.isFinite(nearby.health)) continue;
    ({ dog, mushroom } = describeCompanion(nearby, cave));
  }
  if (nativeCompanion?.status === 'present' && Number.isFinite(nativeCompanion.health)) {
    ({ dog, mushroom } = describeCompanion(nativeCompanion, cave));
  } else if (Object.hasOwn(companionStates, nativeCompanion?.status)) {
    dog = companionStates[nativeCompanion.status];
    mushroom = { status: nativeCompanion.status };
  }
  for (const row of records(reviews)) {
    if (typeof row.goal !== 'string') continue;
    const goal = clean(row.goal.replaceAll('-', ' '));
    if (row.event === 'attempted') acted = goal;
    if (row.event !== 'outcome' || typeof row.result !== 'string') continue;
    const result = clean(row.result.replaceAll('-', ' '));
    const wasDropped = dropped.has(row.result) || row.evidence?.attempted === false;
    if (wasDropped) discarded = `${goal} (${result})`;
    if (row.evidence?.attempted === true) acted = `${goal} (${result})`;
    if (wasDropped || row.evidence?.attempted === true) {
      advice = { goal, reason: result, status: wasDropped ? 'dropped' : 'acted', at: row.at };
    }
  }
  const current = waiting ? waitLabel(waiting.activity, timeOfDay) : decision;
  const since = waiting?.at ?? decisionAt;
  const thinking = advice && (!since || advice.at && advice.at >= since)
    ? `${advice.status === 'dropped' ? 'Dropped' : 'Acted on'} ${advice.goal}: ${advice.reason}`
    : current || (acted && `Acted on ${acted}`) || 'Awaiting a controller decision';
  const goal = dojo?.strategy ? clean(`Trying: ${dojo.strategy}`) : objective || dojoGoals[identity.drill] || 'Starting';
  const voice = caption(narration, now, clean);
  const voiced = voice?.line;
  const voiceLine = voiced ? `${voice.source === 'Avatar' ? 'Avatar' : 'Mushroom'} · ${voiced}` : null;
  const context = { ...identity, objective: goal, progress, decision: current, advice, thinking,
    acted, discarded, player, mushroom, driver, wheel,
    ...(voiced ? { narration: voice, thinking: voiced } : {}) };
  if (identity.stage === 'dojo' && dojo?.drill === identity.drill) {
    const recentRecord = dojo.award?.text && Date.now() - Date.parse(dojo.award.at) < 30_000;
    const title = clean(dojo.title);
    const strategy = clean(dojo.strategy || 'current strategy');
    const temperature = Number.isFinite(dojo.temperature)
      ? `${dojo.temperature >= 0.45 ? '🔥' : '❄️'} T=${dojo.temperature.toFixed(2)}` : 'Practice';
    const format = score => Number.isFinite(score) ? score.toFixed(1) : '–';
    const biome = clean((dojo.biome || 'assisted arena').replace('minecraft:', '').replaceAll('_', ' '));
    const lines = [
      `Dojo · ${identity.drill} · ${title} · ${dojo.belt} belt`,
      `Try ${dojo.try ?? '–'} · ${temperature} · ${dojo.scoring ? "last" : "score"} ${format(dojo.score)} / best ${format(dojo.best)}`,
      `Decision · Trying: ${strategy}`,
      recentRecord ? `${clean(dojo.award.text)} · ${biome}` : `${biome} · ${dojo.chain || 'fixed practice'}`,
      voiceLine,
    ].filter(Boolean).map(line => line.slice(0, 220));
    Object.assign(context, { dojo: { ...dojo, award: recentRecord ? dojo.award : null },
      thinking: [recentRecord && clean(dojo.award.text), voiced || `Trying: ${strategy}`].filter(Boolean).join(' · ') });
    return { objective, acted, discarded, dog, companion, decision, decisionAt, advice, progress, player, mushroom, driver, wheel, context, lines };
  }
  const fields = run.stage ? [
    [run.stage, [goal, progress].filter(Boolean).join(' · ')],
    ['Decision', thinking],
    ['Player', `${player ? `${player.health}/${player.maxHealth} HP · food ${player.food}/20` : 'vitals pending'} · Mushroom ${dog || 'unseen'}`],
    [driver, [driver === 'Avatar driving' ? wheel : [run.label, run.seedLabel].filter(Boolean).join(' · '),
      stressLabel(stress, now)].filter(Boolean).join(' · ')],
  ] : [['Objective', objective], ['Acted on', acted], ['Dropped', discarded], ['Mushroom last seen', dog]];
  const lines = fields.flatMap(([label, value]) => value ? [`${label} · ${value}`.slice(0, 220)] : []);
  if (voiceLine) lines.push(voiceLine);
  return { objective, acted, discarded, dog, companion, decision, decisionAt, advice, progress, player, mushroom, driver, wheel, context, lines };
}

// #880: Mushroom's wellbeing over time (health, distance from the player, hurt), one line per change.
// sweep.py scores it, so a run that leaves him hurt or behind is visible even when the stage passes.
export function wellbeingRow(mushroom, player, now) {
  if (!mushroom || !Number.isFinite(mushroom.health)) return null;
  return { at: new Date(now).toISOString(), health: mushroom.health,
    distance: Number.isFinite(mushroom.distance) ? mushroom.distance : null,
    hurt: Boolean(mushroom.recentlyHurt), playerHealth: Number.isFinite(player?.health) ? player.health : null };
}

async function publish(report, deadline = Infinity) {
  let current = {};
  let last = '';
  let lastContext = '';
  const seed = process.env.MUSHROOM_EXPEDITION_SEED;
  const anonymous = process.env.MUSHROOM_EXPEDITION_PRIVATE_RUN === '1';
  const segment = process.env.MUSHROOM_EXPEDITION_SEGMENT || process.env.MUSHROOM_EXPEDITION_STAGE;
  const stage = segment?.startsWith('dojo-') || process.env.MUSHROOM_EXPEDITION_STAGE === 'dojo' ? 'dojo' : segment;
  const reportLabel = basename(report).replace(/^expedition-survival\./, '');
  const run = {
    stage,
    ...(stage === 'dojo' && { drill: dojoIdentity(process.env).drill }),
    lane: process.env.MUSHROOM_EXPEDITION_LANE ?? ({ darwin: 'Mac', win32: 'Windows', linux: 'Linux' })[process.platform],
    label: anonymous ? `held-out-${createHash('sha256').update(reportLabel).digest('hex').slice(0, 8)}` : reportLabel,
    ...(anonymous ? { privateSeed: seed } : seed && { seedLabel: `seed ${seed}` }),
  };
  const output = join(report, 'debug-view.json');
  const pending = join(report, `debug-view-${process.pid}.tmp`);
  const context = join(report, 'thought-view.json');
  const pendingContext = join(report, `thought-view-${process.pid}.tmp`);
  let logsAt = 0;
  let streams = [[], [], []];
  let lastWellbeing = '';
  let wellbeingAt = 0;
  try {
    while (Date.now() < deadline) {
      const status = (await readFile(join(report, 'status'), 'utf8')).trim();
      if (status && !running.has(status) && !starting.has(status)) break;
      const now = Date.now();
      const [spoken, watched, companion, stress] = await Promise.all([
        tail(join(report, 'narration.jsonl'), 2048),
        tail(join(report, 'watcher-narration.jsonl'), 2048),
        readFile(join(report, 'companion-view.json'), 'utf8').then(JSON.parse).catch(() => null),
        readFile(join(report, 'cortisol.json'), 'utf8').then(JSON.parse).catch(() => null),
      ]);
      if (now - logsAt >= 6000) {
        streams = await Promise.all([
          tail(join(report, 'playtest.log'), 32_768),
          tail(join(report, 'actions.jsonl'), 65_536),
          tail(join(report, 'expedition-review-decisions.jsonl'), 32_768),
        ]);
        logsAt = now;
      }
      const dojo = stage === 'dojo'
        ? await readFile(join(report, 'dojo-watch.json'), 'utf8').then(JSON.parse).catch(() => null) : null;
      const voice = selectNarration(records(watched).at(-1), records(spoken).at(-1), now);
      current = project(...streams, current, run, dojo, voice, now, companion, stress);
      const wellbeing = wellbeingRow(current.mushroom, current.player, now);
      if (wellbeing) {
        const key = `${wellbeing.health}|${Math.round(wellbeing.distance ?? -1)}|${wellbeing.hurt}`;
        if (key !== lastWellbeing || now - wellbeingAt >= 30_000) {
          await appendFile(join(report, 'mushroom-wellbeing.jsonl'), JSON.stringify(wellbeing) + '\n', { mode: 0o600 });
          lastWellbeing = key;
          wellbeingAt = now;
        }
      }
      const thought = JSON.stringify(current.context);
      if (thought !== lastContext) {
        await writeFile(pendingContext, thought, { mode: 0o600 });
        try {
          await rename(pendingContext, context);
          lastContext = thought;
        } catch (error) {
          if (!['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
        }
      }
      const body = JSON.stringify(current.lines);
      if (body !== last) {
        await writeFile(pending, body, { mode: 0o600 });
        try {
          await rename(pending, output);
          last = body;
        } catch (error) {
          if (!['EACCES', 'EPERM', 'EBUSY'].includes(error.code)) throw error;
        }
      }
      await setTimeout(Math.min(1000, Math.max(0, deadline - Date.now())));
    }
  } finally {
    for (const path of [pending, pendingContext]) {
      await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}

async function publishBenchmark(root, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const entries = await readdir(root, { withFileTypes: true });
    const found = entries.find(entry => entry.isDirectory() && benchmarkReport.test(entry.name));
    if (found) {
      const report = join(root, found.name);
      const status = (await readFile(join(report, 'status'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      })).trim();
      if (running.has(status)) return publish(report, deadline);
      if (status && !starting.has(status)) return;
    }
    await setTimeout(1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--benchmark-root') {
    await publishBenchmark(process.argv[3], Number(process.argv[4]));
  } else {
    await publish(process.argv[2]);
  }
}

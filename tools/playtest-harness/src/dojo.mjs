// Skill dojo (#301) controller.
//
// fixed mode: runs one parameter set on consecutive arenas (a measurement).
// anneal mode: runs paired rounds for the simulated-annealing chains in dojo-anneal.mjs and keeps
// their state in MUSHROOM_DOJO_STATE, so a later client launch continues the same search.
//
// Env: MUSHROOM_EXPEDITION_STATUS (absolute), MUSHROOM_DOJO_DRILL (walk), MUSHROOM_DOJO_TRIES,
// MUSHROOM_DOJO_MODE (fixed | anneal), MUSHROOM_DOJO_PARAMS (JSON overrides, fixed mode),
// MUSHROOM_DOJO_LABEL, MUSHROOM_DOJO_STATE (absolute JSON path, anneal mode), MUSHROOM_DOJO_BATCH.
import assert from 'node:assert/strict';
import { appendFile, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { bridgeRequestTimeout } from './bridge-request-deadline.mjs';
import { createIdleMeter, sleepingExempt } from './idle-meter.mjs';
import { withSmoothLook } from './smooth-look.mjs';
import { discardFrames, keepTryClips, recordTry } from './dojo-clip.mjs';
import { DEFAULT_SCHEDULES, BELTS, MIN_SAMPLES, approachAxis, applyHotStart, belt, discardRetiredScores, finishRound, newState, pairedSummary, planRound, reheatFromTransfer } from './dojo-anneal.mjs';
import { PRODUCTION_LOG, LOG_SPACE, logTry } from './dojo-log.mjs';
import { PRODUCTION_SURVIVE, SURVIVE_SPACE, surviveTry } from './dojo-survive.mjs';
import { PRODUCTION_WALK, WALK_SPACE, walkTry } from './dojo-walk.mjs';
import { AGILITY } from './expedition-agility.mjs';
import { PARKOUR_SPACE, parkourTry } from './dojo-parkour.mjs';
import { LESSON_SPACE, PRODUCTION_LESSON, lessonTry } from './dojo-lesson.mjs';
import { dojoIdentity, inputDelays } from './dojo-identity.mjs';
import { captionFor } from './expedition-narration.mjs';

const curriculum = JSON.parse(await readFile(new URL('./dojo-curriculum.json', import.meta.url)));
const lessons = Object.entries(curriculum.drills).filter(([, entry]) => entry.arena === 'lesson');

const DRILLS = {
  ...Object.fromEntries(lessons.map(([id, entry]) =>
    [id, { production: PRODUCTION_LESSON, space: LESSON_SPACE[id] ?? LESSON_SPACE[entry.group] ?? {}, run: lessonTry }])),
  walk: { production: PRODUCTION_WALK, space: WALK_SPACE, run: walkTry },
  log: { production: PRODUCTION_LOG, space: LOG_SPACE, run: logTry },
  survive: { production: PRODUCTION_SURVIVE, space: SURVIVE_SPACE, run: surviveTry },
  parkour: { production: { ...AGILITY, sprintLead: 5 }, space: PARKOUR_SPACE, run: parkourTry },
  gap: { production: { ...AGILITY, sprintLead: 5 }, space: PARKOUR_SPACE, run: parkourTry },
};

const statusFile = process.env.MUSHROOM_EXPEDITION_STATUS;
assert.ok(statusFile && isAbsolute(statusFile), 'Set MUSHROOM_EXPEDITION_STATUS to the absolute run status path');
const report = dirname(statusFile);
const { drill, seed: arenaSeed, tries, level: requestedLevel, tunePairs, tuneChain } = dojoIdentity(process.env);
assert.ok(DRILLS[drill], `Unknown dojo drill ${drill}`);
const { production, space, run: runDrill } = DRILLS[drill];
const { max_level: levelCap, arena: arenaType, production_control: sharedControl } = curriculum.drills[drill];
const productionControl = sharedControl
  && Object.entries(sharedControl.params).every(([key, value]) => production[key] === value)
  ? sharedControl : null;
const practiceKnobs = {
  walk: ['preTurn', 'waypointSpacing', 'sprint', 'pathfinder'],
  'reach-log': ['logRoute', 'approachTicks'],
  survive: ['retreatAt', 'warningDistance', 'eatAt', 'eatSafeRadius', 'survivalPolicy'],
};
const practiceSpace = Object.fromEntries((practiceKnobs[drill] ?? Object.keys(space)).map(key =>
  [key, { ...space[key], structural: space[key].type === 'enum' }]));
const strategyAxis = approachAxis(practiceSpace);
const mode = process.env.MUSHROOM_DOJO_MODE ?? (tunePairs ? 'anneal' : 'fixed');
assert.ok(['fixed', 'anneal', 'confirm'].includes(mode), `Unknown dojo mode ${mode}`);
assert.ok(mode !== 'anneal' || Object.keys(space).length > 0, 'This drill currently measures the committed primitive in fixed mode');
const label = process.env.MUSHROOM_DOJO_LABEL ?? (mode === 'anneal' ? 'anneal' : productionControl ? 'production' : 'practice');
const fixedOverrides = mode === 'fixed' ? JSON.parse(process.env.MUSHROOM_DOJO_PARAMS || '{}') : {};
const committedProfile = mode === 'fixed' && !Object.keys(fixedOverrides).length;
const stress = committedProfile && !tunePairs && process.env.MUSHROOM_EXPEDITION_PRIVATE_RUN !== '1'
  ? process.env.MUSHROOM_DOJO_PRACTICE_STRESS : null;
const statePath = process.env.MUSHROOM_DOJO_STATE
  ?? (tunePairs || process.env.MUSHROOM_DOJO_STATE_IN_REPORT === '1' ? join(report, 'dojo-tuning.json') : undefined);
assert.ok(mode === 'fixed' || (statePath && isAbsolute(statePath)), 'Set MUSHROOM_DOJO_STATE to an absolute path');

const configFile = new URL('../../../mods/mushroom-the-yorkie/build/run/clientGameTest/config/mcagent.json', import.meta.url);
const config = JSON.parse(await readFile(configFile, 'utf8'));
assert.equal(config.bindAddress, '127.0.0.1');
const url = `http://127.0.0.1:${config.port}/mcp`;
let session;
let id = 0;

async function rpc(method, args) {
  const headers = { Authorization: `Bearer ${config.authToken}`, 'Content-Type': 'application/json' };
  if (session) headers['Mcp-Session-Id'] = session;
  const response = await fetch(url, {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(bridgeRequestTimeout(method, args)),
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: args }),
  });
  assert.ok(response.ok, `Local controller returned HTTP ${response.status}`);
  session = response.headers.get('Mcp-Session-Id') ?? session;
  const data = await response.json();
  assert.ok(!data.error, data.error?.message);
  return data.result;
}

const smoothAction = withSmoothLook((name, args) => action(name, args));

async function action(name, args = {}) {
  for (let attempt = 0; ; attempt++) {
    const result = await rpc('tools/call', { name, arguments: args });
    const observation = result.structuredContent ?? result.content;
    const delay = observation?.retryAfterMs;
    if (attempt === 1 || !result.isError || !Number.isFinite(delay) || delay <= 0 || delay > 1_000) return observation;
    await sleep(delay + 20);
  }
}

async function readIfPresent(path) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeAtomic(path, text) {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

async function say(text) {
  // Narration for the watcher: the controller's own chat line when the bridge offers it.
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'dojo_say', text }));
}

const results = join(report, 'dojo-results.jsonl');
const chatDebug = process.env.MUSHROOM_EXPEDITION_CHAT_DEBUG !== '0';
async function queueVoice(kind, text, at = new Date().toISOString()) {
  if (chatDebug) await appendFile(join(report, 'dojo-voice.jsonl'), `${JSON.stringify({ at, kind, text })}\n`);
}
let attempt = 0;

const watch = process.env.MUSHROOM_DOJO_WATCH !== '0';
const spectator = process.platform === 'darwin' && process.env.MUSHROOM_DOJO_CAMERA === 'follow' ? 'follow' : 'first-person';
let watchState = { drill, title: curriculum.drills[drill].title, belt: 'white', camera: spectator };
let lastVoicedStrategy;
let watchedBest = Number(process.env.MUSHROOM_DOJO_WATCH_BEST ?? NaN);
const watchFile = join(report, 'dojo-watch.json');
async function publishWatch(fields) {
  if (!watch) return;
  watchState = { ...watchState, ...fields, at: new Date().toISOString() };
  await writeAtomic(watchFile, JSON.stringify(watchState));
}

function earnedBelt(state) {
  const elite = Math.max(state.best.score ?? 0, ...Object.values(state.elites ?? {}).map(item => item.score));
  return belt(elite);
}

function strategy(params, baseline = production) {
  const changed = Object.entries(diff(baseline, params));
  const labels = { pillar: 'pillar up', dig: 'dig a step', reroute: 'reroute', stairs: 'cut a staircase',
    detour: 'take a detour', jump: 'jump when stuck', direct: 'take the direct route',
    'step_or_dig': 'step up or dig', 'eat-in-window': 'eat at the first safe opening',
    defend: 'stand and defend', alternating: 'dig an alternating shaft', survey: 'survey a dry approach' };
  if (changed.length) return changed.map(([key, value]) => labels[value]
    ?? `${key.replace(/([A-Z])/g, ' $1').toLowerCase()} ${typeof value === 'boolean' ? (value ? 'on' : 'off') : value}`).join(', ');
  return 'current strategy';
}

/** Runs one try on arena `key`. Returns the scored outcome, or null when the client skipped the site. */
// The kept clip's score, seeded from disk so a later session must beat it to replace the clip.
let bestClipScore = null;
try {
  bestClipScore = JSON.parse(await readFile(join(dirname(statePath ?? results), 'best-clip', 'clip.json'), 'utf8')).score ?? null;
} catch {
  // no clip yet
}

async function runTry(key, params, arm, level = 1, roundView = {}) {
  attempt++;
  if (attempt > tries) return undefined;
  await writeAtomic(join(report, `dojo-request-${attempt}`), `${key} ${level}`);
  const arenaPath = join(report, `dojo-arena-${attempt}.json`);
  const donePath = join(report, `dojo-done-${attempt}`);
  let arenaText;
  for (;;) {
    arenaText = await readIfPresent(arenaPath);
    if (arenaText) break;
    if (await readIfPresent(donePath)) return null;
    if ((await readFile(statusFile, 'utf8')).trim() === 'failed') throw new Error('The dojo client failed');
    await sleep(100);
  }
  const arena = JSON.parse(arenaText);
  const biome = arena.biome ?? 'assisted arena';
  const trying = roundView.strategy ?? strategy(params);
  await publishWatch({ ...roundView, try: attempt, level: arena.level ?? level, biome, arm,
    strategy: trying, scoring: true,
    best: Number.isFinite(watchedBest) ? watchedBest : null });
  if (trying !== lastVoicedStrategy) {
    await queueVoice('drill', captionFor('drill', attempt, trying));
    lastVoicedStrategy = trying;
  }
  const started = Date.now();
  let outcome;
  // #320: standing around costs points, the same for every arm, so the search learns to keep busy.
  const idle = createIdleMeter({ exempt: sleepingExempt });
  const lag = stress ? inputDelays(stress, arenaSeed + key, sleep) : null;
  const watched = async (name, args) => {
    if (lag) await lag.before(name);
    const result = await smoothAction(name, args);
    if (name === 'observe') idle.see(result);
    if (['first-night', 'one-block', 'raid-defense', 'clutch', 'pet-zoo', 'horse', 'shears'].includes(drill)
        && ['break_block','place_block','go_to','craft','attack_entity','interact_entity'].includes(name)) {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: name, args, observation: result }));
    }
    return result;
  };
  const recording = watch ? recordTry(report, attempt) : null;
  try {
    // Both arms get the same eased camera, so it stays a fair comparison and is nicer to watch.
    outcome = await runDrill(watched, arena, params, { say, voicePlan: line => queueVoice('food', line),
      readState: async () => JSON.parse(await readFile(join(report, `dojo-${arenaType}-${attempt}.json`), 'utf8')),
    });
    const penalty = ['survive', 'pet-terrain', 'eat', 'shield', 'one-block', 'clutch', 'first-night',
      'raid-defense'].includes(drill) ? 0 : idle.penalty();
    outcome = { ...outcome, rawScore: outcome.score, idleSeconds: Math.round(idle.idleSeconds * 10) / 10,
      longestStillSeconds: Math.round(idle.longestStillSeconds * 10) / 10, idlePenalty: Math.round(penalty * 10) / 10,
      score: Math.max(0, Math.round((outcome.score - penalty) * 10) / 10) };
  } catch (error) {
    // A flaky observation (no position mid-teleport, say) voids this try and so its pair; keep the session.
    if (recording) await recording.stop().then(discardFrames).catch(() => {});
    await say(`Try ${attempt} on arena ${key} voided: ${error?.message ?? error}`);
    await writeFile(donePath, 'voided');
    return null;
  }
  const record = outcome.score > (Number.isFinite(watchedBest) ? watchedBest : 0);
  const event = outcome.creeper_blast ? 'blast' : outcome.lava_encounter ? 'lava'
    : outcome.fall_failure || outcome.falls > 0 ? 'fall' : record ? 'record' : null;
  const captions = Object.fromEntries(Object.entries({ best: record ? 'record' : event ?? 'progress',
    fall: 'fall', creeper: 'blast', lava: 'lava' }).map(([name, kind]) => [name, captionFor(kind, attempt)]));
  const row = {
    at: new Date().toISOString(), drill, mode, label, arm, try: attempt, arena: arena.arena ?? key,
    level: arena.level ?? level, mobs: arena.mobs, biome: arena.biome, rise: arena.rise, distance: arena.distance, nearestLog: arena.nearestLog,
    origin: 'assisted', session_seed: arenaSeed,
    dogVariant: Boolean(arena.dog_variant),
    committed_profile: committedProfile,
    ...(lag ? { stress: lag.receipt() } : {}),
    ...((committedProfile || arm === 'production') && productionControl
      ? { production_control: productionControl } : {}),
    ...(strategyAxis ? { approach: { axis: strategyAxis, value: params[strategyAxis] } } : {}),
    ...(arena.start_conditions ? { start_conditions: arena.start_conditions } : {}),
    chain: watchState.chain, strategy: trying, belt: watchState.belt, camera: spectator, dojo_watch: watch, chat_debug: chatDebug,
    fingerprint: arena.fingerprint ?? null, restored: arena.restored ?? null, wallMs: Date.now() - started, params, ...outcome,
  };
  await appendFile(results, `${JSON.stringify(row)}\n`);
  if (event) await queueVoice(event, captionFor(event, attempt), row.at);
  watchedBest = Number.isFinite(watchedBest) ? Math.max(watchedBest, outcome.score) : outcome.score;
  if (watch) {
    const award = record ? { id: `record-${attempt}`, text: 'NEW RECORD', at: row.at } : watchState.award;
    await publishWatch({ score: outcome.score, best: watchedBest, scoring: false, award });
    bestClipScore = await keepTryClips(dirname(statePath ?? results), await recording.stop(), { ...row, captions }, bestClipScore)
      .catch(() => bestClipScore);
  }
  console.log(JSON.stringify({ action: 'dojo_try', ...row }));
  await writeFile(donePath, 'done');
  return { ...outcome, fingerprint: arena.fingerprint ?? null, start: arena.start, conditions: arena.start_conditions };
}

async function fixed() {
  const params = { ...production, ...fixedOverrides };
  for (let key = 1; attempt < tries; key++) {
    if ((await runTry(key, params, 'fixed', Math.min(levelCap, requestedLevel))) === undefined) break;
  }
}

async function anneal() {
  const saved = await readIfPresent(statePath);
  const previous = JSON.parse(saved ?? process.env.MUSHROOM_DOJO_RESUME ?? 'null');
  assert.ok(!previous || previous.drill === drill, 'Tuning state belongs to a different drill');
  const batch = Number(process.env.MUSHROOM_DOJO_BATCH ?? tunePairs ?? 6);
  assert.ok(Number.isInteger(batch) && batch >= 2, 'The Dojo needs at least two matched pairs');
  const member = process.env.MUSHROOM_DOJO_CHAIN ?? tuneChain;
  const schedules = member ? DEFAULT_SCHEDULES.filter(chain => chain.name === member) : DEFAULT_SCHEDULES;
  assert.ok(schedules.length, `Unknown annealing schedule ${member}`);
  const sameChains = previous?.chains?.map(chain => chain.name).join() === schedules.map(chain => chain.name).join();
  const state = previous?.optimizer === 'portfolio' && previous.batch === batch && sameChains
    ? previous : newState({ drill, production, batch, seed: arenaSeed, optimizer: 'portfolio', schedules });
  if (previous && discardRetiredScores(state, production, practiceSpace)) await say('I cleared scores earned with retired settings.');
  applyHotStart(state);
  if (reheatFromTransfer(state, process.env.MUSHROOM_DOJO_TRANSFER_REJECT)) await say('Reheated after transfer rejection');
  state.history ??= [];
  assert.ok(tries >= 4, 'The session must allow at least two matched pairs');
  state.maxLevel = levelCap;
  state.level = Math.min(state.round ? state.level : requestedLevel, levelCap);
  await writeAtomic(statePath, JSON.stringify(state, null, 2));
  while (attempt + 4 <= tries) {
    const plan = planRound(state, practiceSpace, Math.floor((tries - attempt) / 2));
    const targetPairs = plan.arenas.length;
    const chain = state.chains[plan.chain];
    const roundView = { chain: chain.name, temperature: chain.temperature, belt: earnedBelt(state) };
    await say(`Round ${plan.round} · ${chain.name} at T=${chain.temperature.toFixed(2)} · ${targetPairs} pairs · ${plan.mutation} · trying ${JSON.stringify(diff(plan.incumbent, plan.candidate))}`);
    const incumbentScores = [];
    const candidateScores = [];
    const roundStarted = Date.now();
    const startKey = plan.arenas[0];
    plan.arenas = [];
    let key = startKey;
    // Bound each look even when an arena voids. Keep time available for the other schedules.
    while (incumbentScores.length < targetPairs && key < startKey + targetPairs + 2 && attempt + 2 <= tries) {
      const [base, challenger] = await runPair(key, plan.incumbent, 'incumbent', plan.candidate, 'candidate',
        state.level ?? 1, (plan.round + key) % 2 === 0, roundView);
      if (base && challenger) {
        incumbentScores.push(base.score);
        candidateScores.push(challenger.score);
        plan.arenas.push(key);
      }
      key++;
    }
    if (incumbentScores.length !== targetPairs) {
      state.nextArena = key;
      chain.voidRounds = (chain.voidRounds ?? 0) + 1;
      state.round++;
      await writeAtomic(statePath, JSON.stringify(state, null, 2));
      await say(`Round voided · ${incumbentScores.length}/${targetPairs} matched pairs scored`);
      continue;
    }
    const previousBelt = roundView.belt;
    const verdict = finishRound(state, plan, incumbentScores, candidateScores);
    state.nextArena = key;
    // #311: when the live watcher keeps seeing the bot stuck or idle, heat the chain so it tries bolder moves.
    const stuck = await watcherStuckSince(roundStarted);
    if (stuck.looks >= 2 && stuck.stuck / stuck.looks >= 0.5) {
      const heated = state.chains.find(entry => entry.name === chain.name);
      const before = heated.temperature;
      heated.temperature = Math.min(1, heated.temperature + 0.25 * (stuck.stuck / stuck.looks));
      verdict.temperature = heated.temperature;
      await say(`Watcher saw me stuck ${stuck.stuck}/${stuck.looks} times · ${chain.name} heated ${before.toFixed(2)}→${heated.temperature.toFixed(2)}`);
    }
    await writeAtomic(statePath, JSON.stringify(state, null, 2));
    const currentBelt = earnedBelt(state);
    const promoted = verdict.leveled || BELTS.findIndex(([name]) => name === currentBelt)
      > BELTS.findIndex(([name]) => name === previousBelt);
    if (promoted) await queueVoice('belt', captionFor('belt', plan.round));
    await publishWatch({ temperature: chain.temperature, belt: currentBelt, level: state.level,
      award: promoted ? { id: `belt-${plan.round}`, text: verdict.leveled ? `LEVEL ${state.level} UNLOCKED`
        : `${currentBelt.toUpperCase()} BELT`, at: new Date().toISOString() } : watchState.award });
    const best = state.best.score === null ? 'best pending' : `best ${state.best.score.toFixed(1)} over ${state.best.samples}`;
    await say(`${verdict.accepted ? (verdict.delta > 0 ? 'Better move kept' : 'Accepted (exploring)') : 'Rejected'}`
      + ` Δ=${verdict.delta.toFixed(1)} · ${chain.name} T→${verdict.temperature.toFixed(2)} · ${best} · ${verdict.belt} belt`
      + (verdict.leveled ? ` · LEVEL UP → ${state.level}` : ''));
  }
}

// Confirm: the annealed best against production on fresh paired arenas, for the promotion case.
async function confirm() {
  assert.ok(productionControl, 'This drill needs a shared production routine before confirmation');
  // MUSHROOM_DOJO_CHAMPION overrides the annealed best, for ablations (production plus a few knobs).
  const override = process.env.MUSHROOM_DOJO_CHAMPION;
  const saved = await readIfPresent(statePath);
  assert.ok(saved || override, 'Confirmation needs a saved champion or an explicit challenger');
  const state = saved ? JSON.parse(saved) : { nextArena: 0, best: {} };
  if (saved) discardRetiredScores(state, production, practiceSpace);
  const champion = override ? { ...production, ...JSON.parse(override) }
    : state.best?.samples >= MIN_SAMPLES ? state.best.params : null;
  assert.ok(champion, 'The anneal state has no best with enough samples to confirm');
  const level = Math.min(levelCap, Number(process.env.MUSHROOM_DOJO_LEVEL ?? state.best.level ?? 1));
  const base = [];
  const challenger = [];
  const matchedArenas = [];
  // Fresh arena keys well past anything the search has seen.
  for (let key = 1_000_000 + state.nextArena; attempt + 2 <= tries; key++) {
    const [a, b] = await runPair(key, production, 'production', champion, 'champion', level, key % 2 === 1);
    if (a && b) {
      base.push(a.score);
      challenger.push(b.score);
      matchedArenas.push(key);
    }
  }
  const summary = { at: new Date().toISOString(), drill, level, ablation: Boolean(override), production, champion,
    sessionSeed: arenaSeed, matchedArenas, production_control: productionControl,
    ...(strategyAxis ? { approaches: { axis: strategyAxis, production: production[strategyAxis],
      champion: champion[strategyAxis] } } : {}),
    ...pairedSummary(base, challenger) };
  state.confirmations ??= [];
  state.confirmations.push(summary);
  if (saved && summary.complete && !(summary.ci95?.[0] > 0)) reheatFromTransfer(state, `confirm:${summary.at}`);
  await writeAtomic(statePath, JSON.stringify(state, null, 2));
  const interval = summary.ci95 ? `[${summary.ci95.map(v => v.toFixed(1)).join(', ')}]` : '[n/a]';
  const p = summary.p === null ? 'n/a' : summary.p.toExponential(1);
  await say(`CONFIRM${summary.complete ? '' : ' (INCOMPLETE)'} ${drill} L${level}: champion ${summary.candidateMean.toFixed(1)}`
    + ` vs production ${summary.baseMean.toFixed(1)} · Δ=${summary.meanDiff.toFixed(1)} ${interval} p=${p}`
    + ` n=${summary.n}/${summary.minPairs}`);
}

/**
 * Runs both arms of a pair on one arena key. The client restores the terrain for the second arm; a pair
 * whose arms saw different starts or terrain fingerprints is dropped. `swap` alternates who goes first.
 */
async function runPair(key, firstParams, firstArm, secondParams, secondArm, level, swap, roundView = {}) {
  const order = swap ? [[secondParams, secondArm], [firstParams, firstArm]] : [[firstParams, firstArm], [secondParams, secondArm]];
  const results = {};
  for (const [params, arm] of order) {
    const outcome = await runTry(key, params, arm, level, { ...roundView, strategy: arm === firstArm
      ? (firstArm === 'incumbent' ? 'current strategy' : strategy(params)) : strategy(params, firstParams) });
    if (outcome === undefined) return [undefined, undefined];
    results[arm] = outcome;
  }
  const [a, b] = [results[firstArm], results[secondArm]];
  if (!a || !b) return [null, null];
  if (!a.fingerprint || a.fingerprint !== b.fingerprint || String(a.start) !== String(b.start)
      || JSON.stringify(a.conditions) !== JSON.stringify(b.conditions)) {
    await say(`Dropped pair on arena ${key}: the two arms saw different starts`);
    return [null, null];
  }
  return [a, b];
}

/** Looks the live watcher (#311) logged since `since`, and how many said the bot was stuck. */
async function watcherStuckSince(since) {
  const text = await readIfPresent(join(report, 'watcher.jsonl'));
  let looks = 0;
  let stuck = 0;
  for (const line of (text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (Date.parse(row.at) < since) continue;
      looks++;
      if ((row.noticed ?? []).some(noticing => noticing?.stuck)) stuck++;
    } catch {
      // a partly written line
    }
  }
  return { looks, stuck };
}

function diff(from, to) {
  return Object.fromEntries(Object.entries(to).filter(([key, value]) => from[key] !== value));
}

await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mushroom-dojo', version: '1' } });
try {
  if (mode === 'anneal') await anneal();
  else if (mode === 'confirm') await confirm();
  else await fixed();
  await writeAtomic(statusFile, 'finished');
} catch (error) {
  console.error(error);
  await writeAtomic(statusFile, 'failed');
  process.exitCode = 1;
}

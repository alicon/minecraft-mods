import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PASS_LIMIT = 5;
const FAILURE_LIMIT = 3;
export const CLAIM_MS = 30 * 60_000;
export const TARGET_SOLVE_SECONDS = 60 * 60;
const TRIP_TIMEOUT_MINUTES = 115;
const INITIAL_SCOPE = 1;
const scopes = ['stone', 'iron', 'nether', 'nether-powder', 'stronghold'];
const labels = ['Overworld camp and stone kit', 'Overworld iron expedition', 'Nether round trip',
  'Fortress blaze expedition', 'Stronghold search'];
const terrain = ['bridge', 'steps', 'tunnel', 'turn'];

export function emptyQueue() {
  return { serial: 0, cases: {}, active: {} };
}

function generatedTrail(revision, serial) {
  const bytes = createHash('sha256').update(revision + '/trail/' + serial).digest();
  const route = [];
  const count = 3 + bytes[8] % 3;
  for (let index = 0; index < count; index++) {
    const available = terrain.filter(kind => kind !== route.at(-1)?.kind);
    const kind = available[bytes[9 + index] % available.length];
    const side = kind === 'turn' && bytes[19 + index] % 2 ? -1 : 1;
    route.push({ kind, length: 6 + bytes[14 + index] % 5, side });
  }
  return {
    id: 'trail-' + serial,
    stage: 'scouted-trail',
    seed: bytes.readBigInt64LE(0).toString(),
    care: bytes[24] % 2 ? 'meal' : 'stay',
    offset: [bytes[25] % 49 - 24, bytes[26] % 49 - 24],
    route,
  };
}

function average(samples, field) {
  const passed = samples.filter(run => run.outcome === 'passed');
  if (!passed.length) return null;
  return Math.round(passed.reduce((sum, run) => sum + run[field], 0) / passed.length);
}

function generatedTrip(queue, revision, serial, active, camps) {
  const fresh = queue.tuning ??= { scope: INITIAL_SCOPE, samples: {} };
  // Preserve a fresh-world lane. Alternate deeper probes from distinct earned starts.
  const camp = serial % 2 === 1 && active.filter(quest => quest.camp).length < 2
    ? camps.find(candidate => !queue.usedCamps?.includes(candidate.id)) : undefined;
  const tuning = camp ? queue.campTuning ??= { scope: 2, minimumScope: 2, samples: {} } : fresh;
  // Two workers can cover the current estimate and keep a longer probe in play.
  const longerProbe = active.some(quest => !quest.camp && quest.scope === tuning.scope)
    && !active.some(quest => quest.scope > tuning.scope);
  const scope = !camp && longerProbe ? Math.min(Math.max(tuning.scope + 1, 2), scopes.length - 1) : tuning.scope;
  const recent = tuning.samples[scope] ?? [];
  const prior = recent.some(run => run.outcome === 'passed') ? recent : Object.values(tuning.samples).flat();
  const seed = createHash('sha256').update(revision + '/survival-trip/' + serial).digest().readBigInt64LE();
  return {
    id: 'trip-' + serial,
    stage: scopes[scope],
    seed: camp?.seed ?? seed.toString(),
    scope,
    origin: camp ? 'earned-camp' : serial % 3 === 0 ? 'wilderness' : 'village',
    ...(camp && { source_run: camp.id }),
    label: camp ? `${labels[scope]} from earned camp` : labels[scope],
    target_seconds: TARGET_SOLVE_SECONDS,
    timeout_minutes: TRIP_TIMEOUT_MINUTES,
    avg_solve_seconds: average(prior, 'active_seconds'),
    avg_play_session_seconds: average(prior, 'elapsed_seconds'),
    solve_samples: prior.filter(run => run.outcome === 'passed').length,
  };
}

function recordTrip(tuning, scope, outcome, timing) {
  if (!['passed', 'timeout', 'failed'].includes(outcome)
    || !Number.isFinite(timing?.active_seconds) || !Number.isFinite(timing?.elapsed_seconds)
    || timing.active_seconds <= 0 || timing.active_seconds > timing.elapsed_seconds) return;
  const recent = tuning.samples[scope] ??= [];
  recent.push({ outcome, active_seconds: timing.active_seconds, elapsed_seconds: timing.elapsed_seconds });
  if (recent.length > 8) recent.shift();
  if (tuning.scope !== scope || recent.length < 2) return;

  const latest = recent.slice(-2);
  if (latest.every(run => run.outcome !== 'passed')) {
    tuning.scope = Math.max(tuning.minimumScope ?? 0, scope - 1);
    return;
  }
  const solve = average(recent, 'active_seconds');
  if (!latest.every(run => run.outcome === 'passed')) return;
  const direction = solve < TARGET_SOLVE_SECONDS * 0.75 ? 1 : solve > TARGET_SOLVE_SECONDS * 1.25 ? -1 : 0;
  const neighbor = scope + direction;
  if (!direction || neighbor < (tuning.minimumScope ?? 0) || neighbor >= scopes.length) return;
  const neighborSamples = tuning.samples[neighbor] ?? [];
  const neighborSolve = average(neighborSamples, 'active_seconds');
  if (neighborSolve !== null && Math.abs(neighborSolve - TARGET_SOLVE_SECONDS) >= Math.abs(solve - TARGET_SOLVE_SECONDS)) return;
  const neighborRecentlyFailed = neighborSamples.length >= 2 && neighborSamples.slice(-2).every(run => run.outcome !== 'passed');
  // A difficult objective gets occasional fresh seeds after enough successful easier runs.
  if (direction > 0 && neighborRecentlyFailed && recent.filter(run => run.outcome === 'passed').length < 5) return;
  tuning.scope = neighbor;
}

export function claimQuest(queue, { revision, stages, seeds, adaptive, camps = [] }, now) {
  for (const [token, active] of Object.entries(queue.active)) {
    if (active.expires <= now) finishQuest(queue, token, 'unknown');
  }
  const active = Object.values(queue.active);
  const candidates = [...new Set(stages)].map(stage => ({
    stage,
    counts: queue.cases[stage] ?? { passed: 0, failures: 0, unknown: 0 },
    running: active.filter(quest => quest.stage === stage).length,
  })).filter(({ counts, running }) => counts.passed + counts.unknown + running < PASS_LIMIT
    && counts.failures + running < FAILURE_LIMIT);
  const load = ({ counts, running }) => counts.passed + counts.failures + counts.unknown + running;
  candidates.sort((a, b) => load(a) - load(b));
  const serial = ++queue.serial;
  // First visits to curated fixtures are useful. Once the choice becomes a
  // rerun, give new terrain a regular turn without starving the fixed checks.
  const next = candidates[0];
  const known = next && (load(next) === 0 || serial % 4 !== 0) ? next : undefined;
  const quest = known ? {
    id: known.stage,
    stage: known.stage,
    seed: String(seeds[load(known) % seeds.length]),
  } : adaptive ? generatedTrip(queue, revision, serial, active, camps) : generatedTrail(revision, serial);
  const lease = quest.timeout_minutes ? (quest.timeout_minutes + 15) * 60_000 : CLAIM_MS;
  const camp = quest.source_run;
  if (camp) (queue.usedCamps ??= []).push(camp);
  queue.active[serial] = { stage: quest.stage, scope: quest.scope, camp, expires: now + lease };
  return { ...quest, token: serial };
}

export function finishQuest(queue, token, outcome, timing) {
  const active = queue.active[token];
  if (!active) return false;
  delete queue.active[token];
  if (active.scope !== undefined) recordTrip(active.camp ? queue.campTuning : queue.tuning, active.scope, outcome, timing);
  else if (active.stage !== 'scouted-trail') {
    const counts = queue.cases[active.stage] ??= { passed: 0, failures: 0, unknown: 0 };
    const key = outcome === 'passed' ? 'passed' : outcome === 'unknown' ? 'unknown' : 'failures';
    counts[key]++;
  }
  return true;
}

function transact(path, command, args) {
  let queue;
  try {
    queue = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    queue = emptyQueue();
  }
  let result;
  if (command === 'claim') {
    const [revision, stages, seeds, mode, campList = '-'] = args;
    const camps = campList.split(',').filter(entry => /^expedition-survival\.win-\d{8}-\d{6}-[a-f\d]{8}:-?\d+$/.test(entry))
      .map(entry => {
        const [id, seed] = entry.split(':');
        return { id, seed };
      });
    result = claimQuest(queue, {
      revision, stages: stages === '-' ? [] : stages.split(','), seeds: seeds.split(','), adaptive: mode === 'adaptive', camps,
    }, Date.now());
  } else if (command === 'finish') {
    const [token, outcome, active, elapsed] = args;
    result = finishQuest(queue, token, outcome, { active_seconds: Number(active), elapsed_seconds: Number(elapsed) });
  } else {
    throw new Error('Unknown side quest queue command ' + command);
  }
  // Windows workers hold the revision's exclusive file handle across this transaction.
  writeFileSync(path + '.pending', JSON.stringify(queue), { flush: true });
  renameSync(path + '.pending', path);
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [path, command, ...args] = process.argv.slice(2);
  console.log(JSON.stringify(transact(path, command, args)));
}

import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PASS_LIMIT = 5;
const FAILURE_LIMIT = 3;
// The Windows launcher kills its owned process tree after twelve minutes.
export const CLAIM_MS = 30 * 60_000;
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

export function claimQuest(queue, { revision, stages, seeds }, now) {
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
  } : generatedTrail(revision, serial);
  queue.active[serial] = { stage: quest.stage, expires: now + CLAIM_MS };
  return { ...quest, token: serial };
}

export function finishQuest(queue, token, outcome) {
  const active = queue.active[token];
  if (!active) return false;
  delete queue.active[token];
  if (active.stage !== 'scouted-trail') {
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
    const [revision, stages, seeds] = args;
    result = claimQuest(queue, { revision, stages: stages === '-' ? [] : stages.split(','), seeds: seeds.split(',') }, Date.now());
  } else if (command === 'finish') {
    const [token, outcome] = args;
    result = finishQuest(queue, token, outcome);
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

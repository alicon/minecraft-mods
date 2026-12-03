import { spawn } from 'node:child_process';
import { readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { EXPEDITION_DEATH_MARKERS } from './expedition-checkpoint.mjs';

const jar = process.argv[2];
const nativeLauncher = process.platform === 'win32'
  ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', 'scripts/run-mushroom-java-survival.ps1', '-BridgeJar']
  : ['sh', 'scripts/run-mushroom-java-survival.sh'];
const reportsRoot = resolve(process.env.MUSHROOM_EXPEDITION_REPORT_ROOT ?? 'build/playtest-reports');
const reports = new Set();
const restoreAttempts = new Map();
const maxRestores = Math.max(1, Number(process.env.MUSHROOM_EXPEDITION_MAX_RESTORES || 6));
const maxAttemptsPerSave = Math.max(1, Number(process.env.MUSHROOM_EXPEDITION_RATCHET_RETRIES || 2));
const allowRatchetFallback = process.env.MUSHROOM_EXPEDITION_RATCHET_FALLBACK === '1';
const initial = process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
let selected = initial ? resolve(initial) : undefined;
let recoveryReason;
let currentAttemptIndex = 0;

async function readRewindMemory(manifest) {
  if (!manifest) return { attempts: 0, failedZones: [] };
  const memoryPath = join(dirname(manifest), 'rewind-memory.json');
  try {
    const parsed = JSON.parse(await readFile(memoryPath, 'utf8'));
    return {
      attempts: Number(parsed.attempts) || 0,
      failedZones: Array.isArray(parsed.failedZones) ? parsed.failedZones.slice(-16) : [],
    };
  } catch {
    return { attempts: 0, failedZones: [] };
  }
}

async function extractFailureLocation(report) {
  try {
    const log = await readFile(join(report, 'playtest.log'), 'utf8');
    const matches = [...log.matchAll(/Status \| At (-?\d+), (-?\d+), (-?\d+)\./g)];
    if (matches.length) {
      const last = matches.at(-1);
      return [Number(last[1]), Number(last[2]), Number(last[3])];
    }
  } catch {}
  return null;
}

async function recordFailureInMemory(manifest, report) {
  if (!manifest) return 0;
  const memory = await readRewindMemory(manifest);
  memory.attempts += 1;
  const loc = await extractFailureLocation(report);
  if (loc) memory.failedZones.push(loc);
  memory.failedZones = memory.failedZones.slice(-16);
  const memoryPath = join(dirname(manifest), 'rewind-memory.json');
  const tmp = `${memoryPath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(memory));
  await rename(tmp, memoryPath);
  return memory.attempts;
}

async function launch(manifest, first) {
  const env = { ...process.env, MUSHROOM_EXPEDITION_CHECKPOINT_CHILD: '1' };
  if (manifest) {
    env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST = manifest;
    env.MUSHROOM_EXPEDITION_REWIND_MEMORY = join(dirname(manifest), 'rewind-memory.json');
    env.MUSHROOM_EXPEDITION_REWIND_ATTEMPT = String(currentAttemptIndex);
  } else {
    delete env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
    delete env.MUSHROOM_EXPEDITION_REWIND_MEMORY;
    delete env.MUSHROOM_EXPEDITION_REWIND_ATTEMPT;
  }
  if (recoveryReason) env.MUSHROOM_EXPEDITION_RECOVERY_REASON = recoveryReason;
  else delete env.MUSHROOM_EXPEDITION_RECOVERY_REASON;
  if (process.env.MUSHROOM_EXPEDITION_CHECKPOINT_DRILL) {
    env.MUSHROOM_EXPEDITION_RECOVERY_DRILL = process.env.MUSHROOM_EXPEDITION_CHECKPOINT_DRILL;
  }
  if (!first) delete env.MUSHROOM_EXPEDITION_CHECKPOINT_DRILL;
  const [executable, ...args] = nativeLauncher;
  const child = spawn(executable, [...args, jar], {
    env, stdio: ['inherit', 'pipe', 'inherit'], windowsHide: true,
  });
  const forward = signal => () => child.kill(signal);
  const interrupt = forward('SIGINT');
  const terminate = forward('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    let report;
    const output = createInterface({ input: child.stdout });
    output.on('line', line => {
      process.stdout.write(`${line}\n`);
      const path = line.startsWith('Report: ') ? line.slice('Report: '.length) : line;
      if (!report && isAbsolute(path) && dirname(relative(reportsRoot, path)) === '.'
          && basename(path).startsWith('expedition-survival.')) report = path;
    });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (status, signal) => resolve(status ?? (signal === 'SIGINT' ? 130 : 143)));
    });
    return { code, report };
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
}

async function exists(path) {
  return stat(path).then(entry => entry.isFile(), error => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
}

async function chooseRestore(allowOlder) {
  const candidates = [];
  for (const report of reports) {
    for (const entry of await readdir(report, { withFileTypes: true })) {
      const match = /^campaign-checkpoint-(\d+)-\d+$/.exec(entry.name);
      if (!entry.isDirectory() || !match) continue;
      const point = join(report, entry.name);
      const manifest = join(point, 'restore.json');
      if (await exists(manifest) && await exists(join(point, 'world', 'level.dat'))) {
        candidates.push({ manifest, time: Number(match[1]) });
      }
    }
  }
  if (initial) candidates.push({ manifest: resolve(initial), time: 0 });
  candidates.sort((first, second) => second.time - first.time);
  // Death and stalls stop at the newest save when its retries are exhausted unless ratchet fallback is enabled.
  const eligible = (allowOlder || allowRatchetFallback) ? candidates : candidates.slice(0, 1);
  return eligible.find(({ manifest }) => (restoreAttempts.get(manifest) ?? 0) < maxAttemptsPerSave)?.manifest;
}

const recoveryMarkers = new Map([
  ["controller-timeout", "Controller heartbeat timed out"],
  ...EXPEDITION_DEATH_MARKERS,
  ['gameplay-stall', 'Gameplay stall'],
]);

if (selected) {
  currentAttemptIndex = (await readRewindMemory(selected)).attempts;
}

for (let attempt = 0; attempt <= maxRestores; attempt++) {
  const { code, report } = await launch(selected, attempt === 0);
  if (!report || code === 0 || code === 130 || code === 143) {
    process.exitCode = code;
    break;
  }
  reports.add(report);
  const refusedRestore = selected && !await exists(join(report, 'restored-checkpoint.json'));
  // The launcher saves the closed failed world, trace and screenshot before it exits.
  const archived = await exists(join(report, 'saved-world', 'level.dat'));
  recoveryReason = undefined;
  for (const marker of recoveryMarkers.keys()) {
    if (await exists(join(report, marker))) {
      recoveryReason = marker;
      break;
    }
  }
  if (attempt === maxRestores || (!refusedRestore && (!recoveryReason || !archived))) {
    process.exitCode = code;
    break;
  }
  if (await exists(resolve('stop-after-attempt'))) {
    const reason = (await readFile(resolve('stop-after-attempt'), 'utf8')).trim();
    process.stdout.write(`Stopped automatic recovery after the attempt${reason ? ` (${reason})` : ''}.\n`);
    process.exitCode = code;
    break;
  }
  if (refusedRestore && selected) restoreAttempts.set(selected, maxAttemptsPerSave);
  const previousSelected = selected;
  selected = await chooseRestore(refusedRestore || recoveryReason === 'companion-loss');
  if (!selected) {
    if (recoveryReason) process.stdout.write(`Stopped automatic recovery after ${recoveryMarkers.get(recoveryReason).toLowerCase()}. Review ${report} before resuming.\n`);
    process.exitCode = code;
    break;
  }
  const localTries = (restoreAttempts.get(selected) ?? 0) + 1;
  restoreAttempts.set(selected, localTries);
  const persistedTries = await recordFailureInMemory(previousSelected === selected ? selected : selected, report);
  currentAttemptIndex = Math.max(localTries, persistedTries);
  if (recoveryReason) {
    const reason = await readFile(join(report, recoveryReason), 'utf8');
    process.stdout.write(`Archived ${report}. ${recoveryMarkers.get(recoveryReason)}: ${reason}\n`);
  }
  process.stdout.write(`Resuming assisted play from ${selected} (attempt ${currentAttemptIndex})\n`);
}

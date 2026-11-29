import { spawn } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const jar = process.argv[2];
const nativeLauncher = process.platform === 'win32'
  ? ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned',
    '-File', 'scripts/run-mushroom-java-survival.ps1', '-BridgeJar']
  : ['sh', 'scripts/run-mushroom-java-survival.sh'];
const reportsRoot = resolve('build', 'playtest-reports');
const reports = new Set();
const restoreAttempts = new Map();
const maxRestores = 6;
const initial = process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
let selected = initial ? resolve(initial) : undefined;
let recoveryReason;

async function launch(manifest, first) {
  const env = { ...process.env, MUSHROOM_EXPEDITION_CHECKPOINT_CHILD: '1' };
  if (manifest) env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST = manifest;
  else delete env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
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
  // Death and stalls stop at the newest save when its retries are exhausted.
  const eligible = allowOlder ? candidates : candidates.slice(0, 1);
  return eligible.find(({ manifest }) => (restoreAttempts.get(manifest) ?? 0) < 2)?.manifest;
}

const recoveryMarkers = new Map([
  ['companion-loss', 'Companion loss'],
  ['owner-death', 'Player death'],
  ['gameplay-stall', 'Gameplay stall'],
]);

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
  if (refusedRestore && selected) restoreAttempts.set(selected, 2);
  selected = await chooseRestore(refusedRestore || recoveryReason === 'companion-loss');
  if (!selected) {
    if (recoveryReason) process.stdout.write(`Stopped automatic recovery after ${recoveryMarkers.get(recoveryReason).toLowerCase()}. Review ${report} before resuming.\n`);
    process.exitCode = code;
    break;
  }
  restoreAttempts.set(selected, (restoreAttempts.get(selected) ?? 0) + 1);
  if (recoveryReason) {
    const reason = await readFile(join(report, recoveryReason), 'utf8');
    process.stdout.write(`Archived ${report}. ${recoveryMarkers.get(recoveryReason)}: ${reason}\n`);
  }
  process.stdout.write(`Resuming assisted play from ${selected}\n`);
}

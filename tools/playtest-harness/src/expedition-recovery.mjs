import { spawn } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const jar = process.argv[2];
const reports = new Set();
const restoreAttempts = new Map();
const maxRestores = 6;
let selected = process.env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;

async function launch(manifest, first) {
  const env = { ...process.env, MUSHROOM_EXPEDITION_CHECKPOINT_CHILD: '1' };
  if (manifest) env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST = manifest;
  else delete env.MUSHROOM_EXPEDITION_RESTORE_MANIFEST;
  if (!first) delete env.MUSHROOM_EXPEDITION_CHECKPOINT_DRILL;
  const child = spawn('sh', ['scripts/run-mushroom-java-survival.sh', jar], {
    env, stdio: ['inherit', 'pipe', 'inherit'],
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
      if (!report && line.startsWith('/') && line.includes('/build/playtest-reports/expedition-survival.')) report = line;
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

async function chooseRestore() {
  const candidates = [];
  for (const report of reports) {
    for (const entry of await readdir(report, { withFileTypes: true })) {
      const match = /^campaign-checkpoint-(\d+)-\d+$/.exec(entry.name);
      if (!entry.isDirectory() || !match) continue;
      const point = join(report, entry.name);
      const manifest = join(point, 'restore.json');
      if ((restoreAttempts.get(manifest) ?? 0) < 2
          && await exists(manifest) && await exists(join(point, 'world', 'level.dat'))) {
        candidates.push({ manifest, time: Number(match[1]) });
      }
    }
  }
  return candidates.sort((first, second) => second.time - first.time)[0]?.manifest;
}

for (let attempt = 0; attempt <= maxRestores; attempt++) {
  const { code, report } = await launch(selected, attempt === 0);
  if (!report || code === 0 || code === 130 || code === 143) {
    process.exitCode = code;
    break;
  }
  reports.add(report);
  const lost = await exists(join(report, 'companion-loss'));
  const refusedRestore = attempt > 0 && !await exists(join(report, 'restored-checkpoint.json'));
  // The launcher saves the closed failed world, trace and screenshot before it exits.
  const archived = await exists(join(report, 'saved-world', 'level.dat'));
  if (attempt === maxRestores || (!refusedRestore && (!lost || !archived))) {
    process.exitCode = code;
    break;
  }
  if (refusedRestore && selected) restoreAttempts.set(selected, 2);
  selected = await chooseRestore();
  if (!selected) {
    process.exitCode = code;
    break;
  }
  restoreAttempts.set(selected, (restoreAttempts.get(selected) ?? 0) + 1);
  if (lost) {
    const reason = await readFile(join(report, 'companion-loss'), 'utf8');
    process.stdout.write(`Archived ${report}. Companion loss: ${reason}\n`);
  }
  process.stdout.write(`Resuming assisted play from ${selected}\n`);
}

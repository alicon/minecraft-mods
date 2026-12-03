import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { open, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { runAssistedJob } from './expedition-assisted-controller.mjs';

const status = process.env.MUSHROOM_EXPEDITION_STATUS;
const owner = process.env.MUSHROOM_EXPEDITION_CONTROLLER_OWNER;
const live = process.env.MUSHROOM_EXPEDITION_LIVE === '1';
const assisted = process.env.MUSHROOM_EXPEDITION_STAGE === 'assisted';
assert.ok(status && isAbsolute(status) && owner && (assisted || live || process.env.MUSHROOM_EXPEDITION_RECOVER_OWNER === '1'));
const directory = dirname(status);

async function marker(name) {
  return readFile(join(directory, name), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
}

async function canResume() {
  return await readFile(status, 'utf8') === 'held'
    && await marker('controller-owner') === owner
    && Boolean(await marker('controller-checkpoint.json'));
}

async function waitForRespawn(previous) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!await canResume()) return;
    const death = await marker('last-owner-death');
    // The client writes this marker only after pressing Respawn and rejoining.
    if (death && death !== previous) return death;
    await setTimeout(1_000);
  }
}

const trace = await open(join(directory, 'actions.jsonl'), 'a');
try {
  const errors = await open(join(directory, 'controller.log'), 'a');
  try {
    if (assisted) {
      process.exitCode = await runAssistedJob({ status, owner, script: process.env.MUSHROOM_EXPEDITION_ASSISTED_DRIVER, trace, errors });
    } else await runRules(trace, errors);
  } finally {
    await errors.close();
  }
} finally {
  await trace.close();
}

async function runRules(trace, errors) {
  let death = await marker('last-owner-death');
  let resume = false;
  let remainingRespawns = process.env.MUSHROOM_EXPEDITION_SIDE_TRIP === '1' ? 2 : Infinity;
  for (;;) {
    const env = { ...process.env };
    if (resume) env.MUSHROOM_EXPEDITION_RESUME = '1';
    else delete env.MUSHROOM_EXPEDITION_RESUME;
    const child = spawn(process.execPath, ['tools/playtest-harness/src/expedition-supplies.mjs'], {
      env, stdio: ['ignore', trace.fd, errors.fd], windowsHide: true,
    });
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => resolve(code ?? 1));
    });
    process.exitCode = code;
    if (!code) break;
    const respawn = remainingRespawns > 0 && await waitForRespawn(death);
    if (!respawn || !await canResume()) {
      if (!live && await readFile(status, 'utf8') === 'held' && await marker('controller-owner') === owner) {
        const failed = `${status}.${process.pid}.failed`;
        await writeFile(failed, 'failed', { flag: 'wx' });
        await rename(failed, status);
      }
      break;
    }
    death = respawn;
    resume = true;
    remainingRespawns--;
  }
}

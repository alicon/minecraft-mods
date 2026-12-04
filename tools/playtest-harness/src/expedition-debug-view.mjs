import { open, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const running = new Set(['ready', 'held', 'resuming']);
const starting = new Set(['defense-config', 'starting']);
const benchmarkReport = /^expedition-survival\.(?:[A-Za-z0-9]{6,32}|win-[0-9]{8}-[0-9]{6}-[a-f0-9]{8})$/;
const dropped = new Set(['rules-only', 'expired', 'unsuitable-at-boundary', 'no-safe-task-boundary']);
const playerActions = new Set(['go_to', 'move', 'interact_block', 'break_block', 'use_item', 'attack', 'craft']);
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

export function project(log, actions, reviews, previous = {}) {
  let { objective, acted, discarded, dog, companion } = previous;
  for (const line of log) {
    const found = /^\[[^\]]+\] Objective \| (.+)$/.exec(line);
    if (found) objective = plain(found[1]);
  }
  for (const row of records(actions)) {
    if (row.action === 'controller_restored_save' && typeof row.dog === 'string') companion = row.dog;
    if (row.ok && playerActions.has(row.action)) acted = row.action.replaceAll('_', ' ');
    const sightings = row.observation?.entities;
    if (!Array.isArray(sightings)) continue;
    const nearby = sightings.find(entity => entity?.type === dogType && (!companion || entity.uuid === companion));
    if (!nearby || !Number.isFinite(nearby.health)) continue;
    const blocks = Number.isFinite(nearby.distance) ? Math.round(nearby.distance) : null;
    const distance = blocks === null ? '' : `, ${blocks} ${blocks === 1 ? 'block' : 'blocks'} away`;
    dog = `${Number(nearby.health.toFixed(1))} HP${distance}${nearby.recentlyHurt ? ', recently hurt' : ''}`;
  }
  for (const row of records(reviews)) {
    if (typeof row.goal !== 'string') continue;
    const goal = plain(row.goal.replaceAll('-', ' '));
    if (row.event === 'attempted') acted = goal;
    if (row.event !== 'outcome' || typeof row.result !== 'string') continue;
    const result = plain(row.result.replaceAll('-', ' '));
    if (dropped.has(row.result) || row.evidence?.attempted === false) discarded = `${goal} (${result})`;
    if (row.evidence?.attempted === true) acted = `${goal} (${result})`;
  }
  const fields = [['Objective', objective], ['Acted on', acted], ['Dropped', discarded], ['Mushroom last seen', dog]];
  const lines = fields.flatMap(([label, value]) => value ? [`${label} · ${value}`] : []);
  return { objective, acted, discarded, dog, companion, lines };
}

async function publish(report, deadline = Infinity) {
  let current = {};
  let last = '';
  const output = join(report, 'debug-view.json');
  const pending = join(report, `debug-view-${process.pid}.tmp`);
  try {
    while (Date.now() < deadline) {
      const status = (await readFile(join(report, 'status'), 'utf8')).trim();
      if (status && !running.has(status) && !starting.has(status)) break;
      const [log, actions, reviews] = await Promise.all([
        tail(join(report, 'playtest.log'), 32_768),
        tail(join(report, 'actions.jsonl'), 65_536),
        tail(join(report, 'expedition-review-decisions.jsonl'), 32_768),
      ]);
      current = project(log, actions, reviews, current);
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
      await setTimeout(Math.min(6000, Math.max(0, deadline - Date.now())));
    }
  } finally {
    await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error; });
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

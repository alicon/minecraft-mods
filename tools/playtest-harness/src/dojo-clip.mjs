// Native Dojo flipbooks use the existing screenshot inbox and a bounded rolling window.
import { copyFile, link, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FRAME_MS = 600;
const MAX_FRAMES = 12;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export function recordTry(report, attempt) {
  const directory = join(report, 'progress-screenshots');
  const request = join(report, 'campaign-progress-view');
  const prefix = `50-dojo-try-${attempt}-`;
  let count = 0;
  let stopped = false;
  let timer;
  const list = () => readdir(directory).catch(() => []);
  const sweep = async filter => Promise.all((await list()).filter(filter)
    .map(name => rm(join(directory, name), { force: true })));
  const captured = async () => (await list()).filter(name => name.startsWith(prefix) && name.endsWith('.png')).sort();
  async function capture() {
    if (stopped) return;
    const label = `${prefix}${String(count).padStart(4, '0')}`;
    const temporary = join(report, `.${label}`);
    try {
      await writeFile(temporary, `${label}\n`);
      // Leave a competing spectator request alone.
      await link(temporary, request);
      count++;
    } catch {
      // The native client may still have the previous request.
    } finally {
      await unlink(temporary).catch(() => {});
    }
    await Promise.all((await captured()).slice(0, -MAX_FRAMES)
      .map(name => rm(join(directory, name), { force: true })));
    if (!stopped) timer = setTimeout(() => { pending = capture(); }, FRAME_MS);
  }
  let pending = sweep(name => name.startsWith('50-dojo-try-') && !name.startsWith(prefix))
    .catch(() => {}).then(capture);
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await pending;
      return { directory, names: (await captured()).slice(-MAX_FRAMES) };
    },
  };
}

async function saveClip(clip, { directory, names }, row) {
  if (names.length < 3) return false;
  const pending = `${clip}.pending`;
  await rm(pending, { recursive: true, force: true });
  await mkdir(pending, { recursive: true });
  const frames = [];
  for (const name of names) {
    const source = join(directory, name);
    const bytes = (await stat(source).catch(() => null))?.size;
    if (!bytes || bytes > MAX_FRAME_BYTES) continue;
    const target = `frame-${String(frames.length).padStart(3, '0')}.png`;
    await copyFile(source, join(pending, target));
    frames.push(target);
  }
  if (frames.length < 3) {
    await rm(pending, { recursive: true, force: true });
    return false;
  }
  const metadata = Object.fromEntries(['at', 'drill', 'arm', 'try', 'arena', 'level', 'biome', 'score', 'reached',
    'collected', 'survived', 'completed', 'falls', 'ticks', 'chain', 'strategy', 'belt', 'kind', 'rank']
    .filter(key => row[key] !== undefined).map(key => [key, row[key]]));
  const caption = row.captions?.[row.kind ?? 'best'];
  await writeFile(join(pending, 'clip.json'), JSON.stringify({ ...metadata, caption, frameMs: FRAME_MS, frames }));
  await rm(clip, { recursive: true, force: true });
  await rename(pending, clip);
  return true;
}

// Editorial labels only. Do not feed these to the failure taxonomy or the gate.
export function reelMoment(row) {
  if (row.dead || row.dog_alive === false) return null;
  if (row.drill === 'clutch' && row.landed && row.health === 20 && row.drop >= 20) {
    return { kind: 'great-save', rank: row.drop, caption: `A ${row.drop}-block drop and every heart still there!` };
  }
  if (row.drill !== 'parkour') return null;
  const last = row.landings?.at(-1);
  if (row.dog_alive && last?.together && last.teleported === false
      && last.wait > 0 && Math.abs(row.ticks - last.arrived - last.wait) <= 60) {
    return { kind: 'mushroom-cute', rank: last.wait, caption: 'I waited at the landing. Here comes Mushroom!' };
  }
  if (row.completed && row.falls >= 2) {
    return { kind: 'funny', rank: row.falls, caption: `I checked the floor ${row.falls} times. Still there.` };
  }
  return null;
}

export function failureHighlights(row) {
  const ranked = [];
  if (row.falls > 0 || row.fall_failure) ranked.push(['fall', 10 + (row.falls ?? 1)]);
  if (row.creeper_blast) ranked.push(['creeper', 20 + (row.health_lost || 0)]);
  if (row.lava_encounter) ranked.push(['lava', 18 + (row.health_lost || 0)]);
  return ranked;
}

export async function discardFrames({ directory, names }) {
  await Promise.all(names.map(name => rm(join(directory, name), { force: true })));
}

/** Keep a personal replay and one bounded daily replay per witnessed outcome. */
export async function keepTryClips(stateDir, recording, row, previousBest, { daily = true } = {}) {
  let best = previousBest;
  try {
    if (previousBest === null || row.score > previousBest) {
      if (await saveClip(join(stateDir, 'best-clip'), recording, row)) best = row.score;
    }
    if (!daily) return best;
    const clips = [['best', row.score], ...failureHighlights(row)];
    const moment = reelMoment(row);
    if (moment) clips.push([moment.kind, moment.rank]);
    for (const [kind, rank] of clips) {
      const clip = join(stateDir, 'dojo-highlights', row.at.slice(0, 10), kind);
      const saved = JSON.parse(await readFile(join(clip, 'clip.json'), 'utf8').catch(() => 'null'));
      if (!saved || rank > saved.rank) {
        const captions = kind === moment?.kind ? { [kind]: moment.caption } : row.captions;
        await saveClip(clip, recording, { ...row, kind, rank, captions });
      }
    }
    return best;
  } finally {
    await discardFrames(recording);
  }
}

export function keepIfBest(stateDir, recording, row, previousBest) {
  return keepTryClips(stateDir, recording, row, previousBest, { daily: false });
}

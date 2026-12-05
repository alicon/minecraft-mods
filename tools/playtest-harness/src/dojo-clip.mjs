// Best-try clip (#301): while a try runs, ask the client for a frame every ~0.4 s through the same
// campaign-progress-view inbox Multiverse uses. Keep the frames of the best try so far as a flipbook in
// STATE_DIR/best-clip, and drop the rest.
import { link, mkdir, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const FRAME_MS = 400;
const MAX_FRAMES = 90;

/** Starts recording frames for one try; `stop()` returns the frame file names in order. */
export function recordTry(report, attempt) {
  const frames = join(report, 'progress-screenshots');
  const request = join(report, 'campaign-progress-view');
  const prefix = `50-dojo-try-${attempt}-`;
  let count = 0;
  let stopped = false;
  const tick = async () => {
    while (!stopped && count < MAX_FRAMES) {
      const label = `${prefix}${String(count).padStart(3, '0')}`;
      const temporary = join(report, `.${label}`);
      try {
        await writeFile(temporary, `${label}\n`);
        // A hard link fails if another viewer's request is pending; skip this frame rather than clobber it.
        await link(temporary, request);
        count++;
      } catch {
        // busy inbox: try again next tick
      } finally {
        await unlink(temporary).catch(() => {});
      }
      await new Promise(resolve => setTimeout(resolve, FRAME_MS));
    }
  };
  // Frames can land after a try's recording stopped; sweep earlier tries' leftovers before starting.
  const swept = readdir(frames).then(names => Promise.all(names
    .filter(name => name.startsWith('50-dojo-try-') && !name.startsWith(prefix))
    .map(name => rm(join(frames, name), { force: true })))).catch(() => {});
  const running = swept.then(tick);
  return {
    async stop() {
      stopped = true;
      await running;
      // Give the client a moment to write the last requested frame.
      await new Promise(resolve => setTimeout(resolve, 300));
      const names = (await readdir(frames).catch(() => [])).filter(name => name.startsWith(prefix) && name.endsWith('.png'));
      return { directory: frames, names: names.sort() };
    },
  };
}

/** Keeps the clip if this try beats the best kept score for the drill; otherwise deletes its frames. */
export async function keepIfBest(stateDir, recording, row, previousBest) {
  const { directory, names } = recording;
  const better = names.length >= 3 && (previousBest === null || row.score > previousBest);
  if (!better) {
    await Promise.all(names.map(name => rm(join(directory, name), { force: true })));
    return previousBest;
  }
  const clip = join(stateDir, 'best-clip');
  const pending = `${clip}.pending`;
  await rm(pending, { recursive: true, force: true });
  await mkdir(pending, { recursive: true });
  const frames = [];
  for (const [index, name] of names.entries()) {
    const target = `frame-${String(index).padStart(3, '0')}.png`;
    await rename(join(directory, name), join(pending, target)).catch(() => null);
    if (await stat(join(pending, target)).catch(() => null)) frames.push(target);
  }
  await writeFile(join(pending, 'clip.json'), JSON.stringify({
    at: row.at, drill: row.drill, arm: row.arm, try: row.try, arena: row.arena, level: row.level,
    biome: row.biome, score: row.score, reached: row.reached, collected: row.collected, survived: row.survived,
    frameMs: FRAME_MS, frames,
  }, null, 2));
  await rm(clip, { recursive: true, force: true });
  await rename(pending, clip);
  return row.score;
}

const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtemp, mkdir, writeFile, readFile, readdir } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

test('only a better try replaces the kept clip', async () => {
  const { keepIfBest } = await import('./dojo-clip.mjs');
  const root = await mkdtemp(join(tmpdir(), 'clip-'));
  const frames = join(root, 'frames');
  await mkdir(frames);
  const shoot = async (prefix, n) => {
    const names = [];
    for (let i = 0; i < n; i++) { const name = `${prefix}${i}.png`; await writeFile(join(frames, name), 'png'); names.push(name); }
    return { directory: frames, names };
  };
  let best = await keepIfBest(root, await shoot('a', 4), { score: 70, try: 1 }, null);
  assert.equal(best, 70);
  best = await keepIfBest(root, await shoot('b', 4), { score: 60, try: 2 }, best);
  assert.equal(best, 70);
  const clip = JSON.parse(await readFile(join(root, 'best-clip', 'clip.json'), 'utf8'));
  assert.equal(clip.try, 1);
  assert.equal(clip.frames.length, 4);
  assert.deepEqual((await readdir(frames)).filter(n => n.startsWith('b')), [], 'worse frames are deleted');
  best = await keepIfBest(root, await shoot('c', 5), { score: 90, try: 3 }, best);
  assert.equal(JSON.parse(await readFile(join(root, 'best-clip', 'clip.json'), 'utf8')).try, 3);
});

test('keeps a daily failure replay independently of the best score', async () => {
  const { keepTryClips } = await import('./dojo-clip.mjs');
  const root = await mkdtemp(join(tmpdir(), 'dojo-daily-'));
  const directory = join(root, 'frames');
  await mkdir(directory);
  const capture = async () => {
    const names = ['one.png', 'two.png', 'three.png'];
    await Promise.all(names.map(name => writeFile(join(directory, name), 'frame')));
    return { directory, names };
  };
  const at = '2026-12-05T12:00:00Z';
  const best = await keepTryClips(root, await capture(), { at, drill: 'gap', try: 1, score: 95 }, null);
  const caption = 'I jumped. Gravity had a counterargument.';
  await keepTryClips(root, await capture(), { at, drill: 'gap', try: 2, score: 15, falls: 3, captions: { fall: caption } }, best);
  const day = join(root, 'dojo-highlights', '2026-12-05');
  assert.equal(JSON.parse(await readFile(join(day, 'best', 'clip.json'), 'utf8')).try, 1);
  const fall = JSON.parse(await readFile(join(day, 'fall', 'clip.json'), 'utf8'));
  assert.equal(fall.try, 2);
  assert.equal(fall.caption, caption);
  assert.deepEqual(await readdir(directory), []);
});

test('reel labels require witnessed saves, companion arrivals or a recovered tumble', async () => {
  const { reelMoment } = await import('./dojo-clip.mjs');
  const save = { drill: 'clutch', drop: 60, landed: true, health: 20, dead: false };
  assert.equal(reelMoment(save)?.kind, 'great-save');
  assert.equal(reelMoment({ ...save, dead: true }), null);
  assert.equal(reelMoment({ ...save, landed: false }), null);
  const landing = { together: true, teleported: false, arrived: 245, wait: 20 };
  const dog = { drill: 'parkour', dog_alive: true, landings: [landing], ticks: 290 };
  assert.equal(reelMoment(dog)?.kind, 'mushroom-cute');
  assert.equal(reelMoment({ ...dog, ticks: 900 }), null);
  assert.equal(reelMoment({ ...dog, landings: [{ ...landing, teleported: true }] }), null);
  assert.equal(reelMoment({ drill: 'parkour', completed: true, falls: 3 })?.kind, 'funny');
  assert.equal(reelMoment({ drill: 'parkour', completed: false, falls: 3 }), null);
});

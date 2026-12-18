import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export function mobLeg(here, goal) {
  const delta = goal.map((v, i) => v - here[i]);
  const scale = Math.min(1, 40 / Math.hypot(...delta));
  return delta.map((v, i) => Math.round(here[i] + v * scale));
}

export function mobStep(path, here) {
  const [start, next] = path?.nodes ?? [];
  if (!next || next.unsafe || String(start.pos) !== String(here)) return null;
  const { pos, passage, open } = next;
  if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isInteger)
      || pos.some((v, i) => Math.abs(v - here[i]) > 1) || (pos[0] === here[0] && pos[2] === here[2])) return null;
  if (passage === 'trapdoor') return null;
  if (passage && !open) return ['door', 'gate'].includes(passage) ? { open: pos } : null;
  return { pos };
}

export async function queryMobPath(directory, { to, range = 48 }) {
  if (!Array.isArray(to) || to.length !== 3 || !to.every(Number.isSafeInteger)
      || !Number.isInteger(range) || range < 1 || range > 48) return null;
  const id = randomUUID();
  const temp = join(directory, 'mob-path.input');
  await writeFile(temp, JSON.stringify({ id, to, range }));
  await rename(temp, join(directory, 'mob-path.request'));
  for (let attempt = 0; attempt < 25; attempt++) {
    await delay(20);
    const raw = await readFile(join(directory, 'mob-path.json'), 'utf8').catch(() => null);
    const result = raw && JSON.parse(raw);
    if (result?.id === id) return result;
  }
  return null;
}

// One proposed step per survey. Keep the caller's clock, rejected edges and
// companion checks. A new scout target must not reopen a loop on the same edge.
export function mobRoute() {
  const used = new Set();
  return async (action, here, goals, blocked) => {
    if (!goals?.length) return null;
    const distance = pos => Math.hypot(...pos.map((v, i) => v - here[i]));
    const to = mobLeg(here, [...goals].sort((a, b) => distance(a) - distance(b))[0]);
    const path = await action('mob_path', { to, range: 48 });
    const step = mobStep(path, here);
    if (!step || (!path.reached && !path.partial)) return null;
    const next = step.pos ?? step.open;
    const key = [here, next, Boolean(step.open)].join('/');
    if (used.has(key) || blocked(next)) return null;
    if (path.partial && distance(to) <= Math.hypot(...path.nodes.at(-1).pos.map((v, i) => v - to[i]))) return null;
    used.add(key);
    return step;
  };
}

export function mobPathEnabled(env = process.env) {
  return env.MUSHROOM_MOB_PATH === '1'
    || (env.MUSHROOM_MOB_PATH === undefined && env.MUSHROOM_EXPEDITION_SEGMENT === 'reach-portal-room');
}

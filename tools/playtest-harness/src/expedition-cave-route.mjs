import { hasDrySupport, seesAnyBlock } from './expedition-navigation.mjs';
import { GRAVITY_BLOCK, offset, OPEN_PASSAGE, sameTile, UNSAFE_PASSAGE } from './expedition-mine-route.mjs';

const CARDINAL = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const open = block => !block || OPEN_PASSAGE.test(block);
const footing = block => hasDrySupport(block) && !GRAVITY_BLOCK.test(block);
const distance = (p, q) => Math.hypot(...p.map((value, axis) => value - q[axis]));

export function caveSurvey(cells) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = tile => blocks.get(String(tile));
  const roof = tile => [2, 3, 4].some(dy => footing(at(offset(tile, 0, dy, 0))));
  function touchesHazard(tile) {
    return [tile, offset(tile, 0, 1, 0), ...CARDINAL.flatMap(([dx, dz]) => [
      offset(tile, dx, 0, dz), offset(tile, dx, 1, dz),
    ])].some(pos => /^minecraft:(?:lava|fire|soul_fire|powder_snow)$/.test(at(pos) ?? ''));
  }
  function nextSteps(from, accepts = open) {
    return CARDINAL.flatMap(([dx, dz]) => [-1, 0, 1].map(dy => offset(from, dx, dy, dz)))
      .filter(tile => {
        const dy = tile[1] - from[1];
        return footing(at(offset(tile, 0, -1, 0))) && accepts(at(tile)) && open(at(offset(tile, 0, 1, 0)))
          && (dy <= 0 || open(at(offset(from, 0, 2, 0))))
          && (dy >= 0 || open(at(offset(tile, 0, 2, 0))))
          && !GRAVITY_BLOCK.test(at(offset(tile, 0, 2, 0)) ?? '') && !touchesHazard(tile);
      });
  }
  function returnSteps(from, mark) {
    const steps = nextSteps(from);
    if (steps.some(tile => sameTile(tile, mark))) return [mark];
    // 75mJhy: after drifting off route, use a safe step that connects back to the mark.
    const via = steps.find(step => nextSteps(step).some(tile => sameTile(tile, mark)));
    if (via) return [via, mark];
    // lHK3pJ: after a long retreat, climb a continuous dry stair within the new
    // survey. Leave two blocks of headroom inside its seven-block vertical reach.
    const rise = mark[1] - from[1];
    if (rise < 3 || rise > 5 || Math.abs(mark[0] - from[0]) + Math.abs(mark[2] - from[2]) !== rise) return;
    const queue = [[from]];
    const seen = new Set([String(from)]);
    for (const path of queue) {
      const here = path.at(-1);
      for (const next of nextSteps(here)) {
        if (next[1] !== here[1] + 1 || seen.has(String(next))) continue;
        if (sameTile(next, mark)) return [...path.slice(1), next];
        if (next[1] >= mark[1] || distance(next, mark) >= distance(here, mark)) continue;
        seen.add(String(next));
        queue.push([...path, next]);
      }
    }
  }
  // hMaOy8: prefer the deepest continuous safe descent visible from camp.
  function descentFloor(tile) {
    const lower = nextSteps(tile).filter(next => next[1] < tile[1]);
    return Math.min(tile[1], ...lower.map(descentFloor));
  }
  function opening(from) {
    const queue = [[from]];
    const visited = new Set([String(from)]);
    const choices = [];
    while (queue.length) {
      const route = queue.shift();
      const here = route.at(-1);
      for (const next of nextSteps(here)) {
        const key = String(next);
        if (visited.has(key) || next[1] > from[1]) continue;
        visited.add(key);
        const path = [...route, next];
        const floor = next[1] < from[1] ? descentFloor(next) : next[1];
        if (floor < next[1]) {
          choices.push({ floor, route: path.slice(1), sheltered: roof(next) });
        }
        // EGZSTB: search the connected surface in view, including detours around obstacles.
        if (next[1] === from[1]) queue.push(path);
      }
    }
    choices.sort((a, b) => a.floor - b.floor || Number(b.sheltered) - Number(a.sheltered) || a.route.length - b.route.length);
    return choices[0]?.route;
  }
  // 5fylEL: only consider draining a walkable downhill step with no water feeding it from the sides.
  function wetStep(from) {
    return nextSteps(from, block => block === 'minecraft:water').find(step => {
      const [dx, dz] = [step[0] - from[0], step[2] - from[2]];
      return step[1] < from[1] && [-1, 1].every(sign =>
        at(offset(step, sign * dz, 0, sign * dx)) !== 'minecraft:water');
    });
  }
  function sideSpring(from) {
    // ggbCZF: a single spring can run sideways onto an otherwise sound stair.
    // Leave the step itself clear, and leave open floods alone.
    const wet = tile => at(tile) === 'minecraft:water';
    for (const [dx, dz] of CARDINAL) {
      const lip = offset(from, dx, 0, dz);
      const step = offset(lip, 0, -1, 0);
      if (!wet(lip) || !wet(step) || !open(at(offset(lip, 0, 1, 0)))
          || !footing(at(offset(step, 0, -1, 0))) || touchesHazard(step)) continue;
      const feeds = CARDINAL.map(([x, z]) => offset(lip, x, 0, z)).filter(wet);
      if (feeds.length === 1 && !sameTile(feeds[0], offset(lip, dx, 0, dz))
          && footing(at(offset(feeds[0], 0, -1, 0)))) return feeds[0];
    }
  }
  function gravelFace(from) {
    for (const [dx, dz] of CARDINAL) {
      const face = offset(from, dx, 0, dz);
      // pcYaKr: Clear gravel when the usual footing check finds a step beyond it.
      if (!GRAVITY_BLOCK.test(at(face) ?? '') || !open(at(offset(face, 0, 1, 0)))
          || GRAVITY_BLOCK.test(at(offset(face, 0, 2, 0)) ?? '') || touchesHazard(face)
          || !footing(at(offset(face, 0, -1, 0)))) continue;
      if (!nextSteps(face).some(([x, , z]) => x === face[0] + dx && z === face[2] + dz)) continue;
      return face;
    }
  }
  function hazard(from) {
    const near = cells.filter(({ x, y, z }) => distance([x, y, z], from) <= 6);
    if (near.some(({ b }) => b === 'minecraft:sculk_shrieker')) return 'sculk shrieker nearby';
    // igSue8, fyMvUm: ordinary sculk in a separate cave is hidden by the wall between us.
    if (near.some(({ x, y, z, b }) => /^minecraft:(?:sculk|sculk_sensor|sculk_catalyst)$/.test(b)
      && open(at([x, y + 1, z])) && (b !== 'minecraft:sculk'
        || seesAnyBlock([[x, y, z]], (...pos) => at(pos), from)))) return 'deep dark nearby';
    const priorities = [['lava', 'lava nearby'], ['water', 'water nearby'], ['gravel', 'gravel nearby']];
    return priorities.find(([name]) => near.some(({ b }) => b === `minecraft:${name}`))?.[1] ?? '';
  }
  return { at, roof, nextSteps, returnSteps, opening, gravelFace, sideSpring, wetStep, hazard };
}

export function rightWallTorch(cells, from, heading) {
  const [dx, dz] = heading;
  const [rx, rz] = [-dz, dx];
  const incoming = rx === 1 ? 'west' : rx === -1 ? 'east' : rz === 1 ? 'north' : 'south';
  const { at } = caveSurvey(cells);
  for (const shift of [0, -1]) {
    for (const width of [1, 2]) {
      const wall = offset(from, dx * shift + rx * width, 1, dz * shift + rz * width);
      const torch = offset(wall, -rx, 0, -rz);
      if (footing(at(wall)) && open(at(torch)) && !at(torch)?.includes('torch')
          && !UNSAFE_PASSAGE.test(at(offset(torch, 0, -1, 0)) ?? '')) {
        return { wall, torch, face: incoming };
      }
    }
  }
}

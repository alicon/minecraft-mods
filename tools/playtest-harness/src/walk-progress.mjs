import { dryStepKey } from './expedition-navigation.mjs';

const progress = new WeakMap();
const MIN_GAIN = 0.5;
const MAX_STEPS = 8;
const MAX_MS = 20_000;

export function terrainBlocked(result) {
  return /\bblocked by .+ \((?:feet|head)\)/i.test(result?.reason ?? '');
}

export function walkResult(result) {
  return terrainBlocked(result) && result.arrived ? { ...result, arrived: false } : result;
}

function coordinates(position) {
  const values = Array.isArray(position) ? position : [position?.x, position?.y, position?.z];
  return values.length === 3 && values.every(Number.isFinite) ? values : null;
}

const tile = position => position.map(Math.floor);
const distance = (from, goal) => Math.min(...goal.map(([x, y, z]) =>
  Math.hypot(x + 0.5 - from[0], y - from[1], z + 0.5 - from[2])));

/** Use one state per route's rejection set. A waypoint is only a local step. */
export function observeWalk(rejected, start, result, goal, now = performance.now()) {
  const from = coordinates(start);
  const to = coordinates(result?.position);
  const goals = Array.isArray(goal?.[0]) ? goal : goal ? [goal] : [];
  const blocked = terrainBlocked(result);
  if (!from || !to) return blocked ? { ...result, arrived: false } : result;
  const key = goals.map(String).sort().join('|');
  let state = progress.get(rejected);
  const startCell = tile(from);
  const endCell = tile(to);
  const endKey = String(endCell);
  // A fall, teleport, recovery move, or new objective starts a new comparison.
  if (state?.key !== key || Math.hypot(...state.last.map((value, axis) => value - from[axis])) > 2) {
    state = { key, last: from, anchor: from, best: distance(from, goals), bestAt: now, began: now, steps: 0,
      cells: new Set([String(startCell)]), edges: new Set() };
    progress.set(rejected, state);
  }
  const left = distance(to, goals);
  if (!blocked && result?.arrived && left <= MIN_GAIN) {
    resetWalkProgress(rejected);
    return result;
  }
  const improved = left <= state.best - MIN_GAIN && Number.isFinite(left);
  if (improved) state.bestAt = now;
  const changedCell = endKey !== String(startCell);
  const revisited = changedCell && state.cells.has(endKey);
  // A real detour can briefly increase the distance to the goal.
  const leftPocket = changedCell && !revisited && to.some((value, axis) => Math.abs(value - state.anchor[axis]) > 3);
  if (improved || leftPocket || (!goals.length && changedCell && !revisited)) {
    state.best = Math.min(state.best, left);
    state.began = now;
    state.steps = 0;
    state.anchor = to;
    if (!leftPocket && improved) state.cells = new Set([String(startCell)]);
    state.edges.clear();
  } else {
    state.steps++;
  }
  state.last = to;
  state.cells.add(endKey);
  if (changedCell) state.edges.add(dryStepKey(startCell, endCell));
  const trapped = !improved && !leftPocket && (revisited || state.steps >= MAX_STEPS || now - state.began >= MAX_MS);
  const goalStallMs = trapped && goals.length && now - state.bestAt >= MAX_MS ? now - state.bestAt : 0;
  if (trapped) {
    for (const edge of state.edges) rejected.add(edge);
    if (goalStallMs) {
      console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_goal_stall',
        seconds: goalStallMs / 1000, best: state.best, remaining: left }));
    }
  }
  if (!trapped && !blocked) return result;
  return { ...result, arrived: false, ...(trapped ? { trapped: true, goalStallMs } : {}) };
}

export function resetWalkProgress(rejected) {
  progress.delete(rejected);
}

/** Same receipt definition as postmortem.py, for short trials scored in the client. */
export function movementShare(samples, goalStallMs = 0) {
  let left = 0;
  const moves = [];
  const windows = [];
  let elapsed = 0;
  for (const { started, ended, position } of samples) {
    elapsed += Math.max(0, ended - started);
    const point = coordinates(position);
    if (!point) continue;
    if (moves.length && started - moves.at(-1).ended >= 30_000) left = moves.length;
    const right = moves.length;
    moves.push({ started, ended, point });
    for (;;) {
      const pocket = moves.slice(left);
      const contained = point.every((_, i) => {
        const axis = pocket.map(move => move.point[i]);
        return Math.max(...axis) - Math.min(...axis) <= 3;
      });
      if (contained) break;
      left++;
    }
    if (right - left < 2 || ended - moves[left].started < 30_000) continue;
    if (windows.length && left <= windows.at(-1)[1]) windows.at(-1)[1] = right;
    else windows.push([left, right]);
  }
  if (moves.length && goalStallMs >= MAX_MS) {
    const since = moves.at(-1).ended - goalStallMs;
    windows.push([moves.findIndex(move => move.ended >= since), moves.length - 1]);
  }
  const covered = [];
  for (const [start, end] of windows.sort((a, b) => a[0] - b[0])) {
    if (covered.length && start <= covered.at(-1)[1]) covered.at(-1)[1] = Math.max(end, covered.at(-1)[1]);
    else covered.push([start, end]);
  }
  const trapped = covered.reduce((total, [start, end]) => total
    + moves.slice(start, end + 1).reduce((sum, move) => sum + move.ended - move.started, 0), 0);
  return { movement_seconds: elapsed / 1000, trapped_seconds: trapped / 1000,
    trapped_share: elapsed ? trapped / elapsed : null };
}

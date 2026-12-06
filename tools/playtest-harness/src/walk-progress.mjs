import { AsyncLocalStorage } from 'node:async_hooks';
import { dryStepKey } from './expedition-navigation.mjs';

const progress = new WeakMap();
const MIN_GAIN = 0.5;
export const STALL_MS = 20_000;
const handoffs = new AsyncLocalStorage();
let nextRoute = 0;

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

// The scope stays active during surveys and recovery as well as the walk itself.
export function withWalkHandoff(rejected, run) {
  return handoffs.run({ rejected }, run);
}

export function walkHandoff() {
  return handoffs.getStore();
}

export function setWalkHandoffGoal(goals) {
  const handoff = walkHandoff();
  if (handoff && goals?.length) handoff.goals = goals;
}

export function handoffCanRetry(handoff) {
  return handoff.failedRevision === undefined
    || (progress.get(handoff.rejected)?.revision ?? 0) !== handoff.failedRevision;
}

export function takeStalledHandoff() {
  const handoff = walkHandoff();
  if (!handoff?.needsRecovery) return false;
  handoff.needsRecovery = false;
  return true;
}

/** One clock per final goal. Taking a local step or leaving an area does not refresh it. */
export function observeWalk(rejected, start, result, goal, now = performance.now(), began = now, stopOnRevisit = true) {
  const from = coordinates(start);
  const to = coordinates(result?.position);
  const goals = Array.isArray(goal?.[0]) ? goal : goal ? [goal] : [];
  if (!from || !to || !goals.length) return walkResult(result);
  const key = goals.map(String).sort().join('|');
  let state = progress.get(rejected);
  const startCell = tile(from);
  const endCell = tile(to);
  if (state?.key !== key) {
    state = { key, route: ++nextRoute, revision: 0, best: distance(from, goals), bestAt: began,
      credited: distance(from, goals), cells: new Set([String(startCell)]), edges: new Set() };
    progress.set(rejected, state);
  }
  const remaining = distance(to, goals);
  state.best = Math.min(state.best, remaining, distance(from, goals));
  const gained = state.best <= state.credited - MIN_GAIN;
  const reached = remaining <= MIN_GAIN && result?.arrived && !terrainBlocked(result);
  const changedCell = String(endCell) !== String(startCell);
  const revisited = changedCell && state.cells.has(String(endCell));
  if (gained || reached) {
    state.credited = state.best;
    state.bestAt = now;
    state.revision++;
    state.cells = new Set([String(startCell)]);
    state.edges.clear();
  }
  state.cells.add(String(endCell));
  if (changedCell) state.edges.add(dryStepKey(startCell, endCell));
  const withoutProgressMs = Math.max(0, now - state.bestAt);
  const trapped = !gained && !reached && (stopOnRevisit && revisited || withoutProgressMs >= STALL_MS);
  if (trapped) for (const edge of state.edges) rejected.add(edge);
  const goalProgress = { route: state.route, revision: state.revision, best: state.best,
    remaining, withoutProgressMs, gained: gained || reached };
  if (reached) progress.delete(rejected);
  return { ...walkResult(result), ...(trapped ? { arrived: false, trapped: true } : {}), goalProgress };
}

export async function walkTowardGoal(action, args, rejected, start, goal) {
  const began = performance.now();
  const handoff = walkHandoff();
  const before = handoff?.driveMs ?? 0;
  const result = await action('go_to', args);
  const watcherMs = (handoff?.driveMs ?? 0) - before;
  const observedAt = performance.now();
  const watched = observeWalk(rejected, start, result, goal, observedAt, began);
  if (watched?.goalProgress) {
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_goal_sample',
      ...watched.goalProgress, elapsedMs: Math.max(0, Math.round(observedAt - began - watcherMs)) }));
  }
  return watched;
}

/** Terrain changed. Allow a new plan without mistaking the change for distance gained. */
export function resetWalkProgress(rejected) {
  const state = progress.get(rejected);
  state?.cells.clear();
  state?.edges.clear();
}

export function movementShare(samples) {
  const stretches = new Map();
  let elapsed = 0;
  for (const { route, revision, withoutProgressMs, elapsedMs, gained } of samples) {
    elapsed += elapsedMs;
    if (gained) continue;
    const key = `${route}:${revision}`;
    const stretch = stretches.get(key) ?? { elapsedMs: 0, noGainMs: 0 };
    stretch.elapsedMs += elapsedMs;
    stretch.noGainMs = Math.max(stretch.noGainMs, withoutProgressMs);
    stretches.set(key, stretch);
  }
  const trapped = [...stretches.values()].filter(stretch => stretch.noGainMs >= STALL_MS)
    .reduce((seconds, stretch) => seconds + stretch.elapsedMs, 0);
  return { movement_seconds: elapsed / 1000, trapped_seconds: trapped / 1000,
    trapped_share: elapsed ? trapped / elapsed : null };
}

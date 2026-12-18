import { AsyncLocalStorage } from 'node:async_hooks';
import { dryStepKey } from './expedition-navigation.mjs';

const progress = new WeakMap();
const observationRoutes = new WeakMap();
const MIN_GAIN = 0.5;
export const STALL_MS = 20_000;
const handoffs = new AsyncLocalStorage();
const walkRecovery = new AsyncLocalStorage();

export const duringWalkRecovery = () => walkRecovery.getStore() === true;
export const withWalkRecovery = run => walkRecovery.run(true, run);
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
const distance = (from, goals) => Math.min(...goals.map(([x, y, z]) =>
  Math.hypot(x - from[0], y - from[1], z - from[2])));

export function movingWalkGoal(entity) {
  const identity = entity?.uuid ?? entity?.id;
  return identity == null ? undefined : { identity, position: entity.pos };
}

function walkGoal(goal) {
  if (!goal || Array.isArray(goal) && !goal.length) return null;
  if (goal.identity != null) {
    const position = coordinates(goal.position);
    return position && { key: `entity:${goal.identity}`, points: [position], moving: true };
  }
  const tiles = Array.isArray(goal[0]) ? goal : [goal];
  const points = tiles.map(coordinates);
  if (!points.length || points.some(point => !point)) return null;
  return { key: tiles.map(String).sort().join('|'), points: points.map(([x, y, z]) => [x + 0.5, y, z + 0.5]) };
}

// The scope stays active during surveys and recovery as well as the walk itself.
export function withWalkHandoff(rejected, run) {
  return handoffs.run({ rejected }, run);
}

export function walkHandoff() {
  return handoffs.getStore();
}

export function setWalkHandoffGoal(goals, { known = true } = {}) {
  const handoff = walkHandoff();
  if (!handoff) return;
  handoff.known = known && Boolean(goals?.length);
  if (walkGoal(goals)?.key !== walkGoal(handoff.goals)?.key) {
    handoff.failedRevision = undefined;
    handoff.needsRecovery = false;
  }
  handoff.goals = goals?.length ? goals : undefined;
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
  const target = walkGoal(goal);
  if (!from || !to || !target) return walkResult(result);
  const { key, points, moving } = target;
  const beganDistance = distance(from, points);
  let state = progress.get(rejected);
  const startCell = tile(from);
  const endCell = tile(to);
  if (state?.key !== key) {
    state = { key, route: ++nextRoute, revision: 0, best: beganDistance, bestAt: began,
      credited: beganDistance, cells: new Set([String(startCell)]), edges: new Set() };
    progress.set(rejected, state);
  }
  const remaining = distance(to, points);
  const closed = beganDistance - remaining;
  // Motion of the target alone cannot count as progress in the player's walk.
  if (moving) {
    if (closed > 0.05) state.best = Math.min(state.best, remaining);
  } else {
    state.best = Math.min(state.best, remaining, beganDistance);
  }
  const gained = state.best <= state.credited - MIN_GAIN;
  const reached = remaining <= MIN_GAIN && result?.arrived && !terrainBlocked(result);
  const changedCell = String(endCell) !== String(startCell);
  const revisited = changedCell && state.cells.has(String(endCell));
  if (gained || reached) {
    state.credited = state.best;
    state.bestAt = now;
    state.replannedAt = undefined;
    state.revision++;
    state.cells = new Set([String(startCell)]);
    state.edges.clear();
  }
  state.cells.add(String(endCell));
  if (changedCell) state.edges.add(dryStepKey(startCell, endCell));
  const withoutProgressMs = Math.max(0, now - state.bestAt);
  const planAt = state.replannedAt ?? state.bestAt;
  const trapped = !gained && !reached && (stopOnRevisit && revisited || now - planAt >= STALL_MS);
  if (trapped) for (const edge of state.edges) rejected.add(edge);
  const goalProgress = { route: state.route, revision: state.revision, best: state.best,
    remaining, withoutProgressMs, gained: gained || reached };
  if (reached) progress.delete(rejected);
  return { ...walkResult(result), ...(trapped ? { arrived: false, trapped: true } : {}), goalProgress };
}

export async function walkTowardGoal(action, args, rejected, start, goal, { observeOnly = false } = {}) {
  let route = rejected;
  if (observeOnly) {
    // A paired control uses the same meter without writing to the driver's rejected edges.
    if (!observationRoutes.has(rejected)) observationRoutes.set(rejected, new Set());
    route = observationRoutes.get(rejected);
  }
  const began = performance.now();
  const handoff = walkHandoff();
  const before = handoff?.driveMs ?? 0;
  const result = await action('go_to', args);
  const watcherMs = (handoff?.driveMs ?? 0) - before;
  const observedAt = performance.now();
  const scentMs = action.scentTravelMs?.() ?? 0;
  const watched = observeWalk(route, start, result, goal, observedAt - scentMs, began - scentMs);
  if (watched?.goalProgress) {
    console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_goal_sample',
      ...watched.goalProgress, elapsedMs: Math.max(0, Math.round(observedAt - began - watcherMs)) }));
  }
  return observeOnly ? result : watched;
}

/** Credit a fresh scent lead without changing the measured distance to the final goal. */
export function creditScentTravel(rejected, now = performance.now(), landing) {
  const state = progress.get(rejected);
  if (!state) return false;
  // AuwrWy: following Mushroom back to the same wall cannot erase the walk away from it.
  if (landing && state.cells.has(String(tile(landing)))) return false;
  state.bestAt = now;
  state.replannedAt = undefined;
  state.revision++;
  state.cells.clear();
  state.edges.clear();
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'walk_scent_progress',
    route: state.route, revision: state.revision, best: state.best }));
  return true;
}

/** A verified opening allows one new plan until another real gain is measured. */
export function resetWalkProgress(rejected, { terrainChanged = false, now = performance.now() } = {}) {
  if (terrainChanged) {
    for (const key of rejected) {
      if (key.startsWith('stair-detour:fallback:')) rejected.delete(key);
    }
  }
  const state = progress.get(rejected);
  if (!state) return;
  state.cells.clear();
  state.edges.clear();
  if (terrainChanged) state.replannedAt ??= now;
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

/** The surveyed tiles the current walk is heading for, when they are known rather than a scouting guess. */
export function knownWalkGoals() {
  const handoff = walkHandoff();
  return handoff?.known && Array.isArray(handoff.goals?.[0]) ? handoff.goals : undefined;
}

import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { handoffCanRetry, observeWalk, STALL_MS } from './walk-progress.mjs';

export const requestName = 'watcher-wheel.json';
export const grantName = 'watcher-wheel-granted.json';
export const bridgeName = 'bridge.json';
const HEARTBEAT_MS = 30_000;
const MAX_WHEEL_MS = 45_000;
// Leave one poll for timer drift, revoking the grant and stopping held input.
const POLL_MS = 500;
const RETURN_AFTER_MS = STALL_MS - POLL_MS;
const controllerWheel = new AsyncLocalStorage();

export const withControllerWheel = (reason, work) => controllerWheel.run(reason, work);
export const controllerWheelReason = () => controllerWheel.getStore();

/** Let the live watcher open its own session on this run's loopback bridge. */
export async function shareBridge(report, port, token) {
  const pending = join(report, `.${bridgeName}.${process.pid}`);
  await writeFile(pending, JSON.stringify({ port, token }), { mode: 0o600 });
  await rename(pending, join(report, bridgeName));
}

async function current(path, now) {
  try {
    const request = JSON.parse(await readFile(path, 'utf8'));
    return now() - Date.parse(request?.at) <= HEARTBEAT_MS ? request : null;
  } catch {
    return null;
  }
}

/**
 * A player finishes the bite before reaching for another item. The watcher can hand back mid-use (a 32-tick eat), and
 * the bridge keeps holding use on whatever is in hand, so the controller waits for the held use to end before it acts
 * (5gnMeW: the wheel timed out with useTicksLeft 19 on cooked beef, the refuge swapped a water bucket into that hand,
 * the held use poured it on the end stone, and hold() asserted water_bucket against an empty bucket).
 */
export async function letHeldUseFinish(observe, { wait = sleep, maxPolls = 40 } = {}) {
  for (let poll = 0; poll < maxPolls; poll++) {
    if (!((await observe())?.agent?.useTicksLeft > 0)) return poll;
    await wait(50);
  }
  return maxPolls;
}

/** The controller owns the lease and measures a scoped takeover independently of the watcher. */
export function watcherWheel(report, {
  now = Date.now, monotonic = () => performance.now(), wait = sleep, log = row => console.log(JSON.stringify(row)),
} = {}) {
  const request = join(report, requestName);
  const grant = join(report, grantName);
  let handled;
  const record = (state, fields) => log({ at: new Date(now()).toISOString(), action: 'watcher_wheel', state, ...fields });
  return async function yieldIfAsked(handoff, bridge) {
    const asked = await current(request, now);
    if (!asked) return false;
    // A timestamp identifies an older request locally. Its grant still carries a null id.
    const key = asked.id ?? asked.at;
    if (key === handled) return false;
    handled = key;
    const id = asked.id ?? null;
    const reserve = controllerWheelReason();
    if (reserve) {
      record('declined', { reason: reserve });
      return false;
    }
    const deny = async reason => {
      await writeFile(grant, JSON.stringify({ id, denied: reason }), { mode: 0o600 });
      await unlink(request).catch(() => {});
      return false;
    };
    if (handoff && asked.walk_contract !== 1) return false;
    if (handoff && (!handoff.goals || !handoffCanRetry(handoff))) {
      return deny(handoff.goals ? 'Rules is recovering this route' : 'The approach is not surveyed yet');
    }
    const observe = async (timeout = 800) => {
      const player = await bridge('observe', timeout).catch(() => null);
      return player?.inWorld && !player.dead ? player : null;
    };
    let player = handoff ? await observe() : null;
    if (handoff && !player?.position) return deny('The controller could not verify the current footing');
    const started = now();
    const sample = previous => observeWalk(handoff.rejected, previous.position, { position: player.position },
      handoff.goals, monotonic(), monotonic(), false)?.goalProgress;
    let measured = handoff ? sample(player) : null;
    if (handoff && !measured) return deny('The controller could not measure the approach');
    let lastGain = started;
    const initialBest = measured?.best;
    const initialRevision = measured?.revision;
    const contract = measured ? { kind: 'walk', goals: handoff.goals, position: player.position,
      best: initialBest, stalledAfterSeconds: STALL_MS / 1000 } : undefined;
    await writeFile(grant, JSON.stringify({ at: new Date(started).toISOString(), id, contract }), { mode: 0o600 });
    record('yielded', { id, intent: String(asked.intent ?? '').slice(0, 300), ...(contract && { contract }) });
    let reason = 'hand_back';
    for (;;) {
      const live = await current(request, now);
      if (!live || (live.id ?? null) !== id) break;
      const elapsed = now() - started;
      if (elapsed >= MAX_WHEEL_MS || (contract && now() - lastGain >= RETURN_AFTER_MS)) {
        reason = elapsed >= MAX_WHEEL_MS ? 'time_limit' : 'no_progress';
        break;
      }
      const remaining = () => Math.min(MAX_WHEEL_MS - (now() - started), RETURN_AFTER_MS - (now() - lastGain));
      await wait(contract ? Math.max(0, Math.min(POLL_MS, remaining())) : POLL_MS);
      if (contract && remaining() > 0) {
        const observed = await observe(Math.min(800, Math.max(1, Math.ceil(remaining()))));
        if (remaining() <= 0) continue;
        if (!observed?.position) continue;
        const before = player;
        player = observed;
        measured = sample(before) ?? measured;
        if (measured.gained) lastGain = now();
        if (measured.remaining <= 0.5 && player.onGround) {
          reason = 'goal_reached';
          break;
        }
      }
    }
    const ended = now();
    await unlink(grant).catch(() => {});
    if (contract && reason === 'hand_back') {
      const observed = await observe();
      if (observed?.position) {
        const before = player;
        player = observed;
        measured = sample(before) ?? measured;
      }
    }
    if (contract && reason !== 'hand_back') await bridge('stop', 2_000).catch(() => {});
    if ((await current(request, now))?.id === asked.id) await unlink(request).catch(() => {});
    const seconds = (ended - started) / 1000;
    if (contract) {
      handoff.driveMs = (handoff.driveMs ?? 0) + ended - started;
      if (reason !== 'goal_reached' && (reason === 'no_progress' || measured.revision === initialRevision)) {
        handoff.failedRevision = measured.revision;
        handoff.needsRecovery = true;
      }
    }
    record('resumed', { id, seconds, reason, ...(contract && {
      watcher_drive_seconds: seconds, watcher_progress: Math.max(0, initialBest - measured.best),
      goal_best_before: initialBest, goal_best_after: measured.best,
    }) });
    return true;
  };
}

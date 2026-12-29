import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { withScentTargets } from './expedition-scent-follow.mjs';
import { doIdleWork, safeIdleWork } from './expedition-idle-work.mjs';

export const IDLE_TICKS = 80;
const LEASH = 16;
const interrupted = Symbol('idle work yielded');
const timedInput = new Set(['go_to', 'break_block', 'look']);
const hintKinds = new Set(['idle', 'long_idle', 'wall_stare', 'repeated_block', 'repeated_action', 'oscillation']);
const point = ({ position }) => [position.x, position.y, position.z];
const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));

// Keep the pause anchored where the player stopped, even when Mushroom picks up a scent.
export function pauseBetweenObjectives(action) {
  return withScentTargets([], async () => {
    const pose = await action('observe');
    await action.idlePulse('between-objectives', pose, { leash: 3, due: pose?.gameTime + 22 });
  });
}

function madeProgress(name, result) {
  if (name === 'break_block') return result?.broken === true;
  if (name === 'place_block') return result?.placed === true;
  if (name === 'craft') return result?.crafted > 0;
  if (name === 'transfer_items') return result?.moved > 0;
  if (name === 'attack_entity') return result?.attackStrength > 0;
  if (name === 'interact_block' || name === 'interact_entity') return result?.success === true;
  if (name === 'use_item') return result?.completed === true || result?.success === true;
  return false;
}

export function createIdleDetector() {
  let anchor;
  let tick;
  let progressed = false;
  return {
    see(name, result) {
      if (name !== 'observe') {
        progressed ||= madeProgress(name, result);
        return;
      }
      if (!safeIdleWork(result) || !result.position || !point(result).every(Number.isFinite)) {
        anchor = undefined;
        return;
      }
      const spot = point(result);
      if (!anchor || progressed || result.gameTime < tick || distance(spot, anchor.spot) >= 0.35) {
        anchor = { spot, tick: result.gameTime };
        progressed = false;
      }
      tick = result.gameTime;
    },
    isIdle(pose) {
      return Boolean(anchor && !progressed && pose?.position && safeIdleWork(pose)
        && pose.gameTime - anchor.tick >= IDLE_TICKS && distance(point(pose), anchor.spot) < 0.35);
    },
    restart(pose) {
      anchor = safeIdleWork(pose) ? { spot: point(pose), tick: pose.gameTime } : undefined;
      tick = pose?.gameTime;
      progressed = false;
    },
  };
}

async function recentRows(path) {
  const file = await open(path).catch(() => null);
  if (!file) return [];
  try {
    const { size } = await file.stat();
    const offset = Math.max(0, size - 65_536);
    const buffer = Buffer.alloc(size - offset);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    return buffer.toString('utf8', 0, bytesRead).split('\n').slice(offset ? 1 : 0, -1).flatMap(line => {
      try {
        const row = JSON.parse(line);
        return row && typeof row === 'object' ? [row] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  } finally {
    await file.close();
  }
}

export async function idleNotice(report, now = Date.now()) {
  if (!report) return;
  const files = await Promise.all(['watcher.jsonl', 'actions.jsonl'].map(name => recentRows(join(report, name))));
  const candidates = [files[0].at(-1), ...files[1]].flatMap(row => {
    const at = Date.parse(row?.observed_at ?? row?.at);
    if (!(at <= now && now - at < 20_000)) return [];
    const hints = row.action === 'noticed' ? [row] : Array.isArray(row.noticed) ? row.noticed : [];
    const hint = hints.find(item => typeof item?.kind === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(item.kind)
      && (item.stuck === true || hintKinds.has(item.kind.replaceAll('-', '_'))));
    return hint ? [{ kind: hint.kind, at }] : [];
  });
  return candidates.reduce((latest, row) => !latest || row.at > latest.at ? row : latest, undefined);
}

export function createIdleController(action, { report, enabled = () => process.env.MUSHROOM_EXPEDITION_IDLE_WORK !== '0',
  notice = () => idleNotice(report) } = {}) {
  const detector = createIdleDetector();
  let busy = false;
  let lastAttempt = -Infinity;
  // d4laSP: waiting for bed, the player cut a log, stood four seconds, then cut the next, eight times over.
  // The four still seconds are for starting work. A player who just got something done takes the next chore.
  let productive;
  return {
    observe: detector.see,
    restart(pose) {
      productive = undefined;
      detector.restart(pose);
    },
    async pulse(activity, pose, { anchor = pose?.position && point(pose), due = pose?.gameTime + 70,
      leash = LEASH, tried = new Set(), ready, signal, lookOnly = false, gatherSupplies = true,
      housePlanks = 0, stop = action } = {}) {
      const working = productive?.activity === activity && pose?.gameTime - productive.tick < IDLE_TICKS
        && safeIdleWork(pose);
      if (!enabled() || busy || !anchor || !(working || detector.isIdle(pose))
          || pose.gameTime - lastAttempt < 15) return;
      busy = true;
      try {
        if (signal?.aborted || await ready?.()) return;
        lastAttempt = pose.gameTime;
        const hint = await notice();
        const input = async (name, args) => {
          if (signal?.aborted || await ready?.()) throw interrupted;
          if (!signal || !timedInput.has(name)) return action(name, args);
          let finished = false;
          let cancellation;
          const cancel = () => {
            if (!finished) cancellation = Promise.resolve().then(() => stop('stop')).catch(() => {});
          };
          signal.addEventListener('abort', cancel, { once: true });
          try {
            if (signal.aborted) throw interrupted;
            return await action(name, args);
          } finally {
            finished = true;
            signal.removeEventListener('abort', cancel);
            await cancellation;
          }
        };
        input.idleCompanion = action.idleCompanion;
        // TThgP7: check passage light before digging during idle work too.
        input.lightAtWaypoint = action.lightAtWaypoint;
        const job = await doIdleWork(input, pose, {
          activity, anchor, due, leash: Math.max(0, Math.min(LEASH, leash)), tried, lookOnly, gatherSupplies, housePlanks,
          surveyFirst: hint && hint.kind !== 'idle' && hint.kind !== 'long_idle',
        });
        productive = job && (job.broken || job.gathered > 0 || job.mined > 0 || job.planted)
          ? { activity, tick: pose.gameTime } : undefined;
        if (job) await action.reportIdleWork?.(activity, { ...job, ...(hint && { noticed: hint.kind }) }, pose.gameTime);
        return job;
      } catch (error) {
        if (error !== interrupted) throw error;
      } finally {
        busy = false;
      }
    },
  };
}

/** Keep a known deadline or readiness check outside the job runner. */
export async function scheduledIdleWait(action, start, {
  activity, due, ready, canContinue, wallDeadline = Infinity, anchor = point(start), leash = 3, delay = sleep,
}) {
  const local = createIdleController(action, { notice: async () => undefined });
  const restart = action.idleRestart ?? local.restart;
  const see = action.idleObserve ?? local.observe;
  const pulse = action.idlePulse ?? local.pulse;
  restart(start);
  const tried = new Set();
  let pose;
  for (;;) {
    pose = await action('observe');
    see('observe', pose);
    if (!safeIdleWork(pose) || pose.gameTime >= due - 12 || performance.now() >= wallDeadline
        || canContinue && !await canContinue() || await ready?.()) return pose;
    const job = await pulse(activity, pose, { anchor, due, tried, leash, ready });
    if (!job) await delay(450);
  }
}

/** Yield native input only while the main operation is a read or is waiting on an external reply. */
export async function waitForIdleReply(action, operation, { activity, start, delay = sleep, stop } = {}) {
  if (!action.idlePulse || start && !safeIdleWork(start)
      || process.env.MUSHROOM_EXPEDITION_IDLE_WORK === '0') return operation();
  const signal = new AbortController();
  const done = Promise.resolve().then(operation).finally(() => signal.abort());
  const result = done.then(value => ({ value }), error => ({ error, failed: true }));
  if (start) action.idleObserve?.('observe', start);
  let anchor = start?.position && point(start);
  const tried = new Set();
  while (!signal.signal.aborted) {
    const ready = await Promise.race([result, delay(450).then(() => null)]);
    if (ready || signal.signal.aborted) break;
    const pose = await action('observe');
    if (signal.signal.aborted) break;
    if (pose?.position) anchor ??= point(pose);
    await action.idlePulse(activity, pose, { anchor, tried, leash: 0, lookOnly: true, signal: signal.signal, stop });
  }
  const output = await result;
  if (output.failed) throw output.error;
  return output.value;
}

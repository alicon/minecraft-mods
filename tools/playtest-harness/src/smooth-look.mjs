// Smooth camera: the bridge's `look` snaps instantly, which is jarring to watch. This eases big turns
// into small steps a tick or so apart, like a person moving a mouse. Only absolute yaw/pitch looks are
// eased; `look { at }` is left to the bridge.
import { setTimeout as sleep } from 'node:timers/promises';

const wrap = degrees => ((degrees + 540) % 360) - 180;

export function easeSteps(from, to, maxStep = 15) {
  const yawDelta = to.yaw === undefined ? 0 : wrap(to.yaw - from.yaw);
  const pitchDelta = to.pitch === undefined ? 0 : to.pitch - from.pitch;
  const count = Math.max(1, Math.ceil(Math.max(Math.abs(yawDelta), Math.abs(pitchDelta)) / maxStep));
  return Array.from({ length: count }, (_, index) => {
    const t = (index + 1) / count;
    const eased = t * t * (3 - 2 * t); // smoothstep: slow in, slow out
    return {
      ...(to.yaw === undefined ? {} : { yaw: wrap(from.yaw + yawDelta * eased) }),
      ...(to.pitch === undefined ? {} : { pitch: from.pitch + pitchDelta * eased }),
    };
  });
}

/** Wraps an action function so absolute `look` calls ease instead of snapping. */
export function withSmoothLook(action, { maxStep = 15, stepMs = 50 } = {}) {
  return async (name, args = {}) => {
    if (name !== 'look' || args.at || (args.yaw === undefined && args.pitch === undefined)) return action(name, args);
    const pose = await action('observe');
    if (!Number.isFinite(pose?.yaw) || !Number.isFinite(pose?.pitch)) return action(name, args);
    let result;
    for (const step of easeSteps({ yaw: pose.yaw, pitch: pose.pitch }, args, maxStep)) {
      result = await action('look', { ...args, ...step });
      await sleep(stepMs);
    }
    return result;
  };
}

// Smooth camera: the bridge's `look` teleports the view, which reads as a robot. The goal is continuity,
// not slowness: a kid can flick 180° in a blink, but the view passes through the angles in between.
// So turns are fast (a frame or so per step, ~35° steps) with an eased start and stop. Only absolute
// yaw/pitch looks are eased; `look { at }` is left to the bridge.
import { setTimeout as sleep } from 'node:timers/promises';

const wrap = degrees => ((degrees + 540) % 360) - 180;

export function easeSteps(from, to, maxStep = 35) {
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
export function withSmoothLook(action, { maxStep = 35, stepMs = 16 } = {}) {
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

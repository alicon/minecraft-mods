import { setTimeout as sleep } from 'node:timers/promises';

const shortestYaw = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;

export function easeSteps(from, to, maxStep = 35) {
  const yawDelta = to.yaw === undefined ? 0 : shortestYaw(to.yaw - from.yaw);
  const pitchDelta = to.pitch === undefined ? 0 : to.pitch - from.pitch;
  const degrees = Math.max(Math.abs(yawDelta), Math.abs(pitchDelta));
  // Smoothstep's steepest part moves 1.5 times as fast as its average.
  const count = degrees <= maxStep ? 1 : Math.ceil(degrees * 1.5 / maxStep);
  return Array.from({ length: count }, (_, index) => {
    const t = (index + 1) / count;
    const eased = t * t * (3 - 2 * t);
    return {
      ...(to.yaw === undefined ? {} : { yaw: shortestYaw(from.yaw + yawDelta * eased) }),
      ...(to.pitch === undefined ? {} : { pitch: from.pitch + pitchDelta * eased }),
    };
  });
}

export function withSmoothLook(action, {
  maxStep = 35, stepMs = 16, immediate = () => false, direct = action,
} = {}) {
  return async (name, args = {}) => {
    const angles = [args.yaw, args.pitch].filter(value => value !== undefined);
    if (immediate(name)) return direct(name, args);
    if (name !== 'look' || args.at !== undefined || args.entityId !== undefined
        || !angles.length || !angles.every(Number.isFinite)) return action(name, args);
    const pose = await action('observe');
    if (!Number.isFinite(pose?.yaw) || !Number.isFinite(pose?.pitch)) return action(name, args);
    const steps = easeSteps(pose, args, maxStep);
    let result;
    for (const [index, step] of steps.entries()) {
      if (index > 0 && stepMs > 0) await sleep(stepMs);
      result = await direct('look', { ...args, ...step });
      if (result == null) return result;
    }
    return result;
  };
}

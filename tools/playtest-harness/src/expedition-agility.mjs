// Shared steering and jump inputs for Survival locomotion and the skill dojo.
import { readFileSync } from 'node:fs';
import { easeSteps } from './smooth-look.mjs';

export const AGILITY = Object.freeze(JSON.parse(readFileSync(new URL('./expedition-agility-profile.json', import.meta.url))));

export function headingTo(from, to) {
  return Math.atan2(-(to.x - from.x), to.z - from.z) * 180 / Math.PI;
}

export function headingError(a, b) {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/** Face a known route before pressing movement keys. */
export async function faceTravel(action, pose, target, pitch, enabled = AGILITY.turnWithTravel) {
  if (enabled && pose?.position && target && Number.isFinite(pose.yaw)) {
    const yaw = headingTo(pose.position, target);
    if (headingError(pose.yaw, yaw) > 12) {
      for (const step of easeSteps(pose, { yaw })) {
        await action('look', { ...step, ...(pitch === undefined ? {} : { pitch }) });
      }
      return;
    }
  }
  if (pitch !== undefined) await action('look', { pitch });
}

/** Executes one short gait at the observed pose. Native movement owns traction, jumping and collision. */
export async function steerToward(action, pose, target, gait = {}) {
  const { position = pose, yaw } = pose;
  const { look = true, ticks = AGILITY.cruiseTicks, ...buttons } = gait;
  const direction = headingTo(position, target);
  if (look && Number.isFinite(yaw) && headingError(yaw, direction) > 12) {
    await action('look', { yaw: direction });
  }
  return action('move', { forward: true, yaw: direction, ticks, ...buttons });
}

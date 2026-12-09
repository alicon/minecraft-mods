// Idle hands (#320): standing around is penalized almost everywhere. The meter watches every observation
// and counts game ticks where neither the body nor the view moved. Real players fidget even when waiting.

export const IDLE_GRACE_TICKS = 60; // 3 s of stillness is free (a pause to think, a bow draw)
export const IDLE_PENALTY_PER_SECOND = 1; // points off a 0–100 drill score
export const IDLE_PENALTY_CAP = 30;

export function createIdleMeter({ exempt = () => false } = {}) {
  let last;
  let run = 0; // current still stretch, in ticks
  let idleTicks = 0; // ticks beyond the grace, summed over stretches
  let longest = 0;
  return {
    see(pose) {
      if (!pose?.position || !Number.isFinite(pose.gameTime)) return;
      if (last) {
        const dt = Math.max(0, pose.gameTime - last.gameTime);
        const moved = Math.hypot(pose.position.x - last.position.x, pose.position.y - last.position.y,
          pose.position.z - last.position.z);
        const turned = Math.abs((((pose.yaw ?? 0) - (last.yaw ?? 0)) + 540) % 360 - 180) + Math.abs((pose.pitch ?? 0) - (last.pitch ?? 0));
        if (moved < 0.15 && turned < 2 && !exempt(pose)) {
          const before = run;
          run += dt;
          idleTicks += Math.max(0, run - IDLE_GRACE_TICKS) - Math.max(0, before - IDLE_GRACE_TICKS);
          longest = Math.max(longest, run);
        } else run = 0;
      }
      last = { gameTime: pose.gameTime, position: { ...pose.position }, yaw: pose.yaw, pitch: pose.pitch };
    },
    get idleSeconds() { return idleTicks / 20; },
    get longestStillSeconds() { return longest / 20; },
    penalty() { return Math.min(IDLE_PENALTY_CAP, IDLE_PENALTY_PER_SECOND * idleTicks / 20); },
  };
}

/** Sleeping in a bed is the one honest reason to lie still. */
export const sleepingExempt = pose => Boolean(pose?.sleeping);

// tcT23v: the camp quarry flooded and the player spent seven minutes under water breaking the stone overhead: the
// client's swim-up reflex cancelled every swing ("interrupted: swimming up for air") and stone takes five times
// longer under water, so 115 ticks timed out on it. A player with a lungful of air stops kicking and gives the
// swing enough time, once. Low air is left to the gasping branch.
export async function retryBreakUnderwater(playerAction, args, result) {
  if (!/swimming up for air|timed out after/.test(result?.reason ?? '')) return result;
  const view = await playerAction('observe').catch(() => null);
  if (!view?.inWater || !Number.isFinite(view.air) || view.air < 150) return result;
  const restoreSwim = (await playerAction('set_reflexes', {}).catch(() => null))?.escapeFluids;
  if (restoreSwim) await playerAction('set_reflexes', { escapeFluids: false }).catch(() => null);
  try {
    return await playerAction('break_block', { ...args, maxTicks: Math.max(args.maxTicks ?? 0, 200) });
  } finally {
    if (restoreSwim) await playerAction('set_reflexes', { escapeFluids: true }).catch(() => null);
  }
}

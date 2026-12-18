// The installed bench passes the segment and seed through on both Java hosts.
export function dojoIdentity(env) {
  const batch = /^dojo-([a-z][a-z-]{1,23})-level-(\d+)-tries-(\d+)(?:-tune-(\d+)(?:-([a-z][a-z-]+))?)?$/.exec(env.MUSHROOM_EXPEDITION_SEGMENT ?? '');
  return {
    drill: env.MUSHROOM_DOJO_DRILL ?? batch?.[1] ?? 'walk',
    level: Number(env.MUSHROOM_DOJO_LEVEL ?? batch?.[2] ?? 1),
    tries: Number(env.MUSHROOM_DOJO_TRIES ?? batch?.[3] ?? 30),
    ...(batch?.[4] ? { tunePairs: Number(batch[4]) } : {}),
    ...(batch?.[5] ? { tuneChain: batch[5] } : {}),
    seed: Number(env.MUSHROOM_DOJO_SEED ?? env.MUSHROOM_EXPEDITION_SEED ?? 301),
  };
}

// Public Dojo stress trials delay player inputs without delaying reads of the world.
export function inputDelays(axis, seed, sleep) {
  let state = seed >>> 0, inputs = 0, requested = 0, elapsed = 0;
  const controls = new Set(['move', 'look', 'go_to', 'break_block', 'place_block', 'attack_entity',
    'interact_entity', 'interact_block', 'select_slot', 'use_item', 'craft', 'click_slot', 'transfer_items']);
  return {
    async before(name) {
      if (!controls.has(name)) return;
      inputs++;
      if (axis !== 'input-jitter') return;
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const ms = 40 + state % 81;
      requested += ms;
      const start = performance.now();
      await sleep(ms);
      elapsed += performance.now() - start;
    },
    receipt: () => ({ axis, seed, inputs, requested_ms: requested, elapsed_ms: Math.round(elapsed) }),
  };
}

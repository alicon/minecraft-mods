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

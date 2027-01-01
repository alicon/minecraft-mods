// vuLXPP: wrap a bridge action so a climb can report how many blocks it actually broke.
export function countBrokenBlocks(action) {
  let broken = 0;
  const counting = async (name, ...rest) => {
    const result = await action(name, ...rest);
    if (name === 'break_block' && result?.broken) broken++;
    return result;
  };
  return { counting: Object.assign(counting, action), broken: () => broken };
}

// zqlqQc: a scout spawned in a sealed dripstone cave fist-cut 36 blocks up toward trees 19 blocks higher, hit the
// 24-block limit with no way out but its own tunnel, and walked back down to start over. The limit exists to
// make a scout walk around a hill; with rock overhead and no walk-around, a player keeps digging.
export const HAND_CUT_CLIMB_LIMIT = 24;
export const ENCLOSED_HAND_CUT_CLIMB_LIMIT = 72;
export const handCutClimbLimit = enclosed => enclosed ? ENCLOSED_HAND_CUT_CLIMB_LIMIT : HAND_CUT_CLIMB_LIMIT;

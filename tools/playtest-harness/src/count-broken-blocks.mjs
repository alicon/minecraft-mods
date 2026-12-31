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

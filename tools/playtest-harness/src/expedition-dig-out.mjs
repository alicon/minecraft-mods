const OPEN_CELL = /:(?:air|cave_air|void_air|water|lava|torch|wall_torch|short_grass|tall_grass|snow)$/;

/** Break out of the block filling the player's own head or feet, head first. */
export async function digOutIfBuried(act) {
  const player = await act('observe');
  if (!player?.inWorld || player.dead || !player.position) return false;
  const [x, y, z] = ['x', 'y', 'z'].map(axis => Math.floor(player.position[axis] + (axis === 'y' ? 0.01 : 0)));
  const cells = (await act('get_blocks', { center: [x, y + 1, z], size: [1, 3, 1], format: 'json' }))?.cells ?? [];
  const at = height => cells.find(cell => cell.x === x && cell.y === height && cell.z === z)?.b ?? 'minecraft:air';
  let dug = false;
  for (const height of [y + 1, y]) {
    if (OPEN_CELL.test(at(height))) continue;
    dug = Boolean((await act('break_block', { pos: [x, height, z], maxTicks: 80 }))?.broken) || dug;
  }
  if (dug) console.log(JSON.stringify({ at: new Date().toISOString(), action: 'dug_out', pos: [x, y, z] }));
  return dug;
}

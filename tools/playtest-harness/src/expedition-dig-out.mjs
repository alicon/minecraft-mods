const POWDER_SNOW = 'minecraft:powder_snow';

const OPEN_CELL = /:(?:air|cave_air|void_air|water|lava|torch|wall_torch|short_grass|tall_grass|snow)$/;

/** Break out of the block filling the player's own head or feet, head first. */
export async function digOutIfBuried(act, player, targetBlock) {
  player ??= await act('observe');
  if (!player?.inWorld || player.dead || !player.position) return false;
  const [x, y, z] = ['x', 'y', 'z'].map(axis => Math.floor(player.position[axis] + (axis === 'y' ? 0.01 : 0)));
  const cells = (await act('get_blocks', { center: [x, y + 1, z], size: [1, 3, 1], format: 'json' }))?.cells ?? [];
  const at = height => cells.find(cell => cell.x === x && cell.y === height && cell.z === z)?.b ?? 'minecraft:air';
  let dug = false;
  for (const height of [y + 1, y]) {
    const block = at(height);
    if (OPEN_CELL.test(block) || (targetBlock && targetBlock !== block)) continue;
    dug = Boolean((await act('break_block', { pos: [x, height, z], maxTicks: 80 }))?.broken) || dug;
  }
  if (dug) console.log(JSON.stringify({ at: new Date().toISOString(), action: 'dug_out', pos: [x, y, z] }));
  return dug;
}

/** Clear powder snow occupying the player before continuing a route. */
export async function clearPowderSnow(act, player) {
  const hit = player?.crosshair;
  if (hit?.block !== POWDER_SNOW || !player.position || !hit.pos) return false;
  const { x, y, z } = player.position;
  const [bx, by, bz] = hit.pos;
  const feet = Math.floor(y + 0.01);
  if (bx !== Math.floor(x) || bz !== Math.floor(z) || by < feet || by > feet + 1) return false;
  return digOutIfBuried(act, player, POWDER_SNOW);
}

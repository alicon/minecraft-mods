const POWDER_SNOW = 'minecraft:powder_snow';

const OPEN_CELL = /:(?:air|cave_air|void_air|water|lava|torch|wall_torch|short_grass|tall_grass|snow)$/;

const CACTUS = 'minecraft:cactus';

/** Walk to the neighbouring column whose feet and head are open and that touches no cactus. */
async function stepOffCactus(act, x, y, z) {
  const cells = (await act('get_blocks', { center: [x, y + 1, z], size: [5, 3, 5], format: 'json' }))?.cells ?? [];
  const at = (cx, cy, cz) => cells.find(cell => cell.x === cx && cell.y === cy && cell.z === cz)?.b ?? 'minecraft:air';
  const open = (cx, cz) => [y, y + 1].every(h => OPEN_CELL.test(at(cx, h, cz)) || /:[a-z_]*dry_grass$|dead_bush$/.test(at(cx, h, cz)));
  const touchesCactus = (cx, cz) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => (cx + dx !== x || cz + dz !== z) && at(cx + dx, y, cz + dz) === CACTUS);
  const exits = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(([dx, dz]) => ({ dx, dz, clear: open(x + dx, z + dz) && !touchesCactus(x + dx, z + dz) }))
    .sort((a, b) => Number(b.clear) - Number(a.clear));
  const exit = exits[0];
  if (!exit?.clear) return false;
  await act('move', { yaw: Math.atan2(-exit.dx, exit.dz) * 180 / Math.PI, forward: true, jump: true, ticks: 12 });
  console.log(JSON.stringify({ at: new Date().toISOString(), action: 'stepped_off_cactus', pos: [x, y, z] }));
  return true;
}

/** Break out of the block filling the player's own head or feet, head first. */
export async function digOutIfBuried(act, player, targetBlock) {
  player ??= await act('observe');
  if (!player?.inWorld || player.dead || !player.position) return false;
  const [x, y, z] = ['x', 'y', 'z'].map(axis => Math.floor(player.position[axis] + (axis === 'y' ? 0.01 : 0)));
  const cells = (await act('get_blocks', { center: [x, y + 1, z], size: [1, 3, 1], format: 'json' }))?.cells ?? [];
  const at = height => cells.find(cell => cell.x === x && cell.y === height && cell.z === z)?.b ?? 'minecraft:air';
  // SuEogw: spawned on top of a cactus and hacked at it while it pricked, down to 8 health. A player steps off.
  if (at(y) === CACTUS && !targetBlock) return stepOffCactus(act, x, y, z);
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
  // lhXdbH: check the occupied blocks before scouting even when the player is looking over the snow.
  return digOutIfBuried(act, player, POWDER_SNOW);
}

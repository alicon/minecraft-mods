import { hasDrySupport } from './expedition-navigation.mjs';

const LEAVES = /^minecraft:\w+_leaves$/;
const OPEN = /^minecraft:(?:air|cave_air|void_air|short_grass|fern|leaf_litter)$/;
const BLOCKING_LEAVES = /\bblocked by (minecraft:\w+_leaves) at (-?\d+),(-?\d+),(-?\d+) \((?:feet|head)\)/;

function walkFrom(player) {
  if (!player?.inWorld || !player.onGround || player.dead || player.inWater || player.onFire
      || !(player.health >= 8) || player.threats?.some(({ distance }) => distance <= 6)) return null;
  const position = ['x', 'y', 'z'].map(axis => Math.floor(player.position?.[axis]));
  return position.every(Number.isFinite) ? position : null;
}

/** Clear the verified body-height leaf obstruction on a supported walking step. */
export async function clearSoftWalkObstruction(action, args, walked, record = () => {}) {
  if (walked?.arrived || !Array.isArray(args.pos)) return walked;
  const blocker = walked?.reason?.match(BLOCKING_LEAVES);
  if (!blocker) return walked;
  const from = walkFrom(await action('observe'));
  const [x, blockedY, z] = blocker.slice(2).map(Number);
  if (!from || Math.max(Math.abs(x - from[0]), Math.abs(z - from[2])) !== 1
      || blockedY < from[1] || blockedY > from[1] + 1) return walked;

  const y = from[1];
  const area = await action('get_blocks', { center: [x, y, z], size: [1, 3, 1], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return walked;
  const blocks = new Map(area.cells.filter(cell => cell.x === x && cell.z === z).map(cell => [cell.y, cell.b]));
  if (blocks.get(blockedY) !== blocker[1] || !hasDrySupport(blocks.get(y - 1))
      || ![y, y + 1].every(height => LEAVES.test(blocks.get(height)) || OPEN.test(blocks.get(height)))) return walked;

  const cleared = [];
  for (const height of [y, y + 1].filter(height => LEAVES.test(blocks.get(height)))) {
    const current = walkFrom(await action('observe'));
    if (String(current) !== String(from)) return walked;
    const pos = [x, height, z];
    if (!(await action('break_block', { pos, maxTicks: 14 }))?.broken) return walked;
    cleared.push(pos);
  }
  record('path-soft-obstruction-cleared', { from, cleared, toward: args.pos });
  return await action('go_to', args) ?? walked;
}

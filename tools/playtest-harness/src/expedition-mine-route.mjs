import { setTimeout } from 'node:timers/promises';
import { settleOnDryStep } from './expedition-home.mjs';

export const ORE_BLOCKS = new Set(['diamond', 'redstone', 'iron', 'gold', 'lapis', 'copper', 'coal']
  .flatMap(ore => ['', 'deepslate_'].map(prefix => `minecraft:${prefix}${ore}_ore`)));
export const ORE_DROPS = new Set(['diamond', 'redstone', 'raw_iron', 'raw_gold', 'lapis_lazuli', 'raw_copper', 'coal']
  .map(item => `minecraft:${item}`));
export const OPEN_PASSAGE = /^minecraft:(?:air|cave_air|void_air|torch|wall_torch)$/;
export const UNSAFE_PASSAGE = /^minecraft:(?:lava|water|bubble_column|powder_snow|fire|soul_fire)$/;
export const GRAVITY_BLOCK = /^minecraft:(?:gravel|sand|red_sand)$/;

export const sameTile = (a, b) => String(a) === String(b);
export const offset = ([x, y, z], dx, dy, dz) => [x + dx, y + dy, z + dz];
export const feet = ({ position: { x, y, z } }) => [x, y, z].map(Math.floor);

export function stockAmount(stock, item) {
  return stock.slots.reduce((total, stack) => total + (stack.id === `minecraft:${item}` ? stack.count : 0), 0);
}

export async function walkFlat(action, pos) {
  return Boolean(await walkMineStep(action, pos));
}

export async function walkMineStep(action, pos, ahead = []) {
  const move = await action('go_to', { pos, stopDistance: 0.3, maxTicks: 50 });
  if ((move?.arrived || /drop of more than|timed out/.test(move?.reason ?? ''))
      && await settleOnDryStep(action, pos, setTimeout, true)) return pos;

  // U9LzKq, 8cykZW: a retreat can reach the requested step or even carry
  // us farther along the same tunnel. Confirm the landing without moving again.
  const player = await action('observe');
  if (!player?.inWorld || !player.onGround || player.dead || player.onFire || player.inWater || player.health < 12) return;
  const here = feet(player);
  const reached = [pos, ...ahead].find(tile => sameTile(tile, here));
  if (reached && await settleOnDryStep(action, reached, setTimeout, true, 12, feet, { allowNudge: false })) return reached;
}

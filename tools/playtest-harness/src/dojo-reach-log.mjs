import { steerToward } from './expedition-agility.mjs';
import { approachHarvestLog, LOG_HARVEST_DEFAULTS, swimToDryGround } from './expedition-home.mjs';

const center = ([x, y, z]) => ({ x: x + 0.5, y, z: z + 0.5 });

export const REACH_LOG_DEFAULTS = { logRoute: 'harvest', approachTicks: LOG_HARVEST_DEFAULTS.approachTicks };
export const REACH_LOG_SPACE = {
  logRoute: { type: 'enum', values: ['harvest', 'direct', 'step', 'dig', 'reroute'] },
  approachTicks: { type: 'int', min: 12, max: 75 },
};

export async function reachLog(action, arena, player, params, memory) {
  const direction = Math.sign(arena.target[0] - arena.start[0]);
  const bank = [arena.target[0] - direction * 2, ...arena.target.slice(1)];
  if (arena.variant === 'water') {
    if (player.inWater) {
      if (!await swimToDryGround(action, player, false, bank)) {
        await steerToward(action, player, center(bank), { sprint: true, jump: true, ticks: 8 });
      }
    } else await steerToward(action, player, center(arena.target), { ticks: 5 });
    return;
  }
  if (params.logRoute === 'harvest') {
    await approachHarvestLog(action, { pos: arena.target, approachStop: LOG_HARVEST_DEFAULTS.approachStop,
      approachTicks: params.approachTicks });
    return;
  }
  if (params.logRoute === 'reroute' && !memory.bypass) {
    const destination = center(arena.bypass);
    await steerToward(action, player, destination, { jump: arena.variant === 'uphill', ticks: 4 });
    memory.bypass = Math.hypot(player.position.x - destination.x, player.position.z - destination.z) <= 1.4;
    return;
  }
  const result = await action('go_to', { pos: arena.target, maxTicks: params.approachTicks, stopDistance: 1.6 });
  if (result?.arrived || params.logRoute === 'direct') return;
  if (arena.variant === 'uphill') {
    await steerToward(action, await action('observe'), center(arena.target), { jump: true, ticks: 4 });
  } else if (arena.variant === 'leaves' && params.logRoute === 'dig') {
    player = await action('observe');
    const x = Math.floor(player.position.x);
    const z = Math.floor(player.position.z);
    const y = Math.floor(player.position.y);
    const front = [x + direction, y, z];
    const view = await action('get_blocks', { center: front, size: [1, 3, 1], format: 'json' });
    for (const cell of view?.cells ?? []) {
      if (cell.b === 'minecraft:oak_leaves') {
        await action('break_block', { pos: [cell.x, cell.y, cell.z], maxTicks: 14 });
      }
    }
  }
}

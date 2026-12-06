import { hold } from './expedition-home.mjs';

const PROJECTILE_DRAW = new Map([
  ['minecraft:bow', 24],
  ['minecraft:trident', 12],
]);
const BLOCKS = ['minecraft:cobblestone', 'minecraft:end_stone', 'minecraft:dirt', 'minecraft:netherrack'];
const DIRECT = new Map([
  ['attack_entity', 'melee'], ['interact_entity', 'melee'],
  ['break_block', 'block'], ['interact_block', 'block'], ['place_block', 'place'],
]);

export const targetPoint = ([x, y, z]) => ({ x, y, z });
export const needsClearance = result => ['blocked', 'out_of_range'].includes(result?.status);

export function feltTarget(result) {
  return result?.status === 'blocked' && Array.isArray(result.blockedAt)
    ? `target line hit terrain at ${result.blockedAt.join(',')}`
    : undefined;
}

export async function findClearTarget(action, args, { allowStep = true, allowPillar = true, accept } = {}) {
  let reach = await action('can_reach', { ...args, suggest: allowStep });
  if (!needsClearance(reach) || !reach.reposition || !allowStep) return reach;
  const { reposition, pillar } = reach;
  const pose = await action('observe');
  if (!pose?.onGround || pose.inWater || pose.onFire || pose.health < 8
      || (accept && !accept(reposition)) || (pillar && !allowPillar)) return reach;
  if (pillar) {
    const stock = await action('get_inventory');
    const block = BLOCKS.find(id => stock?.slots?.some(stack => stack.id === id && stack.count > 1));
    if (!block || !Number.isInteger(pose.selectedSlot)) return reach;
    let placed;
    try {
      if (await hold(action, block)) {
        const { x, y, z } = pose.position;
        placed = await action('place_block', { pos: [x, y, z].map(Math.floor) });
      }
    } finally {
      await action('select_slot', { slot: pose.selectedSlot });
      if (stock.mainHand?.id && stock.mainHand.id !== block) {
        await hold(action, stock.mainHand.id, { allowConsumed: true });
      }
    }
    if (!placed?.placed) return reach;
  } else {
    const moved = await action('go_to', { pos: reposition, stopDistance: 0.3, maxTicks: 40 });
    if (!moved?.arrived) return reach;
  }
  reach = await action('can_reach', args);
  return reach;
}

export async function retryTargetedAction(action, name, args, first) {
  if (!DIRECT.has(name) || !needsClearance(first)) return first;
  const target = { ...args, operation: DIRECT.get(name) };
  const reach = await findClearTarget(action, target, { allowPillar: name !== 'place_block' });
  return reach?.ok ? action(name, args) : first;
}

export async function fireAtTarget(action, target, item, options = {}) {
  if (!await hold(action, item)) return null;
  const ticks = options.ticks ?? PROJECTILE_DRAW.get(item) ?? 0;
  const shot = { ...target, highArc: options.highArc };
  const reach = await findClearTarget(action, { ...shot, item, chargeTicks: ticks, operation: 'projectile' }, options);
  if (!reach?.ok) return reach;
  if (reach.aim) await action('look', reach.aim);
  const result = await action('use_item', { ...shot, ticks });
  if (result?.status !== 'uncharged') return result;
  if (!(await action('use_item', { ticks: 30 }))?.completed) return result;
  return action('use_item', { ...shot, ticks });
}

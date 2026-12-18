import { setTimeout as wait } from 'node:timers/promises';
import { hold } from './expedition-home.mjs';

export async function tendPen(action, arena, state, memory = {}) {
  const [table, , , gate] = arena.work;
  const walk = pos => action('go_to', { pos, stopDistance: 0.5, maxTicks: 55 });
  async function click(i, item) {
    const flock = await action('get_entities', { type: 'minecraft:sheep', radius: 32 });
    const sheep = flock.entities.find(e => e.id === arena.parents[i]);
    if (!sheep) return wait(150);
    if (sheep.distance > 3) return action('go_to', { entityId: sheep.id, stopDistance: 2, maxTicks: 30 });
    if (!item) await action('select_slot', { slot: 8 });
    else if (!await hold(action, item, { allowConsumed: true })) return wait(200);
    await action('interact_entity', { entityId: sheep.id });
    await wait(200);
  }
  if (!state.secured) {
    const free = state.led.indexOf(false);
    if (free >= 0 && !state.led_pair && !state.leads) {
      await action('interact_block', { pos: table });
      try {
        await action('craft', { item: 'minecraft:lead', count: 2 });
      } finally {
        await action('stop', { closeScreen: true });
      }
      return;
    }
    if (free >= 0 && state.leads) return click(free, 'minecraft:lead');
    if (!state.inside.every(Boolean)) {
      if (free >= 0) await hold(action, 'minecraft:wheat');
      return walk(arena.target);
    }
    const index = state.placed.indexOf(false);
    if (index < 0) return action('interact_block', { pos: gate });
    const pos = arena.work[index + 1];
    const direction = Math.sign(arena.target[0] - gate[0]);
    // ZDjKyD: both leads can put a sheep directly between us and the
    // fence. Change the angle inside the pen without releasing either lead.
    const tries = memory.entrance ??= [0, 0, 0];
    const [depth, side] = [[3, 0], [2, -2], [2, 2], [1, 0]][tries[index] % 4];
    await walk([gate[0] + depth * direction, gate[1], gate[2] + side]);
    // w9vMrY: the three-tick server snapshot can trail the hotbar.
    // Let the next observation confirm the placement before spending another item.
    const block = index === 2 ? 'minecraft:oak_fence_gate' : 'minecraft:oak_fence';
    if (!await hold(action, block, { allowConsumed: true })) return wait(200);
    await action('look', { at: pos });
    const placed = await action('place_block', { pos });
    if (placed?.blockAtPos !== block) tries[index]++;
    return wait(200);
  }
  const tied = state.led.indexOf(true);
  if (tied >= 0) return click(tied);
  const hungry = state.fed.indexOf(false);
  if (hungry >= 0) return click(hungry, 'minecraft:wheat');
  await wait(200);
}

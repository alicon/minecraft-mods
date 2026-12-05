// Skill dojo (#301) drill 6: survive 30 seconds of night with hostile mobs nearby, a stone sword
// and four cooked beef. Uses the production retreat and meal routines; knobs default to production.
import { setTimeout as sleep } from 'node:timers/promises';
import { eatExpeditionMeal, retreatFromNearbyMob } from './expedition-home.mjs';

export const PRODUCTION_SURVIVE = Object.freeze({
  autoDefend: false, // production plays with the bridge's melee reflex off
  warningDistance: 7,
  creeperWarning: 16,
  skeletonWarning: 7,
  eatAt: 16, // eat when food is at or below this
  eatSafeRadius: 12, // only eat when no threat is this close
  holdSword: false,
});

export const SURVIVE_SPACE = Object.freeze({
  autoDefend: { type: 'bool' },
  warningDistance: { type: 'int', min: 3, max: 16 },
  creeperWarning: { type: 'int', min: 6, max: 24 },
  skeletonWarning: { type: 'int', min: 3, max: 24 },
  eatAt: { type: 'int', min: 6, max: 19 },
  eatSafeRadius: { type: 'int', min: 3, max: 16 },
  holdSword: { type: 'bool' },
});

const TRY_TICKS = 600;
const MEAL = 'minecraft:cooked_beef';

export function surviveScore({ survived, health, aliveTicks }) {
  if (!survived) return Math.round(40 * Math.min(1, aliveTicks / TRY_TICKS) * 10) / 10;
  return Math.round((60 + 2 * Math.max(0, Math.min(20, health))) * 10) / 10;
}

export async function surviveTry(action, arena, params) {
  await action('set_reflexes', { autoDefend: params.autoDefend, chargeRanged: false, autoEat: false });
  if (params.holdSword) {
    const inventory = await action('get_inventory');
    const slot = inventory?.slots?.find(stack => stack.id === 'minecraft:stone_sword')?.slot;
    if (Number.isInteger(slot) && slot < 9) await action('select_slot', { slot });
  }
  let player = await action('observe');
  const begin = player.gameTime;
  const startHealth = player.health;
  const visited = [];
  const rejected = new Set();
  let retreats = 0;
  let meals = 0;
  let lowest = player.health;
  while (player.inWorld && !player.dead && player.gameTime - begin < TRY_TICKS) {
    lowest = Math.min(lowest, player.health);
    if (await retreatFromNearbyMob(action, player, visited, rejected,
      params.warningDistance, params.creeperWarning, params.skeletonWarning)) {
      retreats++;
    } else if (player.food <= params.eatAt
        && !player.threats?.some(threat => threat.distance <= params.eatSafeRadius)) {
      if (await eatExpeditionMeal(action, player, MEAL).catch(() => false)) meals++;
    } else await sleep(150);
    player = await action('observe');
  }
  const survived = Boolean(player.inWorld && !player.dead);
  const outcome = {
    survived, health: survived ? player.health : 0, startHealth, lowest: Math.min(lowest, player.health ?? 0),
    aliveTicks: Math.min(TRY_TICKS, (player.gameTime ?? begin) - begin), retreats, meals,
  };
  await action('set_reflexes', { autoDefend: false, chargeRanged: false, autoEat: true }).catch(() => {});
  return { ...outcome, score: surviveScore(outcome) };
}

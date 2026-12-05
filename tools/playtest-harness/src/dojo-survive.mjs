// Skill dojo (#301) drill 6: survive a short night encounter with hostile mobs nearby, a stone sword
// and four cooked beef. Uses the production retreat and meal routines; knobs default to production.
import { setTimeout as sleep } from 'node:timers/promises';
import { eatExpeditionMeal, retreatFromNearbyMob } from './expedition-home.mjs';

export const PRODUCTION_SURVIVE = Object.freeze({
  autoDefend: false, // production plays with the bridge's melee reflex off
  warningDistance: 7,
  creeperWarning: 16,
  skeletonWarning: 7,
  retreatAt: 12,
  survivalPolicy: 'retreat',
  eatAt: 16, // eat when food is at or below this
  eatSafeRadius: 12, // only eat when no threat is this close
  holdSword: false,
});

export const SURVIVE_SPACE = Object.freeze({
  autoDefend: { type: 'bool' },
  warningDistance: { type: 'int', min: 3, max: 16 },
  creeperWarning: { type: 'int', min: 6, max: 24 },
  skeletonWarning: { type: 'int', min: 3, max: 24 },
  survivalPolicy: { type: 'enum', values: ['retreat', 'eat-in-window', 'defend'] },
  retreatAt: { type: 'int', min: 4, max: 19 },
  eatAt: { type: 'int', min: 6, max: 19 },
  eatSafeRadius: { type: 'int', min: 3, max: 16 },
  holdSword: { type: 'bool' },
});

const TRY_TICKS = 600;
const MEAL = 'minecraft:cooked_beef';
const mealCount = inventory => inventory?.slots?.filter(stack => stack.id === MEAL)
  .reduce((sum, stack) => sum + (stack.count ?? 0), 0);

export function surviveScore({ survived, health, aliveTicks, durationTicks = TRY_TICKS }) {
  if (!survived) return Math.round(40 * Math.min(1, aliveTicks / durationTicks) * 10) / 10;
  return Math.round((60 + 2 * Math.max(0, Math.min(20, health))) * 10) / 10;
}

export async function surviveTry(action, arena, params, { voicePlan = async () => {} } = {}) {
  const defend = params.survivalPolicy === 'defend';
  await action('set_reflexes', { autoDefend: params.autoDefend || defend, chargeRanged: false, autoEat: false });
  if (params.holdSword || defend) {
    const inventory = await action('get_inventory');
    const slot = inventory?.slots?.find(stack => stack.id === 'minecraft:stone_sword')?.slot;
    if (Number.isInteger(slot) && slot < 9) await action('select_slot', { slot });
  }
  const initialMeals = mealCount(await action('get_inventory'));
  let player = await action('observe');
  const begin = player.gameTime;
  const durationTicks = arena.duration_ticks ?? TRY_TICKS;
  const startHealth = player.health;
  const visited = [];
  const rejected = new Set();
  let retreats = 0;
  let meals = 0;
  let planChecks = 0;
  let lastPlan = -Infinity;
  let lowest = player.health;
  while (player.inWorld && !player.dead && player.gameTime - begin < durationTicks) {
    lowest = Math.min(lowest, player.health);
    const hungry = player.food <= params.eatAt;
    if (params.checkSpokenPlan && hungry && player.gameTime - lastPlan >= 40) {
      lastPlan = player.gameTime;
      planChecks++;
      const crowded = player.threats?.some(threat => threat.distance <= params.eatSafeRadius);
      await voicePlan(crowded ? 'I need food, but I’m checking for a safe gap first.'
        : 'I want to eat. One more look around before I take a bite.');
      player = await action('observe');
      if (!player.inWorld || player.dead || player.gameTime - begin >= durationTicks) break;
      lowest = Math.min(lowest, player.health);
    }
    const warning = player.health <= params.retreatAt ? Math.max(12, params.warningDistance) : params.warningDistance;
    const eatWindow = player.food <= params.eatAt
      && !player.threats?.some(threat => threat.distance <= params.eatSafeRadius);
    const eatFirst = eatWindow && params.survivalPolicy === 'eat-in-window';
    if (!eatFirst && await retreatFromNearbyMob(action, player, visited, rejected,
      defend ? Math.min(4, warning) : warning, params.creeperWarning, params.skeletonWarning)) {
      retreats++;
    } else if (eatWindow) {
      if (await eatExpeditionMeal(action, player, MEAL).catch(() => false)) meals++;
    } else await sleep(150);
    player = await action('observe');
  }
  const survived = Boolean(player.inWorld && !player.dead);
  const remainingMeals = survived ? mealCount(await action('get_inventory')) : undefined;
  if (Number.isFinite(initialMeals) && Number.isFinite(remainingMeals)) {
    meals = Math.max(meals, initialMeals - remainingMeals);
  }
  const outcome = {
    survived, health: survived ? player.health : 0, endFood: player.food, startHealth, lowest: Math.min(lowest, player.health ?? 0),
    durationTicks, aliveTicks: Math.min(durationTicks, (player.gameTime ?? begin) - begin),
    healthLost: startHealth - (survived ? Math.min(lowest, player.health) : 0), retreats, meals,
    ...(params.checkSpokenPlan ? { planChecks } : {}),
  };
  await action('set_reflexes', { autoDefend: false, chargeRanged: false, autoEat: true }).catch(() => {});
  return { ...outcome, score: surviveScore(outcome) };
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { campaignCoach } from './expedition-coach.mjs';
import { askExpeditionMailbox } from './expedition-adviser-mailbox.mjs';
import {
  eatExpeditionMeal, expeditionPlayerFoodCount, expeditionPlayerMeal, forageExpeditionMeal, isBedtime,
} from './expedition-home.mjs';
import { verifyExpeditionTask } from './expedition-task-evidence.mjs';

const goals = {
  'gather-food': 'Get the player fed using carried supplies or nearby forage. Measure food acquired or hunger restored.',
  continue: 'Continue the current Survival job.',
};

function canForage(player) {
  return player?.inWorld && !player.dead && player.dimension === 'minecraft:overworld'
    && player.onGround && !player.inWater && !player.onFire && !player.screen && !isBedtime(player)
    && player.food <= 14 && player.health >= 8
    && !player.threats?.some(threat => threat.distance <= 8);
}

function observation(player, inventory) {
  return { dimension: player.dimension, food: player.food, foodUnits: expeditionPlayerFoodCount(inventory) };
}

/** Ask between native jobs. Rules retain input ownership until a safe boundary accepts a fresh choice. */
export async function createFleetCampaign(report, narrate, { ask, forage = forageExpeditionMeal, eat = eatExpeditionMeal } = {}) {
  const coach = await campaignCoach(report, narrate, {
    ask: ask ?? (process.platform === 'win32' ? askExpeditionMailbox : undefined), offeredGoals: goals, reviewLimit: Infinity, recordsName: 'expedition-review-decisions.jsonl',
  });
  let priorEvidence;
  let lastResult;
  return async function reviewAtBoundary(action, player, checkpoint) {
    if (!player?.inWorld || player.dead) return;
    const priority = await readFile(join(report, 'campaign-priority.txt'), 'utf8').then(text => text.trim().slice(0, 800))
      .catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
    const eligible = canForage(player);
    const region = [player.position.x, player.position.z].map(axis => Math.floor(axis / 16));
    const evidence = JSON.stringify([checkpoint.phase, player.dimension, eligible, region, priority, lastResult]);
    const review = eligible && evidence !== priorEvidence ? 'food is low at a safe Survival task boundary' : null;
    if (!coach.shouldConsider(player.gameTime, review)) return;
    const inventory = await action('get_inventory');
    if (!inventory?.slots) return;
    const before = observation(player, inventory);
    const wasReady = coach.ready;
    const choice = await coach.consider({
      ...before, phase: checkpoint.phase, tick: player.gameTime, review, position: player.position,
      health: player.health, companionId: checkpoint.dog, timeOfDay: player.timeOfDay, operatorPriority: priority,
    });
    if (!wasReady) priorEvidence = evidence;
    if (!choice) return;
    if (choice.goal === 'continue') {
      await coach.outcome(choice, 'continued', { phase: checkpoint.phase, ...before });
      return;
    }
    if (!eligible) {
      await coach.outcome(choice, 'unsuitable-at-boundary', { phase: checkpoint.phase, ...before });
      return;
    }
    await coach.accepted(choice, { phase: checkpoint.phase, tick: player.gameTime, ...before });
    await narrate('Action', 'Pause the current job to look for food for the player.');
    let meal = expeditionPlayerMeal(inventory);
    if (!meal) {
      await forage(action, { companionUuid: checkpoint.dog });
      const gathered = await action('get_inventory');
      meal = gathered?.slots && expeditionPlayerMeal(gathered);
    }
    if (meal) {
      const ready = await action('observe');
      if (canForage(ready)) await eat(action, ready, meal);
    }
    const result = await action('observe');
    const remaining = await action('get_inventory');
    if (!result?.inWorld || !remaining?.slots) {
      await coach.outcome(choice, 'evidence-unavailable', { phase: checkpoint.phase });
      return;
    }
    const confirmation = verifyExpeditionTask(choice.goal, before, observation(result, remaining));
    lastResult = confirmation.completed ? 'made-progress' : 'no-progress';
    await coach.outcome(choice, lastResult, { phase: checkpoint.phase, tick: result.gameTime, ...confirmation.evidence });
  };
}

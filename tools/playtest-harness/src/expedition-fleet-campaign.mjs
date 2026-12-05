import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ExpeditionStall } from './expedition-checkpoint.mjs';
import { avatarDialogue } from './expedition-avatar.mjs';
import { campaignCoach } from './expedition-coach.mjs';
import { askExpeditionMailbox } from './expedition-adviser-mailbox.mjs';
import { returnToCampWithCompanion } from './expedition-eye-route.mjs';
import {
  canRecoverDaylightFood, canStockCampFallback, dogMealCount, eatExpeditionMeal, expeditionPlayerFoodCount, expeditionPlayerMeal,
  feedAdoptedDog, forageExpeditionMeal, hasCampFallbackSupplies, hasShelterLightingSupplies, isBedtime,
  inspectUsableCamp, lightOverworldShelter, regroupExpeditionCompanion, safeToLightShelter, stockCampFallback,
} from './expedition-home.mjs';
import { verifyExpeditionTask } from './expedition-task-evidence.mjs';

const goals = {
  'gather-food': 'Get the player fed using carried supplies or nearby forage. Measure food acquired or hunger restored.',
  'regroup-camp': 'Bring the player and original Mushroom to a usable camp with shelter or a reachable workbench.',
  'prepare-fallback': 'Stock a reachable camp chest with spare tools and food. Craft a chest at the camp if supplies allow.',
  'reunite-mushroom': 'Rejoin the original Mushroom or feed him if hurt. Verify his identity and the outcome in the world.',
  continue: 'Continue the current Survival job.',
};

function safeOverworldJob(player) {
  return player?.inWorld && !player.dead && player.dimension === 'minecraft:overworld'
    && player.onGround && !player.inWater && !player.onFire && !player.screen && !isBedtime(player)
    && player.health >= 8
    && !player.threats?.some(threat => threat.distance <= 8);
}

function canForage(player) {
  return safeOverworldJob(player) && player.food <= 14;
}

async function originalCompanion(action, uuid, dimension) {
  if (!uuid) return;
  const view = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 24 });
  const observed = view?.entities?.find(entity => entity.uuid === uuid && entity.health > 0
    && Number.isFinite(entity.distance) && entity.pos?.length === 3 && entity.pos.every(Number.isFinite));
  if (observed) {
    return { id: observed.uuid, health: observed.health, distance: observed.distance, pos: observed.pos, dimension };
  }
}

function observation(player, inventory) {
  return { dimension: player.dimension, food: player.food, foodUnits: expeditionPlayerFoodCount(inventory) };
}

/** Ask between native jobs. Rules retain input ownership until a safe boundary accepts a fresh choice. */
export async function createFleetCampaign(report, narrate, {
  ask, forage = forageExpeditionMeal, eat = eatExpeditionMeal, stock = stockCampFallback,
  regroup = regroupExpeditionCompanion, feed = feedAdoptedDog, light = lightOverworldShelter,
  returnToCamp = returnToCampWithCompanion, inspectCamp = inspectUsableCamp,
  avatarChat = process.env.MUSHROOM_EXPEDITION_AVATAR_CHAT !== '0' && process.env.MUSHROOM_EXPEDITION_CHAT_DEBUG !== '0',
} = {}) {
  const coach = await campaignCoach(report, narrate, {
    ask: ask ?? (process.platform === 'win32' ? askExpeditionMailbox : undefined), offeredGoals: goals, reviewLimit: Infinity, recordsName: 'expedition-review-decisions.jsonl', rulesOnlyMarker: 'fleet-rules-only',
  });
  const avatar = await avatarDialogue(report, narrate, avatarChat);
  let priorEvidence;
  let lastResult;
  const stockedCamps = new Set();
  const inspectedShelters = new Set();
  let nextShelterSurvey = 0;
  const consider = (action, player, data, available) => action.withIdleRead
    ? action.withIdleRead('planner', () => coach.consider(data, available), player)
    : coach.consider(data, available);
  async function reviewShelter(action, player, craft) {
    const reportScope = { tick: player.gameTime, scope: 'sealed-shelter', dimension: player.dimension };
    if (!await coach.isEnabled()) {
      if (coach.ready) await consider(action, player, reportScope);
      return;
    }
    const position = [player.position.x, player.position.y, player.position.z].map(Math.floor);
    const tile = position.join(',');
    const review = !inspectedShelters.has(tile) && safeToLightShelter(player)
      ? 'the player is waiting in a sealed dugout' : undefined;
    if (!coach.shouldConsider(player.gameTime, review)
        || (!coach.ready && player.gameTime < nextShelterSurvey)) return;
    nextShelterSurvey = player.gameTime + 160;
    const stock = review && await action('get_inventory');
    const canLight = review && hasShelterLightingSupplies(stock);
    const available = {
      ...(canLight && { 'light-shelter': 'Place a torch inside the sealed shelter while waiting safely.' }),
      continue: goals.continue,
    };
    const choice = await consider(action, player, { ...reportScope, position, review: canLight ? review : undefined,
      clock: player.timeOfDay, health: player.health, food: player.food,
      ...avatar?.context(player.gameTime, false) }, available);
    if (!choice) return;
    await avatar?.speak(player.gameTime, choice.say);
    if (choice.goal === 'continue') {
      inspectedShelters.add(tile);
      await coach.outcome(choice, 'continued', { position });
    } else if (choice.goal !== 'light-shelter' || !canLight) {
      await coach.outcome(choice, 'unsuitable-at-boundary', { position, attempted: false, blocked_by: 'canLight' });
    } else {
      inspectedShelters.add(tile);
      await coach.accepted(choice, { position, tick: player.gameTime });
      await coach.attempted(choice, { position, operation: 'light-shelter' });
      const torch = await light(action, craft);
      await coach.outcome(choice, torch ? 'made-progress' : 'no-progress', { position, torch });
    }
  }
  async function reviewAtBoundary(action, player, checkpoint) {
    if (!player?.inWorld || player.dead) return;
    if (!await coach.isEnabled()) {
      if (coach.ready) await consider(action, player, { tick: player.gameTime, scope: 'fleet-jobs', dimension: player.dimension });
      return;
    }
    const daylightRecovery = player.health < 14 && canRecoverDaylightFood(player);
    const forageEligible = player.health < 14 ? daylightRecovery : canForage(player);
    const cacheId = checkpoint.camp?.bed?.join(',');
    const cachePossible = cacheId && !stockedCamps.has(cacheId) && canStockCampFallback(player, checkpoint.camp);
    const companion = (avatar || safeOverworldJob(player) && player.health >= 14)
      ? await originalCompanion(action, checkpoint.dog, player.dimension) : undefined;
    const canCare = safeOverworldJob(player) && player.health >= 14;
    const rescuePossible = canCare && companion && (companion.distance > 5 || companion.health <= 8);
    const campBed = checkpoint.camp?.bed;
    const campDistance = campBed ? Math.hypot(player.position.x - campBed[0] - 0.5,
      player.position.z - campBed[2] - 0.5) : Infinity;
    const regroupEligible = canCare && companion?.distance <= 6 && campDistance > 5 && campDistance <= 32
      && player.food >= 8 && (player.health < 18 || player.food <= 14 || companion.health <= 8);
    if (!coach.ready && !forageEligible && !cachePossible && !rescuePossible && !regroupEligible) return;
    const inventory = await action('get_inventory');
    if (!inventory?.slots) return;
    const cacheEligible = cachePossible && hasCampFallbackSupplies(inventory);
    const rescueEligible = rescuePossible && (companion.distance > 5 || dogMealCount(inventory) > 0);
    const reasons = {
      ...(rescueEligible && { 'reunite-mushroom': 'the original Mushroom is separated or needs food' }),
      ...(forageEligible && { 'gather-food': 'food is low at a safe Survival task boundary' }),
      ...(regroupEligible && { 'regroup-camp': 'the player or Mushroom needs a break near a known camp' }),
      ...(cacheEligible && { 'prepare-fallback': 'a reachable camp can hold fallback supplies' }),
    };
    const eligible = Object.keys(reasons);
    const available = Object.fromEntries([...eligible, 'continue'].map(goal => [goal, goals[goal]]));
    const priority = await readFile(join(report, 'campaign-priority.txt'), 'utf8').then(text => text.trim().slice(0, 800))
      .catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
    const region = [player.position.x, player.position.z].map(axis => Math.floor(axis / 16));
    const evidence = JSON.stringify([checkpoint.phase, player.dimension, eligible, region, priority, lastResult]);
    const review = evidence !== priorEvidence ? reasons[eligible[0]] : undefined;
    if (!coach.shouldConsider(player.gameTime, review)) return;
    const before = { ...observation(player, inventory), position: player.position, campBed,
      ...(companion && { companionId: checkpoint.dog, companion }) };
    const wasReady = coach.ready;
    const choice = await consider(action, player, {
      ...before, scope: 'fleet-jobs', phase: checkpoint.phase, tick: player.gameTime, review, position: player.position,
      health: player.health, companionId: checkpoint.dog, timeOfDay: player.timeOfDay, operatorPriority: priority,
      ...avatar?.context(player.gameTime, companion?.distance <= 8 ? companion.id : undefined),
    }, available);
    if (!wasReady) priorEvidence = evidence;
    if (!choice) return;
    await avatar?.speak(player.gameTime, choice.say, { originalMushroom: companion?.distance <= 8 ? companion.id : undefined,
      provider: choice.provider });
    if (choice.goal === 'continue') {
      await coach.outcome(choice, 'continued', { phase: checkpoint.phase, ...before });
      return;
    }
    if (!eligible.includes(choice.goal)) {
      await coach.outcome(choice, 'unsuitable-at-boundary', { phase: checkpoint.phase, attempted: false,
        blocked_by: 'eligible', ...before });
      return;
    }
    await coach.accepted(choice, { phase: checkpoint.phase, tick: player.gameTime, ...before });
    await coach.attempted(choice, { phase: checkpoint.phase, tick: player.gameTime, operation: choice.goal });
    try {
      return await executeJob(action, player, checkpoint, choice, { before, companion, campBed, cacheId, inventory,
        daylightRecovery });
    } catch (error) {
      await coach.outcome(choice, 'execution-failed', { phase: checkpoint.phase, error: error.message });
      throw error;
    }
  }

  async function executeJob(action, player, checkpoint, choice, {
    before, companion, campBed, cacheId, inventory, daylightRecovery,
  }) {
    if (choice.goal === 'regroup-camp') {
      await narrate('Action', 'Bring Mushroom back to camp and check that there is usable shelter or a workbench.');
      try {
        await returnToCamp(action, checkpoint.dog, campBed, [], {
          report: message => narrate('Decision', message, 15_000),
        });
      } catch (error) {
        if (!(error instanceof ExpeditionStall)) throw error;
      }
      const arrived = await action('observe');
      const base = await inspectCamp(action, arrived, checkpoint.camp);
      const original = base.camp && await originalCompanion(action, checkpoint.dog, arrived.dimension);
      const confirmed = verifyExpeditionTask(choice.goal, before, {
        ...base, dimension: arrived?.dimension, position: arrived?.position, companion: original,
      });
      lastResult = confirmed.completed ? 'made-progress' : 'no-progress';
      await coach.outcome(choice, lastResult, { phase: checkpoint.phase, ...confirmed.evidence });
      return true;
    }
    if (choice.goal === 'reunite-mushroom') {
      await narrate('Action', 'Regroup with the original Mushroom. Offer food if he is injured and within reach.');
      if (companion.distance > 5) {
        try {
          await regroup(action, companion.id, companion.pos, [], { reachRetreatedDog: true });
        } catch (error) {
          if (!(error instanceof ExpeditionStall)) throw error;
        }
      }
      let reached = await action('observe');
      let reunited = reached?.inWorld && !reached.dead
        ? await originalCompanion(action, companion.id, reached.dimension) : undefined;
      let fed = false;
      if (safeOverworldJob(reached) && reunited?.health <= 8 && reunited.distance <= 4.4) {
        const carried = await action('get_inventory');
        if (carried?.slots && dogMealCount(carried) > 0) {
          const position = [reached.position.x, reached.position.y, reached.position.z].map(Math.floor);
          fed = await feed(action, companion.id, position, 4, { inPlace: true });
          reached = await action('observe');
          reunited = reached?.inWorld && !reached.dead
            ? await originalCompanion(action, companion.id, reached.dimension) : undefined;
        }
      }
      const confirmation = verifyExpeditionTask(choice.goal, before, {
        dimension: reached?.dimension, companion: reunited, companionMealConfirmed: fed,
      });
      lastResult = confirmation.completed ? 'made-progress' : 'no-progress';
      await coach.outcome(choice, lastResult, { phase: checkpoint.phase, tick: reached?.gameTime, ...confirmation.evidence });
      return true;
    }
    if (choice.goal === 'prepare-fallback') {
      await narrate('Action', 'Check the camp chest and leave spare tools and food if available.');
      const stockProof = await stock(action, player, checkpoint.camp);
      const after = await action('observe');
      const confirmation = verifyExpeditionTask(choice.goal, before, {
        ...stockProof, dimension: after?.dimension, position: after?.position,
        bed: canStockCampFallback(after, checkpoint.camp) ? stockProof.bed : undefined,
      });
      lastResult = confirmation.completed ? 'made-progress' : 'no-progress';
      if (confirmation.completed) stockedCamps.add(cacheId);
      await coach.outcome(choice, lastResult, { phase: checkpoint.phase, tick: player.gameTime, ...confirmation.evidence });
      return true;
    }
    await narrate('Action', 'Pause the current job to look for food for the player.');
    let meal = expeditionPlayerMeal(inventory);
    if (!meal) {
      await forage(action, { companionUuid: checkpoint.dog, daylightRecovery });
      const gathered = await action('get_inventory');
      meal = gathered?.slots && expeditionPlayerMeal(gathered);
    }
    if (meal) {
      const ready = await action('observe');
      if (daylightRecovery ? canRecoverDaylightFood(ready) : canForage(ready)) await eat(action, ready, meal);
    }
    const result = await action('observe');
    const remaining = await action('get_inventory');
    if (!result?.inWorld || !remaining?.slots) {
      await coach.outcome(choice, 'evidence-unavailable', { phase: checkpoint.phase });
      return true;
    }
    const confirmation = verifyExpeditionTask(choice.goal, before, observation(result, remaining));
    lastResult = confirmation.completed ? 'made-progress' : 'no-progress';
    await coach.outcome(choice, lastResult, { phase: checkpoint.phase, tick: result.gameTime, ...confirmation.evidence });
    return true;
  }
  return { reviewAtBoundary, reviewShelter, portalCoach: coach };
}

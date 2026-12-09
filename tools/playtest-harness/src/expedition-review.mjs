import { appendFile, open, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { campaignCoach } from './expedition-coach.mjs';
import { campaignStrategyContext } from './expedition-strategy-context.mjs';
import { expeditionPlayerFoodCount } from './expedition-home.mjs';
import { verifyExpeditionTask } from './expedition-task-evidence.mjs';

const reviewGoals = {
  'stabilize': 'Pause forward progress and use carried food, reachable shelter or sleep to stabilize.',
  'gather-food': 'Obtain and eat food using the Survival foraging routine. Measure success by improved hunger.',
  'return-home': 'Return to the known Overworld home and bed, then regroup and resupply.',
  'scout-alternate': 'Scout a different safe route. Avoid the failed branch and the same short back-and-forth.',
  continue: 'The present objective is appropriate. Continue and report what changes.',
};

async function recentActions(path) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.min(180_000, size));
    await file.read(buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString().split('\n').flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
  } finally {
    await file.close();
  }
}

export function reviewObservation(rows, seenDeath, home = null) {
  const last = rows.findLast(row => row.action === 'observe' && row.observation?.inWorld);
  const inventory = rows.findLast(row => row.action === 'get_inventory')?.observation?.slots;
  const walks = rows.filter(row => row.action === 'go_to').slice(-8);
  const failedWalks = walks.filter(row => row.observation?.arrived === false);
  const player = last?.observation;
  if (!player || !Number.isFinite(player.gameTime) || !player.position) return null;
  const drawn = rows.filter(row => row.action === 'observe' && row.observation?.position).slice(-16);
  const tiles = new Set(drawn.map(row => Object.values(row.observation.position).map(Math.floor).join(',')));
  const isBed = cell => Array.isArray(home?.bed) && cell.x === home.bed[0]
    && cell.y === home.bed[1] && cell.z === home.bed[2] && /^minecraft:\w+_bed$/.test(cell.b);
  const confirmedBed = player.dimension === 'minecraft:overworld' && !player.onFire && !player.dead
    && !(player.threats ?? []).some(threat => threat.distance <= 8)
    && rows.some(row => row.action === 'get_blocks' && row.observation?.cells?.some(isBed));
  const review = seenDeath ? 'new death and regrouping'
    : player.health <= 12 || player.food <= 10 ? 'health or hunger is becoming a liability'
      : failedWalks.length >= 3 || drawn.length >= 10 && tiles.size <= 2 ? 'repeated navigation or little change in position'
        : null;
  return {
    tick: player.gameTime, review, dimension: player.dimension, position: player.position,
    health: player.health, food: player.food, saturation: player.saturation, burning: player.onFire, inWater: player.inWater,
    timeOfDay: player.timeOfDay, home,
    bed: confirmedBed ? { position: home.bed, dimension: player.dimension, usable: true } : undefined,
    inventory: inventory?.map(({ id, count }) => ({ id, count })).slice(0, 43) ?? [],
    foodUnits: inventory ? expeditionPlayerFoodCount({ slots: inventory }) : undefined,
    threats: (player.threats ?? []).slice(0, 5).map(({ type, distance }) => ({ type, distance })),
    recentMoves: walks.map(row => ({
      arrived: row.observation?.arrived, position: row.observation?.position, reason: row.observation?.reason,
    })),
  };
}

export async function readExpeditionAdvice(report, pose, lastId) {
  const advice = await readFile(join(report, 'expedition-review.json'), 'utf8').then(JSON.parse).catch(() => null);
  if (!advice || typeof advice.id !== 'string' || advice.id === lastId || advice.dimension !== pose.dimension
      || !Number.isFinite(pose.gameTime) || !Number.isFinite(advice.validUntil)
      || pose.gameTime > advice.validUntil || !Object.hasOwn(reviewGoals, advice.goal)) return null;
  return advice;
}

export async function recordExpeditionAdviceAcceptance(report, advice, pose, carried) {
  const path = join(report, 'expedition-review-accepted.json');
  const staging = `${path}.${process.pid}.tmp`;
  const baseline = { id: advice.id, tick: pose.gameTime, dimension: pose.dimension,
    position: pose.position, health: pose.health, food: pose.food,
    foodUnits: carried ? expeditionPlayerFoodCount(carried) : undefined };
  await writeFile(staging, JSON.stringify(baseline));
  await rename(staging, path);
}

export function reviewProgress(samples, phaseStartTick) {
  const newest = samples.at(-1);
  if (!newest) return null;
  const local = samples.filter(sample =>
    sample.dimension === newest.dimension && sample.tick >= Math.max(phaseStartTick, newest.tick - 950));
  if (local.length < 6 || newest.tick - local[0].tick < 560) return null;
  const visited = new Set(local.map(sample =>
    [sample.position.x, sample.position.z].map(value => Math.floor(value / 4)).join(',')));
  if (visited.size > 4 || newest.health > local[0].health + 1 || newest.food > local[0].food + 2) return null;
  return 'travel has kept returning to the same small area; consider a different route or prerequisite';
}

export function measureReview(advice, baseline, observation, home) {
  if (!advice || !baseline || baseline.dimension !== observation.dimension) return null;
  const since = observation.tick - baseline.tick;
  if (since < 620) return null;
  if (advice.goal === 'return-home' && baseline.dimension === 'minecraft:overworld' && home?.bed) {
    const [x, , z] = home.bed;
    const distance = pos => Math.hypot(pos.x - x - 0.5, pos.z - z - 0.5);
    const from = Math.round(distance(baseline.position));
    const to = Math.round(distance(observation.position));
    if (verifyExpeditionTask(advice.goal, baseline, observation).completed) return { result: 'reached-home', from, to };
    if (to <= from - 6) return { result: 'made-progress', from, to };
    return { result: 'no-progress', from, to };
  }
  if (advice.goal === 'scout-alternate') {
    const from = baseline.position;
    const to = observation.position;
    const distance = Math.round(Math.hypot(to.x - from.x, to.z - from.z));
    const [x, y, z] = home?.bed ?? [];
    const nearHome = Math.hypot(to.x - x - 0.5, to.z - z - 0.5) <= 5 && Math.abs(to.y - y) <= 3;
    return { result: distance >= 8 && !nearHome ? 'made-progress' : 'no-progress', distance };
  }
  if (advice.goal === 'gather-food') {
    const { completed, evidence } = verifyExpeditionTask(advice.goal, baseline, observation);
    // A native forage attempt can take longer than a navigation check.
    if (!completed && since < 1_300) return null;
    return { result: completed ? 'made-progress' : 'no-progress', ...evidence };
  }
  if (advice.goal === 'stabilize') {
    const fed = observation.food > baseline.food;
    const healed = observation.health >= baseline.health + 2;
    return { result: fed || (baseline.food > 10 && healed) ? 'made-progress' : 'no-progress',
      healthBefore: baseline.health, healthNow: observation.health, foodBefore: baseline.food, foodNow: observation.food };
  }
  return null;
}

export async function watchExpedition(report, home, { gatherFood = false } = {}) {
  const offeredGoals = { ...reviewGoals };
  if (!gatherFood) delete offeredGoals['gather-food'];
  const recordsName = 'expedition-review-decisions.jsonl';
  const coach = await campaignCoach(report, (kind, message) => appendFile(join(report, 'playtest.log'),
    `[${new Date().toISOString()}] ${kind} | ${message}\n`), {
    offeredGoals, recordsName, reviewLimit: Infinity,
  });
  const deathRecord = join(report, 'last-owner-death');
  const adviceRecord = join(report, 'expedition-review.json');
  const acceptedRecord = join(report, 'expedition-review-accepted.json');
  const priorityRecord = join(report, 'campaign-priority.txt');
  const handoffRecord = join(report, 'campaign-stall-handoff.json');
  let requestedPriority = '';
  let previousDeath = (await readFile(deathRecord, 'utf8').catch(() => '')).trim();
  let previousAdvice = await readFile(adviceRecord, 'utf8').then(JSON.parse).catch(() => null);
  let first = !previousAdvice;
  let phaseStartTick = previousAdvice?.observedTick ?? 0;
  let offeredEvidence;
  let handedOff;
  const priorDecisions = previousAdvice ? await recentActions(join(report, recordsName)).catch(() => []) : [];
  let followUp = priorDecisions.findLast(row => row.event === 'outcome' && row.id === previousAdvice?.id)?.evidence ?? null;
  const trajectory = [];
  while ((await readFile(join(report, 'status'), 'utf8')).trim() === 'ready') {
    const death = (await readFile(deathRecord, 'utf8').catch(() => '')).trim();
    const rows = await recentActions(join(report, 'actions.jsonl')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const observation = reviewObservation(rows, Boolean(death && death !== previousDeath), home);
    if (observation) {
      observation.operatorPriority = await readFile(priorityRecord, 'utf8')
        .then(text => text.trim().slice(0, 800))
        .catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return '';
        });
      trajectory.push(observation);
      while (trajectory.length && trajectory[0].tick < observation.tick - 1_050) trajectory.shift();
      observation.review ??= reviewProgress(trajectory, phaseStartTick);
      let foragingInProgress = false;
      if (previousAdvice?.dimension === observation.dimension) {
        const accepted = await readFile(acceptedRecord, 'utf8').then(JSON.parse).catch(() => null);
        const measured = accepted?.id === previousAdvice.id
          ? measureReview(previousAdvice, accepted, observation, home)
          : observation.tick > previousAdvice.validUntil ? { result: 'no-acceptance-record' } : null;
        if (measured && !followUp) {
          followUp = measured;
          await coach.outcome(previousAdvice, measured.result, { tick: observation.tick, ...measured,
            attempted: accepted?.id === previousAdvice.id,
            researchId: previousAdvice.researchId });
          if (measured.result === 'no-progress') {
            await appendFile(join(report, 'playtest.log'),
              `[${new Date().toISOString()}] Review | The prior plan did not advance its objective. Checking how to regroup.\n`);
          }
        }
        observation.previousPlan = { goal: previousAdvice.goal, chosenAtTick: previousAdvice.observedTick, followUp };
        foragingInProgress = previousAdvice.goal === 'gather-food' && accepted?.id === previousAdvice.id && !followUp;
        if (followUp?.result === 'no-progress') {
          observation.review = 'the previous advice did not advance the objective; choose a materially different plan';
        } else if (followUp?.result === 'no-acceptance-record') {
          observation.review ??= 'the previous advice expired without an acceptance record; assess the current situation';
        }
      } else {
        followUp = null;
      }
      if (foragingInProgress && death === previousDeath) observation.review = null;
      if (first) observation.review ??= 'independent assessment of the watched campaign';
      if (observation.operatorPriority !== requestedPriority) observation.review = 'the run operator updated the campaign priority';
      observation.strategyResearch = await campaignStrategyContext(observation);
      const handoff = await readFile(handoffRecord, 'utf8').then(JSON.parse).catch(() => null);
      const anchor = handoff?.latest?.position;
      const localHandoff = handoff?.status === 'escalated' && handoff.latest?.dimension === observation.dimension
        && Array.isArray(anchor) && Math.hypot(observation.position.x - anchor[0],
          observation.position.y - anchor[1], observation.position.z - anchor[2]) <= 8
        && (!death || death === previousDeath);
      first = false;
      previousDeath = death;
      if (localHandoff) {
        if (handedOff !== handoff.opened_at) {
          handedOff = handoff.opened_at;
          await appendFile(join(report, 'playtest.log'),
            `[${new Date().toISOString()}] Review | Repeated local recovery handed to QA. Waiting for changed native evidence before asking again.\n`);
        }
        await setTimeout(3500);
        continue;
      }
      const region = [observation.position.x, observation.position.z].map(value => Math.floor(value / 12));
      const evidence = observation.review && JSON.stringify([
        observation.dimension, region, observation.review, previousAdvice?.goal, followUp?.result, observation.operatorPriority,
        observation.strategyResearch?.id,
      ]);
      if (coach.ready || evidence && evidence !== offeredEvidence && coach.shouldConsider(observation.tick, observation.review)) {
        if (!coach.ready) {
          offeredEvidence = evidence;
          requestedPriority = observation.operatorPriority;
        }
        const choice = await coach.consider(observation);
        if (choice) {
          phaseStartTick = observation.tick;
          const advice = { ...choice, dimension: observation.dimension, validUntil: observation.tick + 900 };
          previousAdvice = advice;
          followUp = null;
          const next = join(report, '.expedition-review.next');
          await writeFile(next, JSON.stringify(advice));
          await rename(next, adviceRecord);
        }
      }
    }
    await setTimeout(3500);
  }
}

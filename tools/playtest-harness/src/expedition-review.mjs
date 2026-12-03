import { appendFile, open, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { campaignCoach } from './expedition-coach.mjs';

const reviewGoals = {
  'stabilize': 'Pause forward progress and use carried food, reachable shelter or sleep to stabilize.',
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
  const review = seenDeath ? 'new death and regrouping'
    : player.health <= 12 || player.food <= 10 ? 'health or hunger is becoming a liability'
      : failedWalks.length >= 3 || drawn.length >= 10 && tiles.size <= 2 ? 'repeated navigation or little change in position'
        : null;
  return {
    tick: player.gameTime, review, dimension: player.dimension, position: player.position,
    health: player.health, food: player.food, saturation: player.saturation, burning: player.onFire,
    timeOfDay: player.timeOfDay, home,
    inventory: inventory?.map(({ id, count }) => ({ id, count })).slice(0, 43) ?? [],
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

export async function watchExpedition(report, home) {
  const coach = await campaignCoach(report, (kind, message) => appendFile(join(report, 'playtest.log'),
    `[${new Date().toISOString()}] ${kind} | ${message}\n`), {
    offeredGoals: reviewGoals, recordsName: 'expedition-review-decisions.jsonl',
  });
  const deathRecord = join(report, 'last-owner-death');
  const adviceRecord = join(report, 'expedition-review.json');
  let previousDeath = (await readFile(deathRecord, 'utf8').catch(() => '')).trim();
  let previousAdvice = await readFile(adviceRecord, 'utf8').then(JSON.parse).catch(() => null);
  let first = !previousAdvice;
  let phaseStartTick = previousAdvice?.observedTick ?? 0;
  const trajectory = [];
  while ((await readFile(join(report, 'status'), 'utf8')).trim() === 'ready') {
    const death = (await readFile(deathRecord, 'utf8').catch(() => '')).trim();
    const rows = await recentActions(join(report, 'actions.jsonl')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return [];
    });
    const observation = reviewObservation(rows, Boolean(death && death !== previousDeath), home);
    if (observation) {
      trajectory.push(observation);
      while (trajectory.length && trajectory[0].tick < observation.tick - 1_050) trajectory.shift();
      observation.review ??= reviewProgress(trajectory, phaseStartTick);
      if (previousAdvice) observation.previousPlan = { goal: previousAdvice.goal, chosenAtTick: previousAdvice.observedTick };
      if (first) observation.review ??= 'independent assessment of the watched campaign';
      first = false;
      previousDeath = death;
      if (coach.shouldConsider(observation.tick, observation.review)) {
        const choice = await coach.consider(observation);
        if (choice) {
          phaseStartTick = observation.tick;
          const advice = { ...choice, dimension: observation.dimension, validUntil: observation.tick + 900 };
          previousAdvice = advice;
          const next = join(report, '.expedition-review.next');
          await writeFile(next, JSON.stringify(advice));
          await rename(next, adviceRecord);
        }
      }
    }
    await setTimeout(3500);
  }
}

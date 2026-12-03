import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function campaignStrategyContext(observation, directory = join(homedir(),
  'Library/Application Support/MushroomQA/strategy-research/briefs')) {
  const priorGoal = observation.previousPlan?.goal;
  const topic = observation.inWater ? 'water'
    : observation.dimension === 'minecraft:the_nether' ? 'fortress'
      : priorGoal === 'gather-food' || observation.food <= 10 ? 'food'
        : priorGoal === 'scout-alternate' ? 'terrain' : 'gear';
  const preparesFortress = /fortress|blaze|fire protection/i.test(observation.operatorPriority ?? '');
  const relevant = [...new Set([topic, ...(preparesFortress ? ['fortress'] : [])])];
  for (const key of relevant) {
    const brief = await readFile(join(directory, key + '.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (!Number.isSafeInteger(brief?.id) || brief.topic !== key || !Array.isArray(brief.steps)) continue;
    return {
      id: brief.id, topic: key, edition: brief.edition, steps: brief.steps, evidence: brief.evidence,
      lastTrial: brief.last_trial,
      sources: brief.sources, priorOutcomes: (brief.history?.trials ?? []).slice(0, 6),
      priorAuditMatches: (brief.history?.audit_matches ?? []).slice(0, 4),
    };
  }
}

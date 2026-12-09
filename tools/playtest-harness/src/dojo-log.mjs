// Skill dojo (#301) drill 2: collect one log by hand from a random natural spot.
// Runs the production harvest routine with annealable knobs; defaults are production.
import { LOG_HARVEST_DEFAULTS, harvestReachableLog } from './expedition-home.mjs';

export const PRODUCTION_LOG = Object.freeze({ ...LOG_HARVEST_DEFAULTS });

export const LOG_SPACE = Object.freeze({
  logApproach: { type: 'enum', values: ['direct', 'survey'] },
  scanRadius: { type: 'int', min: 6, max: 32 },
  wideRadius: { type: 'int', min: 16, max: 48 },
  eyeWindow: { type: 'float', min: 2, max: 10 },
  maxScouting: { type: 'int', min: 4, max: 48 },
  searchLimit: { type: 'int', min: 2, max: 32 },
  approachStop: { type: 'float', min: 1.2, max: 3.5 },
  approachTicks: { type: 'int', min: 30, max: 160 },
  detours: { type: 'int', min: 0, max: 12 },
  attempts: { type: 'int', min: 2, max: 16 },
});

const TRY_TICKS = 1_200;

/** Higher is better: a log at all dominates, then speed; partial credit is not given. */
export function logScore({ collected, ticks }) {
  if (!collected) return 0;
  return Math.round((60 + 40 * Math.max(0, 1 - ticks / TRY_TICKS)) * 10) / 10;
}

class TryExpired extends Error {}

export async function logTry(action, arena, params) {
  const begin = (await action('observe')).gameTime;
  let calls = 0;
  // The harvest routine has no clock of its own; stop it at the try limit.
  const timed = async (name, args) => {
    calls++;
    const result = await action(name, args);
    if (name === 'observe' && result?.gameTime - begin > TRY_TICKS) throw new TryExpired();
    return result;
  };
  let item;
  let reason = 'gave_up';
  try {
    item = await harvestReachableLog(timed, undefined, undefined, params);
    if (item) reason = 'collected';
  } catch (error) {
    if (!(error instanceof TryExpired)) {
      reason = `error: ${String(error.message ?? error).slice(0, 120)}`;
    } else reason = 'timeout';
    await action('stop').catch(() => {});
  }
  const end = await action('observe');
  const outcome = {
    collected: Boolean(item), item: item ?? null, reason, ticks: end.gameTime - begin, calls,
    healthLost: 20 - (end.health ?? 20), dead: Boolean(end.dead),
  };
  return { ...outcome, score: logScore(outcome) };
}

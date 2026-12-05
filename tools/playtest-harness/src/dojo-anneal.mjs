// Skill dojo (#301) optimizer: parallel simulated-annealing chains over a drill's parameter space.
//
// Each round a chain proposes a mutation of its incumbent and both run on the same fresh arenas
// (paired tries, so terrain luck cancels). Temperature sets how bold proposals are: hot chains
// resample whole strategies, cold chains nudge numbers. Chains cool on wins and reheat on plateaus,
// and each chain has its own schedule; a bandit gives more rounds to the chain improving fastest.

export const BELTS = [
  ['white', 0], ['yellow', 50], ['orange', 60], ['green', 70], ['blue', 80], ['brown', 88], ['black', 95],
];

export function belt(score) {
  return BELTS.filter(([, floor]) => score >= floor).at(-1)[0];
}

// Deterministic PRNG so a saved state replays the same proposals.
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random) {
  const u = Math.max(random(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** Mutates params. T in [0, 1]: probability and size of each change grow with temperature. */
export function propose(params, space, temperature, random) {
  const keys = Object.keys(space);
  const rate = 0.15 + 0.6 * temperature;
  const next = { ...params };
  const mutate = key => {
    const dim = space[key];
    if (dim.type === 'bool') return !params[key];
    if (dim.type === 'enum') {
      const others = dim.values.filter(value => value !== params[key]);
      return others[Math.floor(random() * others.length)];
    }
    const span = dim.max - dim.min;
    const step = gaussian(random) * span * (0.05 + 0.45 * temperature);
    const value = Math.min(dim.max, Math.max(dim.min, params[key] + step));
    return dim.type === 'int' ? Math.round(value) : Math.round(value * 100) / 100;
  };
  for (const key of keys) if (random() < rate) next[key] = mutate(key);
  // Always move somewhere: a no-op proposal would waste a paired round.
  for (let guard = 0; keys.every(key => next[key] === params[key]) && guard < 20; guard++) {
    const key = keys[Math.floor(random() * keys.length)];
    next[key] = mutate(key);
  }
  return next;
}

/** Metropolis acceptance on the paired mean difference (points), scaled by temperature. */
export function accept(delta, temperature, random, scale = 8) {
  if (delta >= 0) return true;
  const t = Math.max(temperature, 1e-3);
  return random() < Math.exp(delta / (scale * t));
}

export const DEFAULT_SCHEDULES = [
  { name: 'fast-cool', start: 1.0, cooling: 0.7, reheat: 1.6, patience: 3 },
  { name: 'slow-cool', start: 1.0, cooling: 0.9, reheat: 1.3, patience: 5 },
  { name: 'restless', start: 0.8, cooling: 0.8, reheat: 2.5, patience: 2 },
];

export const MIN_SAMPLES = 12;

export function newState({ drill, production, schedules = DEFAULT_SCHEDULES, seed = 301, batch = 4 }) {
  return {
    drill, seed, batch, round: 0, nextArena: 1, level: 1, stats: {},
    production: { params: production },
    best: { params: production, score: null, samples: 0, chain: 'production' },
    chains: schedules.map(schedule => ({
      ...schedule, temperature: schedule.start, incumbent: production, incumbentScore: null,
      rounds: 0, accepted: 0, improvements: 0, stale: 0, gain: 0,
    })),
    history: [],
  };
}

/** UCB over chains: favor recent gain per round, keep exploring rarely-used chains. */
export function pickChain(state) {
  const total = state.chains.reduce((sum, chain) => sum + chain.rounds, 0) + 1;
  let pick = 0;
  let bestValue = -Infinity;
  state.chains.forEach((chain, index) => {
    const value = chain.rounds === 0 ? Infinity
      : chain.gain / chain.rounds + 4 * Math.sqrt(Math.log(total) / chain.rounds);
    if (value > bestValue) {
      bestValue = value;
      pick = index;
    }
  });
  return pick;
}

/** Plans the next round: which chain, the proposal, and the arena keys both arms run on. */
export function planRound(state, space) {
  const random = rng(state.seed * 7919 + state.round);
  const index = pickChain(state);
  const chain = state.chains[index];
  const candidate = propose(chain.incumbent, space, chain.temperature, random);
  const arenas = Array.from({ length: state.batch }, (_, i) => state.nextArena + i);
  return { round: state.round, chain: index, incumbent: chain.incumbent, candidate, arenas };
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Applies a finished round: scores are per arena, in the same order, for each arm. */
export function finishRound(state, plan, incumbentScores, candidateScores) {
  const random = rng(state.seed * 104729 + plan.round);
  const chain = state.chains[plan.chain];
  const incumbent = mean(incumbentScores);
  const candidate = mean(candidateScores);
  const delta = candidate - incumbent;
  const accepted = accept(delta, chain.temperature, random);
  const before = chain.temperature;
  chain.rounds++;
  if (accepted) {
    chain.incumbent = plan.candidate;
    chain.incumbentScore = candidate;
    chain.accepted++;
  } else chain.incumbentScore = incumbent;
  if (delta > 0 && accepted) {
    chain.improvements++;
    chain.gain += delta;
    chain.stale = 0;
    chain.temperature = Math.max(0.02, chain.temperature * chain.cooling);
  } else if (++chain.stale >= chain.patience) {
    chain.temperature = Math.min(1, chain.temperature * chain.reheat);
    chain.stale = 0;
  }
  // Every parameter set keeps a running record at the current level; the best needs MIN_SAMPLES tries.
  state.stats ??= {};
  for (const [params, scores] of [[plan.incumbent, incumbentScores], [plan.candidate, candidateScores]]) {
    const key = `${state.level ?? 1}|${JSON.stringify(params)}`;
    const record = state.stats[key] ??= { params, level: state.level ?? 1, n: 0, sum: 0, sumSq: 0 };
    for (const score of scores) {
      record.n++;
      record.sum += score;
      record.sumSq += score * score;
    }
  }
  const ranked = Object.values(state.stats)
    .filter(record => record.level === (state.level ?? 1) && record.n >= MIN_SAMPLES)
    .sort((a, b) => b.sum / b.n - a.sum / a.n);
  if (ranked.length) {
    const top = ranked[0];
    state.best = { params: top.params, score: top.sum / top.n, samples: top.n, level: top.level, chain: chain.name };
  }
  state.history.push({
    round: plan.round, chain: chain.name, temperatureBefore: Math.round(before * 1000) / 1000,
    temperatureAfter: Math.round(chain.temperature * 1000) / 1000, incumbent, candidate, delta, accepted,
    arenas: plan.arenas, candidateParams: plan.candidate,
  });
  state.round++;
  state.nextArena += plan.arenas.length;
  const leveled = maybeLevelUp(state);
  return { delta, accepted, temperature: chain.temperature, belt: belt(state.best.score ?? 0), leveled };
}

export const LEVEL_UP_SCORE = 90;

/** Mastery raises the drill level: a harder arena for everyone, and the chains reheat to explore it. */
export function maybeLevelUp(state) {
  const best = state.best;
  if (!(best?.samples >= MIN_SAMPLES) || best.level !== (state.level ?? 1) || best.score < LEVEL_UP_SCORE) return false;
  state.level = (state.level ?? 1) + 1;
  state.levels ??= [];
  state.levels.push({ level: state.level, round: state.round, from: best });
  for (const chain of state.chains) {
    chain.incumbent = best.params;
    chain.incumbentScore = null;
    chain.temperature = Math.max(chain.temperature, chain.start);
    chain.stale = 0;
  }
  state.best = { params: best.params, score: null, samples: 0, level: state.level, chain: 'level-up' };
  return true;
}

/** Paired comparison summary: mean difference, a 95% interval, and a two-sided normal-approximation p. */
export function pairedSummary(base, candidate) {
  const diffs = base.map((value, index) => candidate[index] - value);
  const n = diffs.length;
  const mean = diffs.reduce((sum, value) => sum + value, 0) / n;
  const variance = n > 1 ? diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1) : 0;
  const se = Math.sqrt(variance / n);
  const z = se > 0 ? mean / se : (mean === 0 ? 0 : Infinity);
  const p = se > 0 ? 2 * (1 - normalCdf(Math.abs(z))) : (mean === 0 ? 1 : 0);
  return { n, meanDiff: mean, ci95: [mean - 1.96 * se, mean + 1.96 * se], p,
    baseMean: base.reduce((a, b) => a + b, 0) / n, candidateMean: candidate.reduce((a, b) => a + b, 0) / n };
}

function normalCdf(x) {
  // Abramowitz-Stegun 7.1.26 via erf.
  const t = 1 / (1 + 0.3275911 * x / Math.SQRT2);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592)
    * t * Math.exp(-(x * x) / 2);
  return 0.5 * (1 + erf);
}

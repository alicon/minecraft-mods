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
export function propose(params, space, temperature, random, singleKnob = false) {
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
    const step = gaussian(random) * span * (0.05 + 0.85 * temperature ** 2);
    const value = Math.min(dim.max, Math.max(dim.min, params[key] + step));
    return dim.type === 'int' ? Math.round(value) : Math.round(value * 100) / 100;
  };
  if (!singleKnob) for (const key of keys) if (random() < rate) next[key] = mutate(key);
  // Always move somewhere: a no-op proposal would waste a paired round.
  for (let guard = 0; keys.every(key => next[key] === params[key]) && guard < 20; guard++) {
    const key = keys[Math.floor(random() * keys.length)];
    next[key] = mutate(key);
  }
  if (keys.every(key => next[key] === params[key])) {
    const key = keys.find(key => Number.isFinite(space[key].min) && space[key].min < space[key].max);
    if (key) {
      const dim = space[key];
      const unit = dim.type === 'int' ? 1 : 0.01;
      const value = params[key] + unit <= dim.max ? params[key] + unit : params[key] - unit;
      next[key] = Math.max(dim.min, Math.min(dim.max, value));
    }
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
  { name: 'fast-cool', start: 1.0, cooling: 0.7, reheat: 1.6, patience: 3, batchScale: 2 / 3 },
  { name: 'slow-cool', start: 1.0, cooling: 0.9, reheat: 1.3, patience: 5, batchScale: 1 },
  { name: 'high-reheat', start: 1.0, cooling: 0.8, reheat: 2.5, patience: 2, batchScale: 1 / 2 },
];

export const MIN_SAMPLES = 12;
const CLEAR_WIN_POINTS = 4;
const CLEAR_WIN_PAIRS = 3;

export function applyHotStart(state) {
  if (state.hotStart) return;
  for (const chain of state.chains) {
    chain.start = 1;
    chain.temperature = 1;
    chain.stale = 0;
  }
  state.hotStart = true;
}

export function approachAxis(space) {
  return Object.keys(space).find(key => space[key].type === 'enum');
}

export function newState({ drill, production, schedules = DEFAULT_SCHEDULES, seed = 301, batch = 6, optimizer }) {
  return {
    drill, seed, batch, ...(optimizer ? { optimizer, elites: {}, hotStart: schedules.every(schedule => schedule.start === 1) } : {}), round: 0, nextArena: 1, level: 1, stats: {},
    production: { params: production },
    best: { params: production, score: null, samples: 0, chain: 'production' },
    chains: schedules.map(schedule => ({
      ...schedule, temperature: schedule.start, incumbent: production, incumbentScore: null,
      rounds: 0, accepted: 0, improvements: 0, stale: 0, gain: 0,
    })),
    history: [],
  };
}

function statsKey(level, params) {
  return `${level}|${JSON.stringify(params)}`;
}

function restoreImplicitApproach(state, production, axis) {
  if (!axis || !Object.hasOwn(production, axis) || Object.hasOwn(state.production?.params ?? {}, axis)) return;
  const withDefault = params => params && !Object.hasOwn(params, axis) ? { ...params, [axis]: production[axis] } : params;
  const restore = record => {
    if (record) record.params = withDefault(record.params);
  };
  state.stats = Object.fromEntries(Object.values(state.stats ?? {}).map(record => {
    restore(record);
    return [statsKey(record.level, record.params), record];
  }));
  for (const record of Object.values(state.elites ?? {})) restore(record);
  restore(state.best);
  restore(state.provisional);
  for (const chain of state.chains) chain.incumbent = withDefault(chain.incumbent);
  for (const round of state.history ?? []) round.candidateParams = withDefault(round.candidateParams);
}

/** Forget scores earned with parameters the current drill cannot execute. */
export function discardRetiredScores(state, production, space) {
  const axis = approachAxis(space);
  restoreImplicitApproach(state, production, axis);
  const current = params => params && typeof params === 'object'
    && Object.keys(production).every(key => Object.hasOwn(params, key))
    && Object.entries(params).every(([key, value]) => {
      const knob = Object.hasOwn(space, key) ? space[key] : null;
      if (!knob) return Object.hasOwn(production, key) && Object.is(value, production[key]);
      if (knob.type === 'enum') return knob.values.includes(value);
      if (knob.type === 'bool') return typeof value === 'boolean';
      return Number.isFinite(value) && value >= knob.min && value <= knob.max
        && (knob.type !== 'int' || Number.isInteger(value));
    });
  const keep = records => Object.fromEntries(Object.entries(records ?? {}).filter(([, record]) => current(record?.params)));
  const stats = keep(state.stats);
  const elites = keep(state.elites);
  let removed = Object.keys(state.stats ?? {}).length - Object.keys(stats).length
    + Object.keys(state.elites ?? {}).length - Object.keys(elites).length;
  state.stats = stats;
  state.production = { ...state.production, params: production };
  if (state.optimizer === 'portfolio' || state.elites) state.elites = elites;
  if (state.approachElites) {
    const previous = state.approachElites;
    state.approachElites = state.approachAxis === axis
      ? Object.fromEntries(Object.entries(previous).map(([level, records]) => [level, keep(records)])) : {};
    const count = levels => Object.values(levels).reduce((sum, items) => sum + Object.keys(items).length, 0);
    removed += count(previous) - count(state.approachElites);
  }
  if (state.provisional && !current(state.provisional.params)) {
    delete state.provisional;
    removed++;
  }
  if (!current(state.best?.params)) {
    state.best = elites[state.level] ?? { params: production, score: null, samples: 0, level: state.level, chain: 'production' };
    removed++;
  }
  for (const chain of state.chains) {
    if (current(chain.incumbent)) continue;
    Object.assign(chain, { incumbent: production, incumbentScore: null, temperature: chain.start,
      rounds: 0, accepted: 0, improvements: 0, stale: 0, gain: 0, pairs: 0, reward: 0, clearWins: 0, voidRounds: 0 });
    removed++;
  }
  return removed;
}

/** UCB over chains: favor recent gain per round, keep exploring rarely-used chains. */
export function pickChain(state) {
  const total = state.chains.reduce((sum, chain) => sum + chain.rounds, 0) + 1;
  let pick = 0;
  let bestValue = -Infinity;
  const observedPairs = state.chains.reduce((sum, chain) => sum + (chain.pairs ?? 0), 1);
  state.chains.forEach((chain, index) => {
    const exploration = state.optimizer === 'portfolio'
      ? (chain.reward ?? 0) + 1.5 * Math.sqrt(Math.log(observedPairs) / Math.max(1, chain.pairs ?? 0))
      : chain.gain / chain.rounds + 4 * Math.sqrt(Math.log(total) / chain.rounds);
    const value = chain.rounds + (chain.voidRounds ?? 0) === 0 ? Infinity
      : exploration;
    if (value > bestValue) {
      bestValue = value;
      pick = index;
    }
  });
  return pick;
}

/** Plans the next round: which chain, the proposal, and the arena keys both arms run on. */
export function planRound(state, space, availablePairs = Infinity) {
  const random = rng(state.seed * 7919 + state.round);
  const index = pickChain(state);
  const chain = state.chains[index];
  const structural = Object.keys(space).filter(key => space[key].structural);
  const numeric = Object.keys(space).filter(key => !space[key].structural);
  const structuralChance = Math.min(0.9, 1.1 * chain.temperature ** 2);
  const hot = structural.length > 0 && (!numeric.length || (chain.temperature >= 0.35
    && ((chain.rounds === 0 && chain.temperature === 1) || random() < structuralChance)));
  const keys = hot ? structural : numeric;
  const mutationSpace = state.optimizer === 'portfolio' && keys.length
    ? Object.fromEntries(keys.map(key => [key, space[key]])) : space;
  const axis = state.optimizer === 'portfolio' ? approachAxis(space) : undefined;
  const seen = new Set(axis && hot ? Object.values(state.stats ?? {})
    .filter(record => record.level === state.level).map(record => record.params[axis]) : []);
  const unseen = axis && hot ? space[axis].values.filter(value => value !== chain.incumbent[axis] && !seen.has(value)) : [];
  const candidate = unseen.length
    ? { ...chain.incumbent, [axis]: unseen[Math.floor(random() * unseen.length)] }
    : propose(chain.incumbent, mutationSpace, chain.temperature, random, state.singleKnob || state.optimizer === 'portfolio');
  const pairs = state.optimizer === 'portfolio'
    ? Math.min(availablePairs, Math.max(2, Math.round((chain.batchScale ?? 1) * state.batch))) : state.batch;
  const arenas = Array.from({ length: pairs }, (_, i) => state.nextArena + i);
  return { round: state.round, chain: index, incumbent: chain.incumbent, candidate, arenas,
    mutation: state.optimizer === 'portfolio' && hot ? 'structural' : 'parameter',
    ...(axis ? { approachAxis: axis } : {}) };
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;

/** Applies a finished round: scores are per arena, in the same order, for each arm. */
export function finishRound(state, plan, incumbentScores, candidateScores) {
  const random = rng(state.seed * 104729 + plan.round);
  const chain = state.chains[plan.chain];
  const incumbent = mean(incumbentScores);
  const candidate = mean(candidateScores);
  const delta = candidate - incumbent;
  const evidence = state.singleKnob ? pairedSummary(incumbentScores, candidateScores) : null;
  const portfolio = state.optimizer === 'portfolio';
  const lossScale = portfolio ? 8 + 48 * chain.temperature ** 2 : 8;
  const accepted = state.singleKnob
    ? evidence.n === state.batch && evidence.ci95?.[0] > 0
    : accept(delta, chain.temperature, random, lossScale);
  const clearWin = accepted && (portfolio
    ? delta >= CLEAR_WIN_POINTS && incumbentScores.length >= CLEAR_WIN_PAIRS
      && pairedSummary(incumbentScores, candidateScores).ci95?.[0] > 0
    : delta > 0);
  const before = chain.temperature;
  chain.rounds++;
  if (state.optimizer === 'portfolio') {
    chain.pairs = (chain.pairs ?? 0) + incumbentScores.length;
    const gainPerTry = (accepted ? delta : 0) / (2 * incumbentScores.length);
    chain.reward = (chain.reward ?? 0) * 0.75 + 0.25 * gainPerTry;
  }
  if (accepted) {
    chain.incumbent = plan.candidate;
    chain.incumbentScore = candidate;
    chain.accepted++;
  } else chain.incumbentScore = incumbent;
  if (delta > 0 && accepted) {
    chain.improvements++;
    chain.gain += delta;
  }
  if (clearWin) {
    chain.clearWins = (chain.clearWins ?? 0) + 1;
    chain.stale = 0;
    chain.temperature = Math.max(0.02, chain.temperature * chain.cooling);
  } else if (++chain.stale >= chain.patience) {
    chain.temperature = Math.min(1, chain.temperature * chain.reheat);
    chain.stale = 0;
  }
  // Every parameter set keeps a running record at the current level; the best needs MIN_SAMPLES tries.
  state.stats ??= {};
  for (const [params, scores] of [[plan.incumbent, incumbentScores], [plan.candidate, candidateScores]]) {
    const key = statsKey(state.level ?? 1, params);
    const record = state.stats[key] ??= { params, level: state.level ?? 1, n: 0, sum: 0, sumSq: 0 };
    for (const score of scores) {
      record.n++;
      record.sum += score;
      record.sumSq += score * score;
    }
  }
  const score = record => ({ params: record.params, score: record.sum / record.n, samples: record.n,
    level: record.level, chain: chain.name });
  const ranked = Object.values(state.stats).filter(record => record.level === (state.level ?? 1))
    .sort((a, b) => b.sum / b.n - a.sum / a.n);
  const axis = plan.approachAxis;
  if (axis) {
    if (state.approachAxis !== axis) state.approachElites = {};
    state.approachAxis = axis;
    state.approachElites ??= {};
    const approaches = new Map();
    for (const record of ranked) {
      const value = record.params[axis];
      const prior = approaches.get(value);
      if (typeof value === 'string' && (!prior || (prior.n < MIN_SAMPLES && record.n >= MIN_SAMPLES))) {
        approaches.set(value, record);
      }
    }
    // Keep profiles from under-sampled approaches available for later rounds, without calling them confirmed wins.
    const profiles = Object.fromEntries([...approaches].map(([value, record]) => [value, score(record)]));
    state.approachElites[state.level] = { ...state.approachElites[state.level], ...profiles };
  }
  if (state.optimizer === 'portfolio') state.provisional = score(ranked[0]);
  const qualified = ranked.find(record => record.n >= MIN_SAMPLES);
  if (state.singleKnob) {
    state.best = { params: accepted ? plan.candidate : plan.incumbent, score: accepted ? candidate : incumbent,
      samples: incumbentScores.length, level: state.level, chain: chain.name };
  } else if (qualified) {
    const candidateElite = score(qualified);
    if (state.optimizer === 'portfolio') {
      const prior = state.elites[qualified.level];
      if (!prior || candidateElite.score > prior.score
          || (candidateElite.score === prior.score && candidateElite.samples > prior.samples)) {
        state.elites[qualified.level] = candidateElite;
      }
      state.best = state.elites[qualified.level];
    } else state.best = candidateElite;
  }
  state.history.push({
    round: plan.round, chain: chain.name, temperatureBefore: Math.round(before * 1000) / 1000,
    temperatureAfter: Math.round(chain.temperature * 1000) / 1000, incumbent, candidate, delta, accepted, clearWin,
    arenas: plan.arenas, level: state.level, mutation: plan.mutation, candidateParams: plan.candidate, ...(evidence ? { evidence } : {}),
    ...(axis ? { approachAxis: axis, incumbentApproach: plan.incumbent[axis], candidateApproach: plan.candidate[axis] } : {}),
  });
  state.round++;
  state.nextArena += plan.arenas.length;
  const leveled = maybeLevelUp(state);
  return { delta, accepted, clearWin, temperature: chain.temperature, belt: belt(state.best.score ?? 0), leveled };
}

/** A transfer verdict reheats the portfolio once without discarding its elites. */
export function reheatFromTransfer(state, receipt) {
  if (!receipt || receipt === state.lastTransferReject) return false;
  for (const chain of state.chains) {
    chain.temperature = Math.max(chain.start, Math.min(1, chain.temperature * chain.reheat));
    chain.stale = 0;
  }
  state.lastTransferReject = receipt;
  return true;
}

export const LEVEL_UP_SCORE = 90;

/** Mastery raises the drill level: a harder arena for everyone, and the chains reheat to explore it. */
export function maybeLevelUp(state) {
  const best = state.best;
  if ((state.level ?? 1) >= (state.maxLevel ?? Infinity) || !(best?.samples >= MIN_SAMPLES) || best.level !== (state.level ?? 1) || best.score < LEVEL_UP_SCORE) return false;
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

export const CONFIRM_MIN_PAIRS = 20;

// Two-sided 95% Student t quantiles by degrees of freedom; beyond 30 the normal value is close enough.
const T95 = [NaN, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160,
  2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];

/**
 * Paired comparison: mean difference, a t-based 95% interval, and a two-sided sign-flip permutation p
 * (exact up to 16 pairs, 20,000 seeded resamples beyond). Fewer than CONFIRM_MIN_PAIRS pairs is incomplete.
 */
export function pairedSummary(base, candidate) {
  const diffs = base.map((value, index) => candidate[index] - value);
  const n = diffs.length;
  const mean = n ? diffs.reduce((sum, value) => sum + value, 0) / n : NaN;
  const out = {
    n, meanDiff: mean, complete: n >= CONFIRM_MIN_PAIRS, minPairs: CONFIRM_MIN_PAIRS,
    baseMean: n ? base.reduce((a, b) => a + b, 0) / n : NaN,
    candidateMean: n ? candidate.reduce((a, b) => a + b, 0) / n : NaN,
    ci95: null, p: null,
  };
  if (n < 2) return out;
  const variance = diffs.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const half = (T95[n - 1] ?? 1.96) * Math.sqrt(variance / n);
  out.ci95 = [mean - half, mean + half];
  out.p = signFlipP(diffs);
  return out;
}

function signFlipP(diffs) {
  const n = diffs.length;
  const observed = Math.abs(diffs.reduce((a, b) => a + b, 0));
  const extreme = total => Math.abs(total) >= observed - 1e-9;
  if (n <= 16) {
    let hits = 0;
    for (let mask = 0; mask < 1 << n; mask++) {
      let total = 0;
      for (let i = 0; i < n; i++) total += mask & (1 << i) ? -diffs[i] : diffs[i];
      if (extreme(total)) hits++;
    }
    return hits / (1 << n);
  }
  const random = rng(n * 7919);
  const draws = 20_000;
  let hits = 1;
  for (let draw = 0; draw < draws; draw++) {
    let total = 0;
    for (const value of diffs) total += random() < 0.5 ? -value : value;
    if (extreme(total)) hits++;
  }
  return hits / (draws + 1);
}

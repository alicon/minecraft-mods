const assert = require('node:assert/strict');
const test = require('node:test');

let anneal;
let walk;
test.before(async () => {
  anneal = await import('./dojo-anneal.mjs');
  walk = await import('./dojo-walk.mjs');
});

test('belts follow the score floors', () => {
  assert.equal(anneal.belt(0), 'white');
  assert.equal(anneal.belt(61), 'orange');
  assert.equal(anneal.belt(95), 'black');
});

test('hot proposals change more than cold ones and stay inside the space', () => {
  const { propose, rng } = anneal;
  const { PRODUCTION_WALK, WALK_SPACE } = walk;
  const changes = temperature => {
    const random = rng(7);
    let total = 0;
    for (let i = 0; i < 200; i++) {
      const next = propose(PRODUCTION_WALK, WALK_SPACE, temperature, random);
      for (const [key, dim] of Object.entries(WALK_SPACE)) {
        if (dim.type === 'int' || dim.type === 'float') assert.ok(next[key] >= dim.min && next[key] <= dim.max, key);
        if (dim.type === 'enum') assert.ok(dim.values.includes(next[key]), key);
        if (next[key] !== PRODUCTION_WALK[key]) total++;
      }
    }
    return total;
  };
  assert.ok(changes(1) > changes(0.05) * 1.5, `hot ${changes(1)} vs cold ${changes(0.05)}`);
});

test('every proposal moves at least one parameter', () => {
  const { propose, rng } = anneal;
  const { PRODUCTION_WALK, WALK_SPACE } = walk;
  const random = rng(3);
  for (let i = 0; i < 100; i++) {
    const next = propose(PRODUCTION_WALK, WALK_SPACE, 0, random);
    assert.ok(Object.keys(WALK_SPACE).some(key => next[key] !== PRODUCTION_WALK[key]));
  }
});

test('Metropolis acceptance: always takes gains, takes losses more often when hot', () => {
  const { accept, rng } = anneal;
  assert.equal(accept(0.1, 0.01, () => 0.99), true);
  const rate = temperature => {
    const random = rng(11);
    let taken = 0;
    for (let i = 0; i < 1000; i++) if (accept(-5, temperature, random)) taken++;
    return taken;
  };
  assert.ok(rate(1) > rate(0.1) + 200, `hot ${rate(1)} cold ${rate(0.1)}`);
});

test('chains cool on wins, reheat on plateaus, and the best set needs enough samples', () => {
  const { newState, planRound, finishRound, MIN_SAMPLES } = anneal;
  const { PRODUCTION_WALK, WALK_SPACE } = walk;
  const state = newState({ drill: 'walk', production: PRODUCTION_WALK, batch: 2 });
  const plan = planRound(state, WALK_SPACE);
  const chain = state.chains[plan.chain];
  const start = chain.temperature;
  const verdict = finishRound(state, plan, [50, 60], [80, 85]);
  assert.equal(verdict.accepted, true);
  assert.ok(chain.temperature < start);
  assert.equal(state.best.score, null, 'two tries are not enough to crown a best');
  assert.deepEqual(plan.arenas, [1, 2]);
  assert.deepEqual(planRound(state, WALK_SPACE).arenas, [3, 4]);
  // Same candidate measured again until it has MIN_SAMPLES tries.
  for (let i = 2; i < MIN_SAMPLES; i += 2) {
    finishRound(state, { ...plan, round: state.round, incumbent: plan.candidate }, [80, 85], [10, 10]);
  }
  assert.deepEqual(state.best.params, plan.candidate);
  assert.ok(state.best.samples >= MIN_SAMPLES);
  // A plateau of rejected losses reheats a cold chain.
  chain.temperature = 0.1;
  chain.stale = 0;
  const cooled = chain.temperature;
  for (let i = 0; i < chain.patience + 1; i++) {
    const next = planRound(state, WALK_SPACE);
    finishRound(state, { ...next, chain: plan.chain }, [90, 90], [0, 0]);
  }
  assert.ok(chain.temperature > cooled, `${chain.temperature} vs ${cooled}`);
});

test('mastery levels the drill up and reheats every chain', () => {
  const { newState, finishRound, MIN_SAMPLES, LEVEL_UP_SCORE } = anneal;
  const { PRODUCTION_WALK } = walk;
  const state = newState({ drill: 'walk', production: PRODUCTION_WALK, batch: MIN_SAMPLES });
  state.chains.forEach(c => { c.temperature = 0.05; });
  const plan = { round: 0, chain: 0, incumbent: PRODUCTION_WALK, candidate: { ...PRODUCTION_WALK, preTurn: true },
    arenas: Array.from({ length: MIN_SAMPLES }, (_, i) => i + 1) };
  const scores = Array(MIN_SAMPLES).fill(LEVEL_UP_SCORE + 5);
  const verdict = finishRound(state, plan, Array(MIN_SAMPLES).fill(60), scores);
  assert.equal(verdict.leveled, true);
  assert.equal(state.level, 2);
  assert.ok(state.chains.every(c => c.temperature >= c.start && c.incumbent.preTurn === true));
  assert.equal(state.best.score, null);
});

test('paired summary reports the difference, interval and significance', () => {
  const { pairedSummary } = anneal;
  const base = [50, 60, 55, 65, 58, 52, 61, 57, 59, 54];
  const better = base.map(v => v + 10 + (v % 3));
  const summary = pairedSummary(base, better);
  assert.ok(summary.meanDiff > 10 && summary.ci95[0] > 0 && summary.p < 0.001, JSON.stringify(summary));
  const same = pairedSummary(base, base.map((v, i) => v + (i % 2 ? 1 : -1)));
  assert.ok(same.p > 0.5, JSON.stringify(same));
});

test('the bandit tries every chain once before favoring gains', () => {
  const { newState, pickChain } = anneal;
  const state = newState({ drill: 'walk', production: {} });
  const seen = new Set();
  for (const chain of state.chains) {
    const index = pickChain(state);
    seen.add(index);
    state.chains[index].rounds = 1;
  }
  assert.equal(seen.size, state.chains.length);
  state.chains[1].gain = 50;
  assert.equal(pickChain(state), 1);
});

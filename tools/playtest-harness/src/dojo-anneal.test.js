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

test('paired summary: significant on a real gain, refuses tiny samples, calm on noise', () => {
  const { pairedSummary, CONFIRM_MIN_PAIRS } = anneal;
  const base = Array.from({ length: 24 }, (_, i) => 50 + (i * 7) % 15);
  const better = base.map((v, i) => v + 8 + (i % 4));
  const summary = pairedSummary(base, better);
  assert.ok(summary.complete && summary.meanDiff > 8 && summary.ci95[0] > 0 && summary.p < 0.001, JSON.stringify(summary));
  const one = pairedSummary([0], [80]);
  assert.equal(one.complete, false);
  assert.equal(one.ci95, null);
  assert.equal(one.p, null);
  const few = pairedSummary([0, 0, 0], [80, 80, 80]);
  assert.equal(few.complete, false);
  assert.ok(few.p >= 0.25, `three pairs cannot be very significant, p=${few.p}`);
  const noise = pairedSummary(base, base.map((v, i) => v + (i % 2 ? 3 : -3)));
  assert.ok(noise.p > 0.5 && noise.ci95[0] < 0 && noise.ci95[1] > 0, JSON.stringify(noise));
  assert.ok(CONFIRM_MIN_PAIRS >= 20);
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

test('hot search measures untried approaches and keeps a weaker approach at the same level', () => {
  const { newState, planRound, finishRound, discardRetiredScores } = anneal;
  const production = { route: 'direct', spacing: 5 };
  const space = { route: { type: 'enum', values: ['direct', 'ledge', 'reroute'], structural: true },
    spacing: { type: 'int', min: 0, max: 10 } };
  const state = newState({ drill: 'walk', production, optimizer: 'portfolio' });
  state.maxLevel = 1;
  const first = planRound(state, space);
  const score = params => params.route === 'direct' ? 80 : params.route === 'ledge' ? 60 : 70;
  const finish = plan => finishRound(state, plan, plan.arenas.map(() => score(plan.incumbent)),
    plan.arenas.map(() => score(plan.candidate)));
  finish(first);
  const second = planRound(state, space);
  assert.equal(second.approachAxis, 'route');
  assert.notEqual(second.candidate.route, first.candidate.route);
  finish(second);
  assert.deepEqual(Object.keys(state.approachElites[1]).sort(), ['direct', 'ledge', 'reroute']);
  assert.equal(state.approachElites[1].ledge.score, 60);
  assert.equal(state.history[1].candidateApproach, second.candidate.route);
  discardRetiredScores(state, production, { ...space, route: { ...space.route, values: ['direct', 'reroute'] } });
  assert.deepEqual(Object.keys(state.approachElites[1]).sort(), ['direct', 'reroute']);
});

test('resuming an older drill credits an implicit approach to its explicit default', () => {
  const { newState, planRound, finishRound, discardRetiredScores } = anneal;
  const oldProduction = { spacing: 5 };
  const oldSpace = { spacing: { type: 'int', min: 0, max: 10 } };
  const state = newState({ drill: 'log', production: oldProduction, optimizer: 'portfolio' });
  state.maxLevel = 1;
  const plan = planRound(state, oldSpace);
  finishRound(state, plan, plan.arenas.map(() => 55), plan.arenas.map(() => 63));
  const production = { ...oldProduction, route: 'direct' };
  const space = { ...oldSpace, route: { type: 'enum', values: ['direct', 'survey'], structural: true } };
  assert.equal(discardRetiredScores(state, production, space), 0);
  assert.equal(Object.keys(state.stats).length, 2);
  assert.ok(Object.values(state.stats).every(record => record.params.route === 'direct'));
  assert.ok(state.chains.every(chain => chain.incumbent.route === 'direct'));
  assert.equal(planRound(state, space).candidate.route, 'survey');
});

test('practice changes one knob and only retains a complete matched improvement', () => {
  const { newState, planRound, finishRound } = anneal;
  const production = { turn: false, sprint: false };
  const state = newState({ drill: 'walk', production, batch: 100 });
  state.singleKnob = true;
  state.maxLevel = 1;
  const plan = planRound(state, { turn: { type: 'bool' }, sprint: { type: 'bool' } });
  assert.equal(Object.keys(production).filter(key => production[key] !== plan.candidate[key]).length, 1);
  const base = Array(100).fill(72);
  assert.equal(finishRound(state, plan, base, Array(100).fill(72)).accepted, false);
  assert.deepEqual(state.best.params, production);
  const drift = { ...plan, round: 1 };
  assert.equal(finishRound(state, drift, base.slice(1), Array(99).fill(79)).accepted, false);
  assert.equal(finishRound(state, { ...plan, round: 2 }, base, Array(100).fill(79)).accepted, true);
  assert.deepEqual(state.best.params, plan.candidate);
});


test('portfolio schedules split the budget, change mechanisms when hot, and reheat once per rejection', () => {
  const { newState, planRound, finishRound, reheatFromTransfer } = anneal;
  const state = newState({ drill: 'walk', production: { route: 'direct', spacing: 5 }, optimizer: 'portfolio' });
  state.maxLevel = 1;
  const space = {
    route: { type: 'enum', values: ['direct', 'detour'], structural: true },
    spacing: { type: 'int', min: 0, max: 10 },
  };
  const seen = [];
  for (let round = 0; round < 3; round++) {
    const plan = planRound(state, space);
    if (round === 0) {
      assert.equal(plan.mutation, 'structural');
      assert.deepEqual(plan.candidate, { route: 'detour', spacing: 5 });
    }
    seen.push([state.chains[plan.chain].name, plan.arenas.length]);
    finishRound(state, plan, plan.arenas.map(() => 65), plan.arenas.map(() => 74));
  }
  assert.deepEqual(seen, [['fast-cool', 4], ['slow-cool', 6], ['high-reheat', 3]]);
  assert.ok(state.best.samples >= 12);
  const elite = state.best;
  for (const chain of state.chains) chain.temperature = 0.1;
  const cold = planRound(state, space, 2);
  assert.equal(cold.mutation, 'parameter');
  assert.equal(cold.candidate.route, cold.incumbent.route);
  assert.equal(cold.arenas.length, 2);
  assert.equal(reheatFromTransfer(state, 'reject-sha'), true);
  assert.ok(state.chains.every(chain => chain.temperature >= chain.start));
  assert.equal(reheatFromTransfer(state, 'reject-sha'), false);
  assert.equal(state.best, elite);
});

test('every portfolio starts hot, tolerates early losses, and cools only after a clear paired win', () => {
  const { applyHotStart, finishRound, newState, planRound } = anneal;
  const opts = { drill: 'walk', production: { route: 'direct', spacing: 5 }, optimizer: 'portfolio' };
  const space = {
    route: { type: 'enum', values: ['direct', 'detour'], structural: true },
    spacing: { type: 'int', min: 0, max: 10 },
  };
  const state = newState(opts);
  for (let index = 0; index < state.chains.length; index++) {
    const plan = planRound(state, space);
    assert.equal(state.chains[plan.chain].temperature, 1);
    assert.equal(plan.mutation, 'structural');
    state.chains[plan.chain].rounds++;
  }

  const plan = { ...planRound(state, space), chain: 0 };
  const chain = state.chains[0];
  for (const scores of [[61, 61, 61, 61], [60, 60, 60, 100], [80, 80]]) {
    const verdict = finishRound(state, plan, scores.map(() => 60), scores);
    assert.equal(verdict.accepted, true);
    assert.equal(verdict.clearWin, false);
    assert.equal(chain.temperature, 1);
  }
  const clear = finishRound(state, plan, [60, 60, 60, 60], [66, 66, 66, 66]);
  assert.equal(clear.clearWin, true);
  assert.equal(chain.temperature, chain.cooling);
  applyHotStart(state);
  assert.equal(chain.temperature, chain.cooling);
  const saved = { chains: [{ start: 0.72, temperature: 0.4, stale: 2 }] };
  applyHotStart(saved);
  assert.deepEqual(saved.chains[0], { start: 1, temperature: 1, stale: 0 });

  let accepted = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const hot = newState({ ...opts, seed });
    const verdict = finishRound(hot, planRound(hot, space), [65, 65, 65, 65], [45, 45, 45, 45]);
    accepted += Number(verdict.accepted);
  }
  assert.ok(accepted >= 120 && accepted <= 165, `accepted ${accepted}/200 twenty-point losses`);
});

test('the next paired round cannot resurrect an elite from a retired setting', () => {
  const { discardRetiredScores, finishRound, newState, planRound } = anneal;
  const production = { route: 'direct' };
  const space = { route: { type: 'enum', values: ['direct', 'pathfinder'], structural: true } };
  const state = newState({ drill: 'walk', production, optimizer: 'portfolio' });
  const retired = { route: 'dig-one-off' };
  state.stats.old = { params: retired, level: 1, n: 12, sum: 1140, sumSq: 108300 };
  state.stats.current = { params: production, level: 1, n: 12, sum: 720, sumSq: 43200 };
  state.best = state.elites[1] = state.provisional = { params: retired, level: 1, score: 95, samples: 12 };
  Object.assign(state.chains[0], { incumbent: retired, incumbentScore: 95, temperature: 0.2, pairs: 24, reward: 10 });

  assert.equal(discardRetiredScores(state, production, space), 5);
  assert.equal(state.chains[0].temperature, 1);
  assert.equal(state.chains[0].pairs, 0);
  assert.ok(state.stats.current);
  finishRound(state, planRound(state, space), [20, 20], [25, 25]);
  assert.equal(state.level, 1);
  assert.deepEqual(state.best.params, production);
  assert.equal(discardRetiredScores(state, production, space), 0);
});

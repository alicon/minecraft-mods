const assert = require('node:assert/strict');
const test = require('node:test');

let survive;
test.before(async () => {
  survive = await import('./dojo-survive.mjs');
});

test('production knobs fit the search space', () => {
  for (const [key, dim] of Object.entries(survive.SURVIVE_SPACE)) {
    const value = survive.PRODUCTION_SURVIVE[key];
    if (dim.type === 'bool') assert.equal(typeof value, 'boolean', key);
    else if (dim.type === 'enum') assert.ok(dim.values.includes(value), key);
    else assert.ok(value >= dim.min && value <= dim.max, `${key}=${value}`);
  }
});

test('surviving always beats dying, and more health beats less', () => {
  const { surviveScore } = survive;
  assert.ok(surviveScore({ survived: true, health: 1, aliveTicks: 600 }) > surviveScore({ survived: false, aliveTicks: 599 }));
  assert.ok(surviveScore({ survived: true, health: 18, aliveTicks: 600 }) > surviveScore({ survived: true, health: 6, aliveTicks: 600 }));
  assert.equal(surviveScore({ survived: true, health: 20, aliveTicks: 600 }), 100);
});

test('a quiet night eats when hungry and survives', async () => {
  let time = 0;
  const calls = [];
  const state = { food: 10 };
  const action = async (name, args) => {
    calls.push(name);
    if (name === 'observe') {
      time += 40;
      return { gameTime: time, inWorld: true, dead: false, onGround: true, health: 14, food: state.food,
        position: { x: 0, y: 64, z: 0 }, threats: [] };
    }
    if (name === 'get_inventory') return { slots: [{ slot: 0, id: 'minecraft:cooked_beef', count: 4 }], mainHand: null };
    if (name === 'use_item') { state.food = 20; return { used: true, completed: true }; }
    return {};
  };
  const outcome = await survive.surviveTry(action, {}, survive.PRODUCTION_SURVIVE);
  assert.equal(outcome.survived, true);
  assert.equal(outcome.retreats, 0);
  assert.ok(calls.includes('set_reflexes'));
  assert.ok(outcome.score >= 60);
});

test('the spoken plan checks the current threat before choosing to eat', async () => {
  const calls = [];
  let time = 0;
  const action = async name => {
    calls.push(name);
    if (name === 'observe') {
      return { gameTime: ++time, inWorld: true, onGround: true, health: 14, food: 10,
        position: { x: 0, y: 64, z: 0 },
        threats: time === 1 ? [] : [{ type: 'minecraft:zombie', distance: 10 }] };
    }
    if (name === 'get_inventory') return { slots: [{ slot: 0, id: 'minecraft:cooked_beef', count: 4 }] };
    return {};
  };
  const result = await survive.surviveTry(action, { duration_ticks: 2 },
    { ...survive.PRODUCTION_SURVIVE, checkSpokenPlan: true }, { voicePlan: async line => {
      assert.match(line, /I want to eat/);
      calls.push('voice');
    } });
  assert.equal(result.planChecks, 1);
  assert.deepEqual(calls.slice(2, 5), ['observe', 'voice', 'observe']);
  assert.ok(!calls.includes('use_item'));
});

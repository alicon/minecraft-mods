const assert = require('node:assert/strict');
const { test } = require('node:test');

for (const clears of [false, true]) {
  test(`a reposition must clear the live trace before retrying an action: ${clears}`, async () => {
    const { retryTargetedAction } = await import('./expedition-target-reach.mjs');
    const blocked = { status: 'blocked', blockedAt: [2, 4, 5], reposition: [3, 4, 8] };
    const first = { status: 'blocked', blockedAt: [2, 4, 5] };
    const hits = [];
    const result = await retryTargetedAction(async (name, args) => {
      hits.push(name);
      if (name === 'observe') return { onGround: true, health: 20 };
      if (name === 'can_reach') {
        assert.equal(args.operation, 'melee');
        assert.equal(args.entityId, 100);
        return args.suggest ? blocked : clears ? { ok: true } : blocked;
      }
      if (name === 'go_to') {
        assert.deepEqual(args.pos, blocked.reposition);
        return { arrived: true };
      }
      if (name === 'attack_entity') return { targetHealth: 10 };
      assert.fail(name);
    }, 'attack_entity', { entityId: 100 }, first);
    assert.equal(hits.includes('attack_entity'), clears);
    assert.deepEqual(result, clears ? { targetHealth: 10 } : first);
  });
}

test('reachability is available to skills with the same entity and projectile arguments', async () => {
  const { expeditionSkills } = await import('./expedition-skills.mjs');
  const result = await expeditionSkills.can_reach(async (name, args) => {
    assert.equal(name, 'can_reach');
    assert.equal(args.entityId, 2);
    assert.equal(args.item, 'minecraft:bow');
    assert.equal(args.chargeTicks, 9);
    return { status: 'blocked', blockedAt: [0, 4, 4] };
  }, { entity_id: 2, item: 'minecraft:bow', charge_ticks: 9 });
  assert.deepEqual(result.blockedAt, [0, 4, 4]);
});

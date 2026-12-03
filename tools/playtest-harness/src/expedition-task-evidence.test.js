const assert = require('node:assert/strict');
const test = require('node:test');

const atCamp = {
  dimension: 'minecraft:overworld',
  position: { x: 7.5, y: 72, z: -9.5 },
  bed: { dimension: 'minecraft:overworld', position: [7, 72, -10], usable: true },
};

test('foraging requires increased food or acquired food witnessed on the same trip', async () => {
  const { verifyExpeditionTask } = await import('./expedition-task-evidence.mjs');
  const before = { dimension: atCamp.dimension, food: 4, foodUnits: 0 };
  assert.equal(verifyExpeditionTask('gather-food', before, { ...atCamp, food: 4 }).completed, false);
  assert.equal(verifyExpeditionTask('gather-food', before, { ...atCamp, food: 4, foodUnits: 1 }).completed, true);
  assert.equal(verifyExpeditionTask('gather-food', before, { ...atCamp, food: 6 }).completed, true);
  assert.equal(verifyExpeditionTask('gather-food', before, { dimension: 'minecraft:the_nether', food: 20 }).completed, false);
});

test('a fallback proves tools and food in an observed camp chest', async () => {
  const { verifyExpeditionTask } = await import('./expedition-task-evidence.mjs');
  const reserve = { containerType: 'chest', atCamp: true, spareTools: 1, foodUnits: 2 };
  assert.equal(verifyExpeditionTask('return-home', {}, atCamp).completed, true);
  assert.equal(verifyExpeditionTask('return-home', {}, { ...atCamp, bed: undefined }).completed, false);
  assert.equal(verifyExpeditionTask('prepare-fallback', {}, atCamp).completed, false);
  assert.equal(verifyExpeditionTask('prepare-fallback', {}, { ...atCamp, reserve }).completed, true);
  assert.equal(verifyExpeditionTask('prepare-fallback', {}, { ...atCamp, reserve: { ...reserve, foodUnits: 0 } }).completed, false);
});

test('a reunion proves the same living Mushroom came within reach', async () => {
  const { verifyExpeditionTask } = await import('./expedition-task-evidence.mjs');
  const before = { companionId: 'original' };
  const companion = { id: 'original', health: 8, dimension: atCamp.dimension, distance: 3 };
  assert.equal(verifyExpeditionTask('reunite-mushroom', before, { ...atCamp, companion }).completed, true);
  assert.equal(verifyExpeditionTask('reunite-mushroom', before, { ...atCamp, companion: { ...companion, id: 'replacement' } }).completed, false);
  assert.equal(verifyExpeditionTask('reunite-mushroom', before, { ...atCamp, companion: { ...companion, distance: 8 } }).completed, false);
  const alreadyTogether = { ...before, companion, dimension: atCamp.dimension };
  const nearby = { ...atCamp, companion };
  assert.equal(verifyExpeditionTask('reunite-mushroom', alreadyTogether, nearby).completed, false);
  const fed = verifyExpeditionTask('reunite-mushroom', alreadyTogether, { ...nearby, companionMealConfirmed: true });
  assert.equal(fed.completed, true);
  assert.equal(fed.evidence.reunited, false);
  assert.equal(fed.evidence.fed, true);
});

test('regrouping proves a usable camp and both original travelers arrived', async () => {
  const { verifyExpeditionTask } = await import('./expedition-task-evidence.mjs');
  const before = {
    dimension: atCamp.dimension, position: { x: 23, y: 72, z: -10 },
    campBed: atCamp.bed.position, companionId: 'original',
  };
  const camp = { usable: true, facility: 'workbench', position: [8, 72, -10] };
  const companion = { id: 'original', health: 8, distance: 2, dimension: atCamp.dimension };
  const arrived = { ...atCamp, camp, companion };
  assert.equal(verifyExpeditionTask('return-home', before, atCamp).completed, true);
  assert.equal(verifyExpeditionTask('regroup-camp', before, { ...atCamp, companion }).completed, false);
  assert.equal(verifyExpeditionTask('regroup-camp', before, arrived).completed, true);
  assert.equal(verifyExpeditionTask('regroup-camp', { ...before, position: atCamp.position }, arrived).completed, false);
  assert.equal(verifyExpeditionTask('regroup-camp', before, {
    ...arrived, companion: { ...companion, id: 'replacement' },
  }).completed, false);
});

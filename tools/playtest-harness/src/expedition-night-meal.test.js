const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// njvrwl: the original dog's meal search failed at night (timeOfDay >= 12000, 96 steps in 150 s, only villagers
// and hostile mobs in view) and ended the run. The search must shelter until daylight and hunt once more.
test('njvrwl: a failed night meal search waits for daylight and retries before giving up', () => {
  const source = readFileSync(join(__dirname, 'expedition-supplies.mjs'), 'utf8');
  const block = source.slice(source.indexOf("'Find a meal for the original Mushroom.'"),
    source.indexOf("'Could not earn a meal for the original dog'"));
  assert.match(block, /timeOfDay >= 12_000/);
  assert.match(block, /waitForDaylightRecovery/);
  assert.equal((block.match(/searchForMeal\(\)/g) ?? []).length, 2);
});

// mzkAT3: with 40 logs in a mangrove canopy but none reachable, the spare-table search threw and ended
// a run that already held the wooden pickaxe and sword.
test('a failed spare workbench timber search keeps the crafted tools instead of ending the run', () => {
  const source = readFileSync(join(__dirname, 'expedition-supplies.mjs'), 'utf8');
  const start = source.indexOf('async function packStarterTable');
  const body = source.slice(start, source.indexOf('async function gatherStarterTools'));
  assert.match(body, /catch \(error\)[\s\S]*Could not collect a reachable log[\s\S]*return;/);
});

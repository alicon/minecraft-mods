import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// njvrwl: the original dog's meal search failed at night (timeOfDay >= 12000, 96 steps in 150 s, only villagers
// and hostile mobs in view) and ended the run. The search must shelter until daylight and hunt once more.
test('njvrwl: a failed night meal search waits for daylight and retries before giving up', () => {
  const source = readFileSync(new URL('./expedition-supplies.mjs', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf("'Find a meal for the original Mushroom.'"),
    source.indexOf("'Could not earn a meal for the original dog'"));
  assert.match(block, /timeOfDay >= 12_000/);
  assert.match(block, /waitForDaylightRecovery/);
  assert.equal((block.match(/searchForMeal\(\)/g) ?? []).length, 2);
});

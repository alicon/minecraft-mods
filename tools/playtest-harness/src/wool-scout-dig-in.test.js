const test = require('node:test');
const assert = require('node:assert/strict');

// sFcLp3: dug in at tick 11,647 with 20/20 HP and lost the stage window to the dark.
test('a healthy wool scout keeps looking past 11,647 and digs in near dusk', async () => {
  const { WOOL_SCOUT_DIG_IN, EARLIEST_NATIVE_BEDTIME, FIELD_CAMP_WORK_END } = await import('./expedition-home.mjs');
  assert.ok(WOOL_SCOUT_DIG_IN > 11_647);
  assert.ok(WOOL_SCOUT_DIG_IN >= FIELD_CAMP_WORK_END);
  assert.ok(WOOL_SCOUT_DIG_IN < 13_000 - 150);
  assert.ok(WOOL_SCOUT_DIG_IN <= EARLIEST_NATIVE_BEDTIME + 200);
});

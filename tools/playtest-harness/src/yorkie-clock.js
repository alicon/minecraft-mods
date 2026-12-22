'use strict';

const assert = require('node:assert/strict');
// Native /time query gametime returns the long game clock modulo Integer.MAX_VALUE.
const GAME_TIME_MODULUS = 2147483647;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function elapsedWorldTicks(before, after) {
  for (const value of [before, after]) assert(Number.isInteger(value) && value >= 0 && value < GAME_TIME_MODULUS, 'Invalid native world clock');
  return (after - before + GAME_TIME_MODULUS) % GAME_TIME_MODULUS;
}

async function readWorldTime(command) {
  const reply = await command('time query gametime');
  assert(reply.success === true && reply.callbackSeen !== false, 'Native world-clock query failed');
  elapsedWorldTicks(reply.result, reply.result);
  return reply.result;
}

async function advanceWorldTicks(command, state, ticks, mode, { timeoutMs, pollIntervalMs = 25 } = {}) {
  assert(['step', 'sprint'].includes(mode), 'Invalid native tick mode');
  assert(Number.isInteger(ticks) && ticks > 0 && ticks < GAME_TIME_MODULUS, 'Invalid native tick count');
  const before = await readWorldTime(command);
  const requested = await command(`tick ${mode} ${ticks}t`);
  assert(requested.success === true, 'Native tick request failed');
  // An integrated client's sprint can run near 20 TPS. Budget for 15 TPS on long resets.
  const budget = mode === 'sprint' ? Math.max(20_000, Math.ceil(ticks * 1000 / 15)) : 20_000;
  const deadline = Date.now() + (timeoutMs ?? budget);
  do {
    const after = await readWorldTime(command);
    const elapsed = elapsedWorldTicks(before, after);
    if (elapsed >= ticks) {
      const snapshot = await state();
      snapshot.tickAudit = { clock: 'native-gametime', before, after, expectedTicks: ticks, elapsedTicks: elapsed, mode };
      return snapshot;
    }
    await delay(pollIntervalMs);
  } while (Date.now() < deadline);
  throw new Error(`World did not complete ${ticks} native ${mode} ticks`);
}

module.exports = { GAME_TIME_MODULUS, elapsedWorldTicks, readWorldTime, advanceWorldTicks };

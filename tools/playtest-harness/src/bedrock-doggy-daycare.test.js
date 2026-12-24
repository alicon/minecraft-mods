'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const LOGIC_URL = pathToFileURL(path.resolve(
  __dirname,
  '../../../mods/mushroom-the-yorkie/bedrock/behavior_pack/scripts/doggy-daycare-logic.js',
)).href;

let logicPromise;
const loadLogic = () => (logicPromise ??= import(LOGIC_URL));

test('Doggy Daycare ranks promote across Paw Star milestones up to CEO of Doggy Daycare', async () => {
  const { rankFor } = await loadLogic();
  assert.equal(rankFor(0).title, 'New Helper');
  assert.equal(rankFor(0).starsToNext, 3);
  assert.equal(rankFor(3).title, 'Junior Pup Sitter');
  assert.equal(rankFor(7).title, 'Bubble Bath Pro');
  assert.equal(rankFor(12).title, 'Lead Dog Walker');
  assert.equal(rankFor(20).title, 'Master Yorkie Trainer');
  assert.equal(rankFor(30).title, 'CEO of Doggy Daycare');
  assert.equal(rankFor(30).starsToNext, 0);
});

test('Doggy Daycare unlocks perks and tricks only through earned care shifts', async () => {
  const { applyCareTask, emptyStats, unlockedPerks, unlockedTricks } = await loadLogic();
  let stats = emptyStats();
  assert.equal(unlockedPerks(stats).length, 0);
  assert.deepEqual(unlockedTricks(stats).map(t => t.id), ['spin', 'hop']);

  for (let i = 0; i < 3; i++) {
    const out = applyCareTask(stats, 'bath');
    stats = out.stats;
    if (i === 2) {
      assert.equal(out.promotedTo, 'Junior Pup Sitter');
      assert.deepEqual(out.newPerks.map(p => p.id), ['bubble_aura']);
    }
  }
  assert.deepEqual(unlockedTricks(stats).map(t => t.id), ['spin', 'hop', 'zoomies']);

  for (let i = 0; i < 3; i++) stats = applyCareTask(stats, 'train').stats;
  assert.ok(unlockedPerks(stats).some(p => p.id === 'disco_dance'));
  assert.deepEqual(unlockedTricks(stats).map(t => t.id), ['spin', 'hop', 'zoomies', 'disco']);
});

test('Doggy Daycare awards 2x Team Shift bonus when a friend takes the next care turn', async () => {
  const { TEAM_SHIFT_WINDOW_TICKS, applyCareTask, applyPartnerTeamBonus, emptyStats, isTeamShift } = await loadLogic();
  const lastCare = { playerId: 'noelle', playerName: 'Noelle', tick: 1000 };
  assert.equal(isTeamShift(lastCare, 'noelle', 1200), false);
  assert.equal(isTeamShift(lastCare, 'friend', 1200), true);
  assert.equal(isTeamShift(lastCare, 'friend', 1000 + TEAM_SHIFT_WINDOW_TICKS + 1), false);

  const friendOut = applyCareTask(emptyStats(), 'walk', { teamShift: true });
  assert.equal(friendOut.earned, 2);
  assert.equal(friendOut.stats.teamShifts, 1);
  assert.deepEqual(friendOut.newPerks.map(p => p.id), ['bestie_hearts']);

  const partnerOut = applyPartnerTeamBonus(emptyStats());
  assert.equal(partnerOut.earned, 2);
  assert.equal(partnerOut.stats.teamShifts, 1);
  assert.deepEqual(partnerOut.newPerks.map(p => p.id), ['bestie_hearts']);
});

test('Doggy Daycare triggers Group Paw-ty every 10 shared Realm Paw Stars', async () => {
  const { PAWTY_STAR_STEP, shouldTriggerPawty } = await loadLogic();
  assert.equal(shouldTriggerPawty(8, 9), false);
  assert.equal(shouldTriggerPawty(9, PAWTY_STAR_STEP), true);
  assert.equal(shouldTriggerPawty(18, 22), true);
});

test('Doggy Daycare parses malformed stats safely and formats the Job Card with leaderboard', async () => {
  const { BATH_ITEMS, emptyStats, formatJobCard, parseStats } = await loadLogic();
  assert.deepEqual(parseStats('not-json'), emptyStats());
  assert.deepEqual(parseStats(JSON.stringify({ stars: 5, baths: 3, walks: -2 })), {
    stars: 5, baths: 3, walks: 0, trains: 0, teamShifts: 0, lastCareDay: -1,
  });
  assert.ok(BATH_ITEMS.has('minecraft:sponge'));
  assert.ok(BATH_ITEMS.has('minecraft:water_bucket'));

  const card = formatJobCard('Noelle', { stars: 7, baths: 3, walks: 2, trains: 1, teamShifts: 1 }, 14, [
    { name: 'Noelle', stars: 7 },
    { name: 'Bestie', stars: 5 },
  ]);
  assert.match(card, /Rank: Bubble Bath Pro/);
  assert.match(card, /Earned Perks \(unlocked by caring for Mushroom!\)/);
  assert.match(card, /\[UNLOCKED\] Bubble Aura/);
  assert.match(card, /\[UNLOCKED\] Bestie Heart Trail/);
  assert.match(card, /\[LOCKED\] Explorer Zoomies/);
  assert.match(card, /1\. Noelle — 7 Stars/);
  assert.match(card, /2\. Bestie — 5 Stars/);
});

test('Doggy Daycare caps baths at 1/day and walks & trainings at 3/day per pup, resetting next Minecraft day', async () => {
  const { consumeDailyCare } = await loadLogic();
  let raw = '';
  const firstBath = consumeDailyCare(raw, 'bath', 5);
  assert.equal(firstBath.allowed, true);
  assert.equal(firstBath.remaining, 0);
  raw = JSON.stringify(firstBath.log);

  // Second bath on day 5 is blocked so players cannot spam baths to CEO.
  const secondBath = consumeDailyCare(raw, 'bath', 5);
  assert.equal(secondBath.allowed, false);

  // Walks allow 3 per day, 4th blocked.
  for (let i = 0; i < 3; i++) {
    const walk = consumeDailyCare(raw, 'walk', 5);
    assert.equal(walk.allowed, true);
    raw = JSON.stringify(walk.log);
  }
  assert.equal(consumeDailyCare(raw, 'walk', 5).allowed, false);

  // Trainings allow 3 per day, 4th blocked.
  for (let i = 0; i < 3; i++) {
    const train = consumeDailyCare(raw, 'train', 5);
    assert.equal(train.allowed, true);
    raw = JSON.stringify(train.log);
  }
  assert.equal(consumeDailyCare(raw, 'train', 5).allowed, false);

  // Next Minecraft day resets all daily counters cleanly.
  const nextDayBath = consumeDailyCare(raw, 'bath', 6);
  assert.equal(nextDayBath.allowed, true);
  assert.equal(nextDayBath.log.day, 6);
  assert.equal(nextDayBath.log.walk, 0);
});

test('Doggy Daycare gently decays Paw Stars after 2 inactive Minecraft days', async () => {
  const { applyRankDecay } = await loadLogic();
  const ceo = { stars: 30, baths: 10, walks: 10, trains: 10, teamShifts: 2, lastCareDay: 10 };

  // Days 11 and 12 are within the 2-day grace window.
  assert.equal(applyRankDecay(ceo, 12).lostStars, 0);

  // Day 14 = 4 days inactive -> loses 2 stars (30 -> 28), demotes from CEO to Master Yorkie Trainer.
  const slipped = applyRankDecay(ceo, 14);
  assert.equal(slipped.lostStars, 2);
  assert.equal(slipped.stats.stars, 28);
  assert.equal(slipped.demotedTo, 'Master Yorkie Trainer');

  // Never decays below zero.
  const floor = applyRankDecay({ ...ceo, stars: 2, lastCareDay: 1 }, 20);
  assert.equal(floor.stats.stars, 0);
  assert.equal(floor.lostStars, 2);
});

test('Doggy Daycare certifies player-built structures and levels 1 to 5 Stars with VIP clients', async () => {
  const { daycareRatingFor, evaluateDaycareStructure, isInsideDaycare, nextVipClient } = await loadLogic();

  const incomplete = evaluateDaycareStructure({ bedsAndHouses: 1, bowls: 1, pups: 0 });
  assert.equal(incomplete.qualified, false);
  assert.equal(incomplete.missing.length, 3);

  const ready = evaluateDaycareStructure({ bedsAndHouses: 2, bowls: 2, pups: 1 });
  assert.equal(ready.qualified, true);
  assert.equal(ready.missing.length, 0);

  assert.equal(daycareRatingFor(0).stars, 1);
  assert.equal(daycareRatingFor(5).stars, 2);
  assert.equal(daycareRatingFor(12).stars, 3);
  assert.match(daycareRatingFor(12).perk, /VIP Client/);
  assert.equal(daycareRatingFor(20).stars, 4);
  assert.equal(daycareRatingFor(30).stars, 5);
  assert.match(daycareRatingFor(30).perk, /Grand Paw-ty/);

  const site = { x: 100, y: 64, z: -50, dimension: 'minecraft:overworld', shifts: 12, vipCount: 0 };
  assert.equal(isInsideDaycare(site, 'minecraft:overworld', { x: 105, y: 64, z: -45 }), true);
  assert.equal(isInsideDaycare(site, 'minecraft:overworld', { x: 140, y: 64, z: -50 }), false);
  assert.equal(nextVipClient(0).name, 'Mochi');
  assert.equal(nextVipClient(1).name, 'Waffles');
});

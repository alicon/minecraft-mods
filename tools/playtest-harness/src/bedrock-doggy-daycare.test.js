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

test('Doggy Daycare has a 15-rank DTI-style ladder scaling up to 500 Paw Stars', async () => {
  const { RANKS, rankFor } = await loadLogic();
  assert.equal(RANKS.length, 15);
  assert.equal(rankFor(0).title, 'New Helper');
  assert.equal(rankFor(0).level, 1);
  assert.equal(rankFor(0).starsToNext, 5);
  assert.equal(rankFor(5).title, 'Pup Greeter');
  assert.equal(rankFor(12).title, 'Junior Pup Sitter');
  assert.equal(rankFor(35).title, 'Bubble Bath Pro');
  assert.equal(rankFor(75).title, 'Lead Dog Walker');
  assert.equal(rankFor(140).title, 'Master Yorkie Trainer');
  assert.equal(rankFor(440).title, 'Daycare Icon');
  assert.equal(rankFor(500).title, 'CEO of Doggy Daycare');
  assert.equal(rankFor(500).level, 15);
  assert.equal(rankFor(500).starsToNext, 0);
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
      assert.deepEqual(out.newPerks.map(p => p.id), ['bubble_aura']);
    }
  }
  for (let i = 0; i < 3; i++) stats = applyCareTask(stats, 'train').stats;
  assert.equal(stats.stars, 6);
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

  const card = formatJobCard('Noelle', { stars: 35, baths: 3, walks: 2, trains: 1, teamShifts: 1 }, 14, [
    { name: 'Noelle', stars: 35 },
    { name: 'Bestie', stars: 12 },
  ]);
  assert.match(card, /Rank \(5\/15\): Bubble Bath Pro/);
  assert.match(card, /Earned Perks \(unlocked by caring for Mushroom!\)/);
  assert.match(card, /\[UNLOCKED\] Bubble Aura/);
  assert.match(card, /\[UNLOCKED\] Bestie Heart Trail/);
  assert.match(card, /\[LOCKED\] Explorer Zoomies/);
  assert.match(card, /1\. Noelle — 35 Stars/);
  assert.match(card, /2\. Bestie — 12 Stars/);
});

test('Doggy Daycare caps baths at 1/day and walks & trainings at 3/day per pup, resetting next Minecraft day', async () => {
  const { consumeDailyCare } = await loadLogic();
  let raw = '';
  const firstBath = consumeDailyCare(raw, 'bath', 5);
  assert.equal(firstBath.allowed, true);
  assert.equal(firstBath.remaining, 0);
  raw = JSON.stringify(firstBath.log);

  assert.equal(consumeDailyCare(raw, 'bath', 5).allowed, false);

  for (let i = 0; i < 3; i++) {
    const walk = consumeDailyCare(raw, 'walk', 5);
    assert.equal(walk.allowed, true);
    raw = JSON.stringify(walk.log);
  }
  assert.equal(consumeDailyCare(raw, 'walk', 5).allowed, false);

  for (let i = 0; i < 3; i++) {
    const train = consumeDailyCare(raw, 'train', 5);
    assert.equal(train.allowed, true);
    raw = JSON.stringify(train.log);
  }
  assert.equal(consumeDailyCare(raw, 'train', 5).allowed, false);

  const nextDayBath = consumeDailyCare(raw, 'bath', 6);
  assert.equal(nextDayBath.allowed, true);
  assert.equal(nextDayBath.log.day, 6);
  assert.equal(nextDayBath.log.walk, 0);
});

test('Doggy Daycare gently decays Paw Stars after 2 inactive Minecraft days', async () => {
  const { applyRankDecay } = await loadLogic();
  const ceo = { stars: 500, baths: 100, walks: 100, trains: 100, teamShifts: 20, lastCareDay: 10 };

  assert.equal(applyRankDecay(ceo, 12).lostStars, 0);

  const slipped = applyRankDecay(ceo, 14);
  assert.equal(slipped.lostStars, 2);
  assert.equal(slipped.stats.stars, 498);
  assert.equal(slipped.demotedTo, 'Daycare Icon');

  const floor = applyRankDecay({ ...ceo, stars: 2, lastCareDay: 1 }, 20);
  assert.equal(floor.stats.stars, 0);
  assert.equal(floor.lostStars, 2);
});

test('Doggy Daycare enforces owner-only 1-day caretaker handoff and expiry', async () => {
  const { assignCaretaker, parseCaretaker, revokeCaretaker } = await loadLogic();

  // Non-owner cannot assign or revoke
  assert.equal(assignCaretaker({
    actorId: 'friend', ownerId: 'noelle', ownerName: 'Noelle', caretakerId: 'other', caretakerName: 'Other', currentDay: 5,
  }).ok, false);
  assert.equal(revokeCaretaker({ actorId: 'friend', ownerId: 'noelle' }).ok, false);

  // Owner assigns friend for 1 day (expires after day 6)
  const res = assignCaretaker({
    actorId: 'noelle', ownerId: 'noelle', ownerName: 'Noelle', caretakerId: 'friend', caretakerName: 'Friend', currentDay: 5,
  });
  assert.equal(res.ok, true);
  assert.equal(res.record.expiresDay, 6);

  const raw = JSON.stringify(res.record);
  assert.equal(parseCaretaker(raw, 5).caretakerId, 'friend');
  assert.equal(parseCaretaker(raw, 6).caretakerId, 'friend');
  assert.equal(parseCaretaker(raw, 7), undefined); // Expired after 1 day!
  assert.equal(revokeCaretaker({ actorId: 'noelle', ownerId: 'noelle' }).ok, true);
});

test('Doggy Daycare certifies player-built structures and picks NPC drop-off caretakers inside', async () => {
  const { daycareRatingFor, evaluateDaycareStructure, isInsideDaycare, nextVipClient, pickDropOffCaretaker } = await loadLogic();

  const incomplete = evaluateDaycareStructure({ bedsAndHouses: 1, bowls: 1, pups: 0 });
  assert.equal(incomplete.qualified, false);
  assert.equal(incomplete.missing.length, 3);

  const ready = evaluateDaycareStructure({ bedsAndHouses: 2, bowls: 2, pups: 1 });
  assert.equal(ready.qualified, true);

  assert.equal(daycareRatingFor(0).stars, 1);
  assert.equal(daycareRatingFor(8).stars, 2);
  assert.equal(daycareRatingFor(20).stars, 3);
  assert.equal(daycareRatingFor(40).stars, 4);
  assert.equal(daycareRatingFor(75).stars, 5);

  const site = { x: 100, y: 64, z: -50, dimension: 'minecraft:overworld', shifts: 12, vipCount: 0 };
  assert.equal(isInsideDaycare(site, 'minecraft:overworld', { x: 105, y: 64, z: -45 }), true);
  assert.equal(isInsideDaycare(site, 'minecraft:overworld', { x: 140, y: 64, z: -50 }), false);

  assert.equal(pickDropOffCaretaker([], 0.5), undefined);
  assert.equal(pickDropOffCaretaker(['Noelle', 'Bestie'], 0.1), 'Noelle');
  assert.equal(pickDropOffCaretaker(['Noelle', 'Bestie'], 0.9), 'Bestie');
  assert.equal(nextVipClient(0).name, 'Mochi');
  assert.equal(nextVipClient(0).npcName, 'Clara');
});

test('Doggy Daycare enforces daytime hours, 2-client capacity cap, and same-day sunset pickup', async () => {
  const {
    canAcceptDropOff, isDaycareClosedForNight, isDaycareOpenForDropOff, shouldPickupClientPup,
  } = await loadLogic();

  // Morning & midday open; late afternoon cutoff & night closed
  assert.equal(isDaycareOpenForDropOff(500), true);
  assert.equal(isDaycareOpenForDropOff(10499), true);
  assert.equal(isDaycareOpenForDropOff(10500), false);
  assert.equal(isDaycareOpenForDropOff(15000), false);
  assert.equal(isDaycareClosedForNight(6000), false);
  assert.equal(isDaycareClosedForNight(12000), true);
  assert.equal(isDaycareClosedForNight(20000), true);
  assert.equal(isDaycareClosedForNight(23600), false);

  // Capacity cap: allow up to 2 client pups during daytime, turn away at 2+
  assert.deepEqual(canAcceptDropOff({ activeClientCount: 0, maxClients: 2, timeOfDay: 2000 }), { allowed: true });
  assert.deepEqual(canAcceptDropOff({ activeClientCount: 1, maxClients: 2, timeOfDay: 2000 }), { allowed: true });
  assert.deepEqual(canAcceptDropOff({ activeClientCount: 2, maxClients: 2, timeOfDay: 2000 }), { allowed: false, reason: 'full' });
  assert.deepEqual(canAcceptDropOff({ activeClientCount: 0, maxClients: 2, timeOfDay: 14000 }), { allowed: false, reason: 'closed' });

  // Same-day sunset pickup & next-day leftover cleanup
  assert.equal(shouldPickupClientPup({ timeOfDay: 5000, assignedDay: 3, currentDay: 3, nowTick: 100, expiresAt: 500 }).pickup, false);
  assert.deepEqual(shouldPickupClientPup({ timeOfDay: 12000, assignedDay: 3, currentDay: 3, nowTick: 100, expiresAt: 500 }), { pickup: true, reason: 'sunset' });
  assert.deepEqual(shouldPickupClientPup({ timeOfDay: 1000, assignedDay: 3, currentDay: 4, nowTick: 100, expiresAt: 500 }), { pickup: true, reason: 'next_day' });
  assert.deepEqual(shouldPickupClientPup({ timeOfDay: 4000, assignedDay: 3, currentDay: 3, nowTick: 500, expiresAt: 500 }), { pickup: true, reason: 'visit_done' });
});

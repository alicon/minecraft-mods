import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { askExpeditionMailbox } from './expedition-adviser-mailbox.mjs';
import { assistedAction } from './expedition-assisted-controller.mjs';
import { avatarDialogue } from './expedition-avatar.mjs';
import { askCampaignAdviser } from './expedition-coach.mjs';
import { replayPilotHomes } from './expedition-pilot-homes.mjs';
import { createFleetCampaign } from './expedition-fleet-campaign.mjs';
import { quarryLandingIsClear } from './expedition-navigation.mjs';
import { canRecoverDaylightFood, expeditionPlayerFoodCount, hunt, openNearbyExpeditionTable, retreatFromNearbyMob } from './expedition-home.mjs';

import { createSurvivalSupervisor, executeSurvivalEgress } from './expedition-supervisor-handoff.mjs';

const report = process.env.MUSHROOM_ASSISTED_REPORT;
const narrate = (kind, message) => appendFile(join(report, 'playtest.log'),
  `[${new Date().toISOString()}] ${kind} | ${message}\n`);
const input = async (name, args) => {
  for (let retry = 0; ; retry++) {
    try {
      return await assistedAction(name, args);
    } catch (error) {
      if (retry >= 3 || !error.message.includes('rate limit')) throw error;
      await setTimeout(250 * (retry + 1));
    }
  }
};

if (process.env.MUSHROOM_PILOT_CASE === 'avatar') {
  const restored = JSON.parse(await readFile(join(report, 'restored-checkpoint.json'), 'utf8'));
  const statePath = join(report, 'avatar-personality.json');
  const prior = await readFile(statePath, 'utf8').then(JSON.parse).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const avatar = await createExpeditionAvatar(report, narrate, { voice: process.env.MUSHROOM_PILOT_AVATAR_VOICE });
  if (!avatar) {
    await writeFile(join(report, 'avatar-native-probe.json'), JSON.stringify({ enabled: false }) + '\n');
    await setTimeout(10_000);
    process.exit(0);
  }
  const player = await input('observe');
  const dialogue = await avatar(input, player, { phase: 'stone', dog: restored.dog },
    prior ? 'Reopened the saved world and found my repaired path still intact.' : 'Back in familiar terrain and ready to explore.');
  await dialogue.settled;
  const current = JSON.parse(await readFile(statePath, 'utf8'));
  assert.ok(current.lastLine && current.lastLine !== prior?.lastLine, 'The adviser must generate fresh dialogue');
  if (prior) assert.equal(current.voice, prior.voice, 'Resuming this save must keep its voice');
  await writeFile(join(report, 'avatar-native-probe.json'), JSON.stringify({ prior, current }) + '\n');
  await setTimeout(15_000);
  process.exit(0);
}

assert.equal(process.env.MUSHROOM_EXPEDITION_SURVIVAL_PILOT, '1', 'Use the disposable pilot fixture');

if (process.env.MUSHROOM_PILOT_CASE === 'combat-aim') {
  await input('stop');
  await input('set_reflexes', { autoEat: false });
  const arena = await stage('aim-sheep');
  const probe = await input('look', { yaw: 160, pitch: 15 });
  assert.ok(probe?.turnSamples?.length > 1, 'The native bridge must record every sampled turn');
  const start = await input('observe');
  const { entities } = await input('get_entities', { type: 'minecraft:sheep', radius: 6 });
  assert.equal(entities.length, 1, 'The matched arena must contain one sheep');
  const [sheep] = entities;
  const looks = [];
  const sheepPositions = [sheep.pos];
  let attacks = 0;
  const track = async (name, args) => {
    const result = await input(name, args);
    if (name === 'look' && args?.entityId === sheep.id && result?.turnSamples) looks.push(result.turnSamples);
    if (name === 'get_entities' && args?.type === sheep.type) {
      const visible = result?.entities?.find(entity => entity.id === sheep.id);
      if (visible) sheepPositions.push(visible.pos);
    }
    if (name === 'attack_entity' && args?.entityId === sheep.id) attacks++;
    return result;
  };
  const matches = item => /^(?:minecraft:[a-z_]+_wool|minecraft:mutton)$/.test(item ?? '');
  const huntCompleted = await hunt(track, sheep, matches, async () => true);
  const finish = await input('observe');
  const items = (await input('get_inventory')).slots.filter(item => matches(item.id));
  await writeFile(join(report, 'combat-aim-native.json'), JSON.stringify({
    turn_easing: process.env.MUSHROOM_EXPEDITION_TURN_EASING === '1',
    arena, referenceTurn: probe.turnSamples, sheepPositions, targetTurns: looks, attacks,
    huntCompleted, items, startTick: start.gameTime, finishTick: finish.gameTime,
  }) + '\n');
  assert.ok(huntCompleted && attacks && looks.length, 'The native controller must complete the sheep hunt');
  process.exit(0);
}

if (process.env.MUSHROOM_PILOT_CASE === 'house') {
  const restored = JSON.parse(await readFile(join(report, 'restored-checkpoint.json'), 'utf8'));
  const avatar = await createExpeditionAvatar(report, narrate, { voice: process.env.MUSHROOM_PILOT_AVATAR_VOICE });
  const dialogue = await avatar?.(input, await input('observe'), { phase: 'camp', dog: restored.dog },
    'Preparing to finish two unfinished homes from nearby materials.');
  await dialogue?.settled;
  await replayPilotHomes(input, report, stage, narrate);
  await setTimeout(8_000);
  process.exit(0);
}
await input('set_reflexes', { autoEat: false });
const start = await input('observe');
assert.ok(start.inWorld && start.onGround && start.dimension === 'minecraft:overworld');
assert.equal(start.health, 11);
assert.equal(start.food, 15);
assert.equal(expeditionPlayerFoodCount(await input('get_inventory')), 0);
await stage('food');

const checkMailbox = process.env.MUSHROOM_PILOT_CASE === 'windows-food';
const fleet = await createFleetCampaign(report, narrate, {
  avatarChat: false,
  ask: checkMailbox ? askExpeditionMailbox : async (_report, _id, _observation, offered) => {
    assert.ok(Object.hasOwn(offered, 'gather-food'), 'The wounded daylight player must be offered food recovery');
    return { goal: 'gather-food', reason: 'Pick up the nearby meal before resuming field work.', provider: 'pilot-fixture' };
  },
});
const restored = JSON.parse(await readFile(join(report, 'restored-checkpoint.json'), 'utf8'));
const checkpoint = { phase: 'stone', dog: restored.dog };
let attempted;
for (let check = 0; check < (checkMailbox ? 180 : 6) && !attempted; check++) {
  attempted = await fleet.reviewAtBoundary(input, await input('observe'), checkpoint);
  if (!attempted) await setTimeout(300);
}
const after = await input('observe');
const carried = expeditionPlayerFoodCount(await input('get_inventory'));
assert.ok(attempted && after.food > start.food && carried === 0, 'Native food recovery must pick up and eat the meal');
await writeFile(join(report, 'daylight-food-native.json'), JSON.stringify({
  before: { health: start.health, food: start.food, position: start.position },
  after: { health: after.health, food: after.food, position: after.position },
}) + '\n');
await narrate('Result', `Picked up and ate a meal in daylight. Food increased from ${start.food} to ${after.food}.`);
if (checkMailbox) {
  await setTimeout(12_000);
  process.exit(0);
}

const avatar = await createExpeditionAvatar(report, narrate, { voice: process.env.MUSHROOM_PILOT_AVATAR_VOICE });
const dialogue = await avatar?.(input, after, checkpoint, 'Found a meal and caught my breath after getting stuck.');
await stage('threat');
const threatened = await input('observe');
const skeleton = threatened.threats?.find(entity => entity.type === 'minecraft:skeleton' && entity.distance <= 8);
assert.ok(skeleton && !canRecoverDaylightFood(threatened), 'A genuine nearby threat must close the food recovery gate');
assert.ok(await retreatFromNearbyMob(input, threatened, [], new Set()), 'Rules must retain its native retreat under threat');
const retreated = await input('observe');
const separation = retreated.threats?.find(entity => entity.id === skeleton.id)?.distance ?? 16;
assert.ok(separation > skeleton.distance, 'The retreat must gain separation from the observed skeleton');
await writeFile(join(report, 'daylight-threat-native.json'), JSON.stringify({
  threat: skeleton, before: threatened.position, after: retreated.position, separation,
}) + '\n');

const receiptDirectory = join(report, 'survival-takeovers');
let cancelHandoff = false;
const ownerPath = join(report, 'controller-owner');
const owner = await readFile(ownerPath, 'utf8');
const supervisor = createSurvivalSupervisor(report, async () => await readFile(ownerPath, 'utf8') === owner, {
  recover: async (act, plan) => {
    if (cancelHandoff) {
      const names = await readdir(receiptDirectory);
      for (const name of names.filter(entry => entry.endsWith('.json'))) {
        const receipt = JSON.parse(await readFile(join(receiptDirectory, name), 'utf8'));
        if (receipt.reason === 'interrupt drill' && receipt.events.at(-1).event === 'attempted') {
          await writeFile(join(receiptDirectory, receipt.id + '.cancel'), '');
        }
      }
    }
    return executeSurvivalEgress(act, plan);
  },
});

async function stage(name) {
  const path = join(report, 'pilot-fixture-stage');
  await writeFile(path + '.pending', name);
  await rename(path + '.pending', path);
  for (let tries = 0; tries < 40; tries++) {
    const ready = await readFile(join(report, 'pilot-fixture-ready'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    const [stageName, ...coords] = ready.split(' ');
    if (stageName === name) {
      await setTimeout(450);
      return coords.map(Number);
    }
    await setTimeout(250);
  }
  assert.fail('Native fixture did not reach ' + name);
}

async function repeatBlockedWalk(origin, evidence) {
  const goal = [origin[0], origin[1], origin[2] + 2];
  let resume;
  for (let tries = 0; tries < 2; tries++) {
    if (evidence.camp) {
      const survey = await input('get_blocks', { center: evidence.camp.door, size: [5, 5, 5], format: 'json' });
      assert.equal(quarryLandingIsClear(survey.cells, evidence.camp.door), false, 'Rules must identify unsafe footing');
    } else {
      const walk = await input('go_to', { pos: goal, stopDistance: 0.3, maxTicks: 30 });
      assert.equal(walk?.arrived, false, 'Rules must encounter the staged blockage');
    }
    const stalled = await input('observe');
    await narrate('Rules', 'Local path stalled at the ' + evidence.reason + '.');
    resume = await supervisor(input, stalled, evidence);
  }
  return resume;
}

const hut = await stage('hut');
const camp = { door: [hut[0], hut[1], hut[2] + 1], entrance: [hut[0], hut[1], hut[2] + 2] };
cancelHandoff = true;
assert.equal(await repeatBlockedWalk(hut, { objective: 'leave home', reason: 'interrupt drill', camp }), undefined);
assert.ok(await input('look', { yaw: 0 }), 'Rules can send native input after cancellation');
cancelHandoff = false;
assert.ok(await repeatBlockedWalk(hut, { objective: 'leave home', reason: 'missing door footing', camp }),
  'The supervised hut repair must verify passage in both directions');

const excavation = await stage('blocked-exit');
assert.ok(await repeatBlockedWalk(excavation, { objective: 'reach the workbench', reason: 'blocked exit' }),
  'The supervised excavation must verify safe footing outside the cut');
assert.ok(await openNearbyExpeditionTable(input), 'Rules must reach the workbench after handback');
const crafted = await input('craft', { item: 'minecraft:wooden_pickaxe', count: 1 });
assert.ok(crafted?.success, 'Rules must craft a new pickaxe after handback');
await input('stop', { closeScreen: true });
const finish = await input('observe');
await writeFile(join(report, 'survival-takeover-native.json'), JSON.stringify({
  hut, excavation, crafted, position: finish.position, tick: finish.gameTime,
}) + '\n');
await narrate('Result', 'Rules crafted a replacement pickaxe after the supervisor handed back control.');
await dialogue?.settled;
await setTimeout(8_000);
process.exit(0);

/** Exercise the managed avatar character without dispatching a gameplay objective in a disposable replay. */
async function createExpeditionAvatar(report, narrate, { voice } = {}) {
  const avatar = await avatarDialogue(report, narrate, undefined, voice);
  if (!avatar) return;
  return async function comment(action, player, checkpoint, moment) {
    const view = await action('get_entities', { type: 'mushroom_yorkie:mushroom_yorkie', radius: 8 });
    const originalMushroom = view?.entities?.find(dog =>
      dog.uuid === checkpoint.dog && dog.health > 0 && dog.distance <= 6)?.uuid;
    const context = avatar.context(player.gameTime, originalMushroom);
    if (!context.avatarVoice) return;
    const settled = askCampaignAdviser(report, randomUUID().slice(0, 8), {
      ...context, dimension: player.dimension, health: player.health, food: player.food, phase: checkpoint.phase, moment,
    }, { continue: 'Give a short avatar line for the managed debug replay. The current Survival job continues.' },
    { captureView: false }).then(reply => avatar.speak(player.gameTime, reply.say,
      { originalMushroom, provider: reply.provider }));
    return { settled };
  };
}

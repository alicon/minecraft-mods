// Native acceptance for #889, expedition-survival.d07bRq. Run with a trial report directory.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSurvey } from './expedition-survey-trace.mjs';

const step = [-1589, 78, 266];
const seed = '2503847965108370924';
const originalDog = '370c743d-bd57-472c-aa91-d1b5668d18bb';
const dogType = 'mushroom_yorkie:mushroom_yorkie';
const zombieType = 'minecraft:zombie';
const wideSample = row => row.action === 'get_entities' && row.args?.radius === 24 && row.args.max === 128;
const gap = (a, b) => Math.hypot(...a.map((coordinate, axis) => coordinate - b[axis]));
const pursuers = (row, dog, witnessed) => row.observation.entities.filter(entity => entity.type === zombieType
  && entity.health > 0 && gap(entity.pos, dog.pos) <= 6 && gap(entity.pos, step) <= 4
  && (witnessed ? entity.uuid === witnessed.pursuer
    : dog.pos[1] - entity.pos[1] >= 1 && dog.pos[1] - entity.pos[1] <= 3));

function validHillsidePursuit(pursuit, dogUuid) {
  const rise = pursuit?.dogY - pursuit?.pursuerY;
  return pursuit?.dog === dogUuid && pursuit.targetingDog === true && Number.isInteger(pursuit.tick)
    && Number.isFinite(pursuit.distance) && pursuit.distance >= 0 && pursuit.distance <= 6
    && Number.isFinite(pursuit.dogY) && Number.isFinite(pursuit.pursuerY) && rise >= 1 && rise <= 3;
}

export function hillsideRescueVerdict({ actions, dogUuid, bites, deaths, surveyedStep, finished, pursuit }) {
  let tick;
  const rows = actions.map(row => {
    if (row.action === 'observe') tick = row.observation?.gameTime;
    return { ...row, tick };
  });
  const liveDog = row => row.observation?.entities?.find(entity =>
    entity.uuid === dogUuid && entity.type === dogType && entity.health > 0);
  const validWitness = validHillsidePursuit(pursuit, dogUuid);
  const recentPursuit = tick => validWitness && pursuit.tick <= tick && tick - pursuit.tick <= 40 ? pursuit : undefined;
  const triggerIndex = rows.findIndex(row => {
    if (!wideSample(row) || !Number.isInteger(row.tick)) return false;
    const dog = liveDog(row);
    if (!dog || gap(dog.pos, step) > 5) return false;
    // A witnessed pursuer can climb above its starting height before the first controller sample.
    const witnessed = recentPursuit(row.tick);
    const [zombie, other] = pursuers(row, dog, witnessed);
    if (!zombie || other) return false;
    // The archive has bites. The staged client can also witness a targeted uphill advance before the first bite.
    return Boolean(witnessed) || bites.some(bite => bite.tick <= row.tick && row.tick - bite.tick <= 12
      && Math.floor(dog.pos[1]) >= bite.pos[1] && gap(bite.pos, step) <= 4);
  });
  if (triggerIndex < 0) return { verdict: 'inconclusive', reason: 'uphill pursuit not observed' };
  if (!surveyedStep) return { verdict: 'inconclusive', reason: 'dirt step not surveyed' };

  const trigger = rows[triggerIndex];
  const dog = liveDog(trigger);
  const [zombie] = pursuers(trigger, dog, recentPursuit(trigger.tick));
  const after = rows.slice(triggerIndex + 1);
  const emergency = after.findIndex(row => row.action === 'companion_emergency' && row.dog === dogUuid);
  // The action wrapper writes the emergency marker after the defense call returns.
  const interruptIndex = emergency < 0 ? -1 : after.slice(0, emergency).findLastIndex(row => row.action === 'stop' && row.ok);
  const interrupt = after[interruptIndex];
  const nextBite = bites.find(bite => bite.tick > trigger.tick);
  const attackIndex = interrupt ? after.findIndex(row => row.action === 'attack_entity' && row.ok
    && row.args.entityId === zombie.id && row.tick >= interrupt.tick) : -1;
  const sighted = row => row.observation?.entities?.find(entity => entity.uuid === zombie.uuid);
  const beforeAttack = attackIndex < 0 ? [] : [trigger, ...after.slice(0, attackIndex)];
  const lastSight = beforeAttack.findLast(sighted);
  const owner = beforeAttack.findLast(row => row.action === 'observe')?.observation.position;
  const aboveStep = owner && owner.y >= step[1] + 1 && gap([owner.x, owner.y, owner.z], step) <= 5;
  const interception = !aboveStep ? null : after.slice(attackIndex + 1).find(row =>
    sighted(row)?.health < sighted(lastSight).health);
  const death = deaths.find(event => event.dog_uuid === dogUuid);
  const finalSample = after.findLast(wideSample);
  const originalDogAlive = Boolean(finished && finalSample && liveDog(finalSample) && !death);
  const evidence = {
    step, triggerTick: trigger.tick, dog: dogUuid, dogHealth: dog.health, pursuer: zombie.uuid,
    firstInterruptTick: interrupt?.tick ?? null, interceptionTick: interception?.tick ?? null,
    originalDogAlive, deathTick: death?.tick ?? null,
  };
  const deadline = Math.min(trigger.tick + 12, nextBite?.tick ?? Infinity); // d07bRq lost the next 2.1 HP at tick 877.
  const continuedTravel = after.slice(0, interruptIndex).some(row => row.action === 'go_to' && row.args?.pos);
  if (!interrupt || interrupt.tick >= deadline || continuedTravel) {
    return { verdict: 'fail', reason: 'late travel interrupt', ...evidence };
  }
  if (!originalDogAlive) return { verdict: 'fail', reason: 'original dog did not arrive alive', ...evidence };
  if (!interception) return { verdict: 'fail', reason: 'pursuer interception unverified', ...evidence };
  return { verdict: 'pass', ...evidence };
}

async function reviewReport(report) {
  const read = name => readFile(join(report, name), 'utf8');
  const jsonLines = value => value.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const missing = fallback => error => {
    if (error.code !== 'ENOENT') throw error;
    return fallback;
  };
  const [actions, restore, game, deaths, pursuit] = await Promise.all([
    read('actions.jsonl').then(jsonLines),
    read('restored-checkpoint.json').then(JSON.parse),
    read('game.log'),
    read('mushroom-deaths.jsonl').then(jsonLines).catch(missing([])),
    read('hillside-pursuit.json').then(JSON.parse).catch(missing(undefined)),
  ]);
  if (restore.benchmark_start !== 'locate-stronghold' || restore.campaign?.dog !== originalDog
      || !game.includes(`Expedition Survival ready: seed=${seed} world=`)) {
    return { verdict: 'inconclusive', reason: 'wrong stage, seed, or restore' };
  }
  const dogUuid = restore.campaign.dog;
  const bites = [...game.matchAll(/Expedition companion hurt: dog=([a-f0-9-]+) source=mob .*? dimension=minecraft:overworld pos=BlockPos\{x=(-?\d+), y=(-?\d+), z=(-?\d+)\} attacker=minecraft:zombie tick=(\d+)/g)]
    .filter(match => match[1] === dogUuid)
    .map(match => ({ tick: Number(match[5]), pos: match.slice(2, 5).map(Number) }));
  let surveyedStep = validHillsidePursuit(pursuit, dogUuid) && pursuit.block === 'minecraft:dirt'
    && String(pursuit.step) === String(step);
  if (bites.length && !surveyedStep) {
    for (const row of actions.filter(({ action }) => action === 'get_blocks')) {
      const { origin, size } = row.observation ?? {};
      if (!origin || !size || !step.every((value, axis) => value >= origin[axis] && value < origin[axis] + size[axis])) continue;
      if (row.observation.stats?.unloadedChunks !== 0) continue;
      const survey = await readSurvey(report, row.observation);
      if (survey.cells?.some(cell => cell.x === step[0] && cell.y === step[1] && cell.z === step[2] && cell.b === 'minecraft:dirt')) {
        surveyedStep = true;
        break;
      }
    }
  }
  return hillsideRescueVerdict({
    actions, dogUuid, bites, deaths, surveyedStep, pursuit,
    finished: game.includes('Expedition native prepared stronghold passed: locate-stronghold'),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('Usage: node expedition-hillside-rescue.mjs <trial-report>');
  const result = await reviewReport(process.argv[2]);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = { pass: 0, fail: 1, inconclusive: 2 }[result.verdict];
}

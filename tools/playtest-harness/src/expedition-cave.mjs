import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { askCompanionToStay, safeInteractionFooting } from './expedition-gear.mjs';
import {
  breakVisible, climbQuarry, eatExpeditionMeal, hold, lightPassage, mineVisible, reachQuarryLanding, settleOnDryStep, swimToDryGround,
} from './expedition-home.mjs';
import {
  feet, offset, ORE_BLOCKS, ORE_DROPS, sameTile, stockAmount, walkFlat,
} from './expedition-mine-route.mjs';
import { caveSurvey, rightWallTorch } from './expedition-cave-route.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const CAMP_STAY_RADIUS = 4;
const headingFrom = (from, to) => [Math.sign(to[0] - from[0]), Math.sign(to[2] - from[2])];
const distanceToTile = ([x, y, z], [dx, dy, dz]) => Math.hypot(x + 0.5 - dx, y - dy, z + 0.5 - dz);

async function surveyAt(action, here) {
  const volume = await action('get_blocks', { center: here, size: [17, 15, 17], format: 'json' });
  return volume?.cells && !volume.stats?.unloadedChunks ? { ...caveSurvey(volume.cells), cells: volume.cells } : null;
}

async function traverse(action, from, to) {
  if (sameTile(from, to)) return settleOnDryStep(action, to, setTimeout, true);
  if (Math.abs(to[1] - from[1]) > 1 || Math.abs(to[0] - from[0]) + Math.abs(to[2] - from[2]) !== 1) return false;
  if (to[1] > from[1]) return climbQuarry(action, to);
  if (to[1] < from[1]) return reachQuarryLanding(action, to);
  return walkFlat(action, to);
}

async function retryCompanionStay(action, camp, survey, dog, campDog) {
  // 9Exrre: after a missed stay cue, step closer on dry ground before trying again.
  const player = await action('observe');
  const companion = await campDog(8);
  if (!safeInteractionFooting(player) || player.onFire || !sameTile(feet(player), camp)
      || !companion?.pos || companion.sleeping || companion.recentlyHurt || companion.health < 9) return false;
  const distance = tile => distanceToTile(tile, companion.pos);
  if (distance(camp) > CAMP_STAY_RADIUS) return false;
  if (companion.sitting) return true;
  const nearer = survey.nextSteps(camp).filter(tile => tile[1] === camp[1]
    && distance(tile) < companion.distance && survey.nextSteps(tile).some(back => sameTile(back, camp)))
    .sort((a, b) => distance(a) - distance(b))[0];
  if (!nearer || !await walkFlat(action, nearer)) return false;
  try {
    const ready = await campDog(8);
    return ready?.pos && distanceToTile(camp, ready.pos) <= CAMP_STAY_RADIUS
      && (ready.sitting || await askCompanionToStay(action, dog));
  } finally {
    assert.ok(await walkFlat(action, camp), 'Could not return to the surveyed cave entrance');
  }
}

async function placeRightTorch(action, here, cells, heading) {
  const mark = rightWallTorch(cells, here, heading);
  if (!mark) return;
  await hold(action, 'minecraft:torch');
  const result = await action('interact_block', { pos: mark.wall, face: mark.face });
  if (result?.success) {
    await setTimeout(125);
    return mark.torch;
  }
}

export async function runCaveExpedition(action, { camp, dog, targetY }, narrate, capture, record) {
  const surveyedPath = [camp];
  const visited = new Set([String(camp)]);
  const mined = new Set();
  const protectedGround = new Set([String(offset(camp, 0, -1, 0))]);
  let lastGoal;
  let lastTorchAt = -12;
  let minimumY = camp[1];
  let turnback = 'cave exploration limit';
  let lastCaptureY = camp[1];
  const campDog = async radius => (await action('get_entities', { type: DOG, radius }))?.entities.find(entity => entity.uuid === dog);

  async function announce(tile, hazard) {
    const stock = await action('get_inventory');
    const line = [`Cave expedition Y=${tile[1]}`, `${stockAmount(stock, 'diamond')} diamonds`,
      `${stockAmount(stock, 'redstone')} redstone`, hazard].filter(Boolean).join(' · ');
    if (line === lastGoal) return;
    lastGoal = line;
    await narrate('Objective', line);
  }

  async function move(from, to) {
    if (!await traverse(action, from, to)) return false;
    surveyedPath.push(to);
    visited.add(String(to));
    protectedGround.add(String(offset(to, 0, -1, 0)));
    minimumY = Math.min(minimumY, to[1]);
    return true;
  }

  async function defend(player) {
    const threats = player.threats ?? [];
    if (threats.some(({ type, distance }) => /:(?:warden|creeper)$/.test(type) && distance <= 10)) {
      return threats.some(({ type }) => type.endsWith(':warden')) ? 'Warden nearby' : 'creeper nearby';
    }
    const threat = threats.find(({ distance }) => distance <= 3.4);
    if (!threat || player.health < 12) return threat ? 'low health with hostile mobs nearby' : '';
    const mobs = await action('get_entities', { type: threat.type, radius: 5 });
    const target = mobs?.entities.find(entity => entity.distance <= 3.4 && entity.health > 0);
    if (!target) return threat.distance <= 2.5 ? 'hostile mob blocking the passage' : '';
    await hold(action, 'minecraft:iron_sword');
    // Let the weapon cool down after a tool swap. If a hit knocks a mob down
    // the stairs, resume only the surveyed descent and reassess from there.
    await setTimeout(625);
    for (let hit = 0; hit < 4; hit++) {
      if ((await action('observe')).health < 12) return 'low health during cave combat';
      const nearby = (await action('get_entities', { type: threat.type, radius: 5 }))?.entities
        .find(entity => entity.id === target.id && entity.health > 0);
      if (!nearby) return '';
      if (nearby.distance > 3.4) return '';
      await action('attack_entity', { entityId: target.id });
      await setTimeout(625);
    }
    const remaining = (await action('get_entities', { type: threat.type, radius: 5 }))?.entities
      .some(entity => entity.id === target.id && entity.health > 0 && entity.distance <= 2.5);
    return remaining ? 'hostile mob blocking the passage' : '';
  }

  await narrate('Objective', 'Scout the surface for a cave entrance or ravine');
  // SZM2Nv: ask Mushroom to stay while he's close, before surveying the descent.
  const stayed = (await campDog(8))?.sitting || await askCompanionToStay(action, dog);
  const firstSurvey = await surveyAt(action, camp);
  const opening = firstSurvey?.opening(camp);
  assert.ok(opening?.length, 'No supported cave entrance found from the surface');
  assert.ok(stayed || await retryCompanionStay(action, camp, firstSurvey, dog, campDog),
    'Mushroom did not stay at the entrance camp');
  let current = camp;
  try {
    for (const next of opening) {
      assert.ok(await move(current, next), 'Could not follow the surveyed cave mouth');
      current = next;
    }
    for (let step = 0; step < 170; step++) {
      let player = await action('observe');
      if (!player?.inWorld || player.health < 10 || player.onFire) {
        turnback = 'player needs a safe exit';
        break;
      }
      if (player.inWater) {
        turnback = 'water entered the route';
        await swimToDryGround(action, player, false, current);
        break;
      }
      if (!await settleOnDryStep(action, current, setTimeout, true)
          && !await traverse(action, feet(player), current)) {
        turnback = 'could not recover settled cave footing';
        break;
      }
      const survey = await surveyAt(action, current);
      if (!survey) {
        turnback = 'route ahead is unloaded';
        break;
      }
      const hazard = survey.hazard(current);
      player = await action('observe');
      const threat = await defend(player);
      await announce(current, threat || hazard);
      if (hazard === 'sculk shrieker nearby' || hazard === 'deep dark nearby' || threat) {
        turnback = threat || hazard;
        break;
      }
      if (player.food <= 15 && !player.threats?.some(mob => mob.distance <= 8)) {
        await eatExpeditionMeal(action, player, 'minecraft:cooked_beef');
      }
      const previous = surveyedPath.at(-2);
      const heading = headingFrom(previous, current);
      const depthShot = lastCaptureY - current[1] >= 30 || current[1] <= targetY;
      let lit = false;
      if (survey.roof(current) && (step - lastTorchAt >= 5 || depthShot)) {
        const torch = await lightPassage(action, { reserve: 12, smelt: false,
          placeTorch: (act, here, cells) => placeRightTorch(act, here, cells, heading) });
        if (torch) {
          lastTorchAt = step;
          lit = true;
          await narrate('Action', `Marked the entry side of the cave at Y=${current[1]}.`);
        }
      }
      if (survey.cells.some(({ x, y, z, b }) => ORE_BLOCKS.has(b)
          && Math.hypot(x - current[0], y - current[1], z - current[2]) <= 3)) {
        for (let ore = 0; ore < 3; ore++) {
          const found = await mineVisible(action, camp, mined, ORE_BLOCKS, ORE_DROPS, protectedGround, { guardExposures: true });
          if (!found) break;
          const now = await action('observe');
          if (!await settleOnDryStep(action, current, setTimeout, true) && !await traverse(action, feet(now), current)) {
            throw new Error('Could not regain the marked route after an ore pickup');
          }
          await announce(current, hazard);
        }
      }
      const options = survey.nextSteps(current).filter(tile => !visited.has(String(tile)))
        .sort((a, b) => a[1] - b[1] || Number(survey.roof(b)) - Number(survey.roof(a)));
      if (depthShot && (lit || current[1] <= targetY)) {
        const [dx, dz] = options.length ? headingFrom(current, options[0]) : heading;
        await action('look', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, pitch: 4 });
        await capture('cave-expedition-depth');
        lastCaptureY = current[1];
        await setTimeout(600);
      }
      if (current[1] <= targetY) {
        turnback = 'depth target';
        break;
      }
      let next = options[0];
      if (!next) {
        const blockage = survey.gravelFace(current);
        if (blockage && (await breakVisible(action, blockage))?.broken) {
          await setTimeout(300);
          const refreshed = await surveyAt(action, current);
          next = refreshed?.nextSteps(current).find(tile => sameTile(tile, blockage));
        }
      }
      if (next) {
        if (await move(current, next)) {
          current = next;
          continue;
        }
        visited.add(String(next));
      }
      if (await settleOnDryStep(action, current, setTimeout, true)
          && survey.nextSteps(current).some(tile => sameTile(tile, previous))
          && surveyedPath.length > opening.length + 1 && await traverse(action, current, previous)) {
        surveyedPath.pop();
        current = previous;
        continue;
      }
      turnback = hazard || 'no further supported cave passage';
      break;
    }
  } finally {
    await record({ turnback, minimumY });
    await narrate('Decision', `Return on the marked route. ${turnback}.`);
    for (const tile of [...surveyedPath].reverse()) {
      const player = await action('observe');
      if (player.inWater) await swimToDryGround(action, player, false, tile);
      const here = feet(await action('observe'));
      if (!sameTile(here, tile)) {
        const surveyed = await surveyAt(action, here);
        assert.ok(surveyed?.nextSteps(here).some(next => sameTile(next, tile))
          && await traverse(action, here, tile), `Could not retrace the cave footing at ${tile}`);
      }
    }
  }
  assert.ok((await campDog(8))?.sitting, 'The original Mushroom was not waiting safely at the cave entrance');
  await narrate('Objective', `Back on the surface with Mushroom · deepest Y=${minimumY}`);
}

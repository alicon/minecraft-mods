import { fireAtTarget } from './expedition-target-reach.mjs';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { askCompanionToStay, recallNearbySeatedCompanion, retryCompanionStay, showCompanionRecallFood } from './expedition-gear.mjs';
import {
  breakVisible, climbQuarry, eatExpeditionMeal, hold, isScreenedThreat, lightPassage, mineVisible, observeAfterLanding, reachQuarryLanding, settleOnDryStep, swimToDryGround, waitForForagingCompanion,
} from './expedition-home.mjs';
import {
  feet, offset, ORE_BLOCKS, ORE_DROPS, sameTile, stockAmount, walkFlat,
} from './expedition-mine-route.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { caveSurvey, rightWallTorch } from './expedition-cave-route.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const headingFrom = (from, to) => [Math.sign(to[0] - from[0]), Math.sign(to[2] - from[2])];

async function surveyAt(action, here) {
  const volume = await action('get_blocks', { center: here, size: [17, 15, 17], format: 'json' });
  return volume?.cells && !volume.stats?.unloadedChunks ? { ...caveSurvey(volume.cells), cells: volume.cells } : null;
}

async function traverse(action, from, to, onRetreat) {
  if (sameTile(from, to)) return settleOnDryStep(action, to, setTimeout, true);
  if (Math.abs(to[1] - from[1]) > 1 || Math.abs(to[0] - from[0]) + Math.abs(to[2] - from[2]) !== 1) return false;
  if (to[1] > from[1]) return climbQuarry(action, to, undefined, undefined, onRetreat);
  if (to[1] < from[1]) return reachQuarryLanding(action, to);
  return walkFlat(action, to);
}

// jB8M4e: retrying the same climb while fleeing drew the creeper down 28 more stairs.
async function clearPursuit(action) {
  let defending;
  let shots = 0;
  // RqlZas: 24 checks left the creeper at one heart point. Allow four
  // damage intervals, still stopping after 12 observations without progress.
  for (let check = 0; check < 48; check++) {
    const player = await observeAfterLanding(action);
    if (!player?.inWorld || !player.onGround || player.dead || player.health < 12 || player.inWater || player.onFire) return;
    // er99XM: a grounded snapshot arrived with 24 retreat ticks still to run,
    // before the server acknowledged the first hit. Never plan from mid-sprint.
    const retreating = player.agent?.moveTicksLeft > 0;
    const pursuing = defending && player.threats?.find(mob => mob.id === defending.id && mob.distance <= 10);
    const creeper = pursuing ?? caveThreats(player).find(mob => mob.type === 'minecraft:creeper' && mob.distance <= 10);
    if (!creeper && !retreating) return player;
    if (!creeper) {
      await setTimeout(200);
      continue;
    }
    // pibFqF: the melee reflex has already landed a hit. Swapping to a bow
    // resets the sword and loses the draw when the pursuer rushes back in.
    // 4LvEIL: knockback opened an eight-block gap for only one second.
    const sword = player.mainHand?.id;
    if (!defending && sword?.endsWith('_sword') && (creeper.health < 20 || retreating)) {
      defending = { id: creeper.id, health: creeper.health, check, sword };
    }
    if (defending && defending.id === creeper.id) {
      if (defending.health > creeper.health) Object.assign(defending, { health: creeper.health, check });
      if (check - defending.check >= 12) return;
      if (sword !== defending.sword && !await hold(action, defending.sword, { allowConsumed: true })) return;
      await setTimeout(200);
      continue;
    }
    if (retreating || !creeper.lineOfSight || creeper.hissing || creeper.distance < 4 || shots === 4) return;
    shots++;
    const stock = await action('get_inventory');
    if (!stockAmount(stock, 'bow') || !stockAmount(stock, 'arrow')) return;
    const shot = await fireAtTarget(action, { entityId: creeper.id }, 'minecraft:bow', { allowStep: false });
    if (!shot?.completed) return;
    await setTimeout(300);
  }
}

export async function returnToCaveMark(action, mark, player, retried = false, { nextToIsEnough = false } = {}) {
  // 5R2plg: a pickup can carry us across the block edge while we wait for the player to stop.
  player = await observeAfterLanding(action, player);
  if (!player?.inWorld) return false;
  if (sameTile(feet(player), mark)) {
    if (await settleOnDryStep(action, mark, setTimeout, true)) return true;
    player = await observeAfterLanding(action);
  }
  if (!player?.inWorld || !player.onGround || player.inWater || player.dead || player.health < 8) return false;
  let here = feet(player);
  // aidIiw: something (a dog, the camp chest) held the camp tile and we stopped one tile beside it on the same
  // grass. A player who is home at camp does not insist on the exact block.
  if (nextToIsEnough && here[1] === mark[1] && Math.abs(here[0] - mark[0]) + Math.abs(here[2] - mark[2]) === 1) return true;
  if (sameTile(here, mark)) return false;
  const surveyed = await surveyAt(action, here);
  // A long retreat can put the mark outside the survey. On a straight
  // staircase, recheck footing in five-step sections from the actual landing.
  const rise = mark[1] - here[1];
  let target = mark;
  if (retried && rise > 5) {
    const [dx, dz] = headingFrom(here, mark);
    if (rise > 20 || Math.abs(dx) + Math.abs(dz) !== 1 ||
        !sameTile(offset(here, dx * rise, rise, dz * rise), mark)) return false;
    target = offset(here, dx * 5, 5, dz * 5);
  }
  const steps = surveyed?.returnSteps(here, target);
  if (!steps) return false;
  for (const step of steps) {
    // GcuXjQ: an interrupted walk can still end on the marked step. Confirm it before moving on.
    let fled = false;
    const arrived = await traverse(action, here, step, () => { fled = true; });
    if (fled) {
      const landing = !retried && await clearPursuit(action);
      return Boolean(landing) && returnToCaveMark(action, mark, landing, true);
    }
    if (!arrived && !await settleOnDryStep(action, step, setTimeout, true)) return false;
    here = step;
  }
  if (sameTile(target, mark)) return true;
  const landed = await observeAfterLanding(action);
  return Boolean(landed?.inWorld && sameTile(feet(landed), target)) && returnToCaveMark(action, mark, landed, true);
}

// VoaVUq, xqEr8h: mobs behind stone are not in the passage. A fuse or a
// nearby Warden still means turn back. Each walk also checks the next step.
function caveThreats(player) {
  return (player.threats ?? []).filter(mob => !isScreenedThreat(mob));
}

const withinSwordReach = mob => mob.distance <= 3.4 && mob.health !== 0;

export async function defendCavePassage(action, player) {
  let target;
  let hits = 0;
  let missed = 0;
  while (true) {
    const threats = caveThreats(player);
    if (threats.some(mob => mob.type === 'minecraft:warden' && mob.distance <= 10)) return 'Warden nearby';
    if (threats.some(mob => mob.type === 'minecraft:creeper' && mob.distance <= 10)) return 'creeper nearby';
    if (target && player.health < 12) return 'low health during cave combat';
    const nearby = threats.find(mob => withinSwordReach(mob) && (!target || mob.id === target.id));
    if (!nearby) {
      // BOVYQu: keep the sword out through knockback. Only swing again if the same mob comes back into view.
      if (!hits || ++missed > 2 || !player.threats?.some(mob => mob.id === target.id && mob.health > 0)) return '';
    } else if (player.health < 12) {
      return 'low health with hostile mobs nearby';
    } else if (!target) {
      target = nearby;
      await hold(action, 'minecraft:iron_sword');
    } else {
      if (hits === 4) return nearby.distance <= 2.5 ? 'hostile mob blocking the passage' : '';
      const result = await action('attack_entity', { entityId: target.id });
      if (result?.status === 'blocked' && result.blockedAt) return '';
      hits++;
      missed = 0;
    }
    // Recheck the same mob after the tool swap and every hit.
    await setTimeout(625);
    player = await action('observe');
  }
}

export async function drainSpring(action, source, current) {
  const scan = await action('scan_blocks', { blocks: ['water'], radius: 3, max: 32, waterSourcesOnly: true });
  const water = scan?.matches?.find(match => match.name === 'minecraft:water');
  if (!scan?.waterSourcesOnly || water?.positions?.length !== 1 || !sameTile(water.positions[0], source)) return false;
  const stock = await action('get_inventory');
  const temporary = source[1] < current[1];
  if (!stockAmount(stock, 'cobblestone') || (temporary && !stock.slots.some(s => s.id.endsWith('_pickaxe')))) return false;
  await hold(action, 'minecraft:cobblestone');
  if ((await action('place_block', { pos: source }))?.blockAtPos !== 'minecraft:cobblestone') return false;
  await setTimeout(800);
  // 5fylEL: leave a wall plug in place. Reopen a stair only at the stone we just placed.
  if (!temporary) {
    // scl9ob: flow can linger below a plugged spring. Give the stair time to drain before retreating.
    for (let retry = 0; retry < 4; retry++) {
      const survey = await surveyAt(action, current);
      if (!survey?.wetStep(current) && !survey?.sideSpring(current)) break;
      await setTimeout(400);
    }
    return true;
  }
  return (await breakVisible(action, source, undefined, { expectedBlock: 'minecraft:cobblestone', requirePickaxe: true }))?.broken === true;
}

// 27TbzG: shelter a dog left at the cave mouth from roaming mobs. Leave the front open toward camp.
export async function shelterWaitingDog(action, dog, camp, opening, survey) {
  if (!dog?.sitting || !dog.pos || dog.recentlyHurt) return false;
  const [x, y, z] = dog.pos.map(Math.floor);
  const dx = x - camp[0];
  const dz = z - camp[2];
  if (Math.abs(dx) + Math.abs(dz) !== 1 || y !== camp[1] || dog.pos[1] !== y
      || Math.abs(dog.pos[0] - x - 0.5) > 0.25 || Math.abs(dog.pos[2] - z - 0.5) > 0.25) return false;
  const rear = [x + dx, y, z + dz];
  const plan = [rear, offset(rear, 0, 1, 0), [x + dz, y, z - dx], [x - dz, y, z + dx], [x, y + 1, z]];
  for (const tile of plan) {
    const block = survey.at(tile);
    if ((block && !/^minecraft:(?:cave_)?air$/.test(block))
        || (tile[1] === y && !hasDrySupport(survey.at(offset(tile, 0, -1, 0))))
        || opening.some(([a, , b]) => a === tile[0] && b === tile[2])) return false;
  }
  if (stockAmount(await action('get_inventory'), 'cobblestone') < plan.length) return false;
  await hold(action, 'minecraft:cobblestone');
  for (const pos of plan) {
    if ((await action('place_block', { pos }))?.blockAtPos !== 'minecraft:cobblestone') return false;
  }
  return true;
}

// mh6NVU: a zombie at 7 HP interrupted the same carved step twice (damage, then
// "fighting under pressure") and the single retry marked the stair visited, so the
// ravine ended at Y=-4 of -53. A fight says nothing about the passage: retry the
// step up to three times while a mob is still on us, defending at the top of each pass.
const MAX_STEP_INTERRUPTIONS = 3;
export function shouldRetryInterruptedStep(counts, next, stopped, player, current) {
  const key = String(next);
  const tries = counts.get(key) ?? 0;
  if (!stopped?.onGround || !sameTile(feet(stopped), current) || tries >= MAX_STEP_INTERRUPTIONS) return false;
  const mobOnUs = caveThreats(stopped).some(mob => mob.distance <= 8 && mob.health !== 0);
  // The first retry only needs a hit; later ones need a mob still on us.
  if (!(mobOnUs || (tries === 0 && stopped.health < player.health))) return false;
  counts.set(key, tries + 1);
  return true;
}

export async function runCaveExpedition(action, { camp, dog, targetY }, narrate, capture, record) {
  const surveyedPath = [camp];
  const visited = new Set([String(camp)]);
  const mined = new Set();
  const interruptedDigs = new Set();
  const interruptedSteps = new Map();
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
    if (!await traverse(action, from, to)) {
      // hA1pye: momentum can carry us over the lip after arrival. Use the
      // same surveyed return as on the climb home, only if we actually moved.
      const player = await observeAfterLanding(action);
      if (!player?.position || sameTile(feet(player), from) || !await returnToCaveMark(action, to, player)) return false;
    }
    surveyedPath.push(to);
    visited.add(String(to));
    protectedGround.add(String(offset(to, 0, -1, 0)));
    minimumY = Math.min(minimumY, to[1]);
    return true;
  }

  // OLflpf: a high entrance can take more steps than a low one. Reserve half
  // of ExpeditionCaveClientScenario.MAX_TICKS for the climb back to Mushroom.
  const turnAt = (await action('observe')).gameTime + 24_000 / 2;
  await narrate('Objective', 'Scout the surface for a cave entrance or ravine');
  // SZM2Nv: ask Mushroom to stay while he's close, before surveying the descent.
  const seen = await campDog(8);
  const stayed = seen?.sitting || await askCompanionToStay(action, dog, { seen });
  const firstSurvey = await surveyAt(action, camp);
  // 9VQ2xk (xtZtEn): the dog sat on the first step of the route and shoved us off it. Walk around him.
  const sitter = (await campDog(8))?.pos?.map(Math.floor);
  const opening = firstSurvey?.opening(camp, sitter && !sameTile(sitter, camp) ? [offset(sitter, 0, 0, 0)] : []);
  assert.ok(opening?.length, 'No supported cave entrance found from the surface');
  assert.ok(stayed || await retryCompanionStay(action, camp, firstSurvey, dog),
    'Mushroom did not stay at the entrance camp');
  // X7zYuN: a tree cut at the cave mouth left Mushroom on leaves that decayed while we were below.
  const support = pup => pup?.pos && firstSurvey.at(offset(pup.pos.map(Math.floor), 0, -1, 0));
  // 8SxwxR: keep the full Stay search area while a running dog settles.
  let waiting = await campDog(8);
  if (support(waiting)?.endsWith('_leaves')) {
    await narrate('Action', 'Call Mushroom back onto solid ground before heading down.');
    // oSbmQS: after a running jump he can settle just beyond the crosshair. Get close, then lead him back.
    assert.ok(await recallNearbySeatedCompanion(action, dog, { approach: true })
      && await showCompanionRecallFood(action) && await returnToCaveMark(action, camp)
      && await waitForForagingCompanion(action, await action('observe'), waiting, 2, { stableArrival: true })
      && await askCompanionToStay(action, dog), 'Could not call Mushroom off the leaves');
    waiting = await campDog(4);
    const ground = support(waiting);
    assert.ok(waiting?.sitting && hasDrySupport(ground) && !ground.endsWith('_leaves'),
      'Mushroom still needs stable ground at camp');
  }
  if (await shelterWaitingDog(action, waiting, camp, opening, firstSurvey)) {
    await narrate('Action', 'Built a low shelter for Mushroom facing the cave entrance.');
  }
  let current = camp;
  try {
    for (const next of opening) {
      assert.ok(await move(current, next), 'Could not follow the surveyed cave mouth');
      current = next;
    }
    for (let step = 0; ; step++) {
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
      if (player.gameTime >= turnAt) {
        turnback = 'time to climb back';
        break;
      }
      if (!await returnToCaveMark(action, current, player)) {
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
      const threat = await defendCavePassage(action, player);
      await announce(current, threat || hazard);
      if (hazard === 'sculk shrieker nearby' || hazard === 'deep dark nearby' || threat) {
        turnback = threat || hazard;
        break;
      }
      if (player.food <= 15 && !caveThreats(player).some(mob => mob.distance <= 8)) {
        await eatExpeditionMeal(action, player, 'minecraft:cooked_beef');
      }
      const previous = surveyedPath.at(-2);
      const heading = headingFrom(previous, current);
      const depthShot = lastCaptureY - current[1] >= 30 || current[1] <= targetY;
      let lit = false;
      if (survey.roof(current) && (step - lastTorchAt >= 5 || depthShot)) {
        const torch = await lightPassage(action, { reserve: 12, smelt: false,
          wallTorch: (cells, here) => rightWallTorch(cells, here, heading) });
        if (torch) {
          lastTorchAt = step;
          lit = true;
          await narrate('Action', `Marked the entry side of the cave at Y=${current[1]}.`);
        }
      }
      if (survey.cells.some(({ x, y, z, b }) => ORE_BLOCKS.has(b)
          && Math.hypot(x - current[0], y - current[1], z - current[2]) <= 3)) {
        // bckupJ, fLVooe: the wall can open even if we miss the drop or
        // combat interrupts the last swing. Reassess once per interrupted face.
        const before = mined.size + interruptedDigs.size;
        await mineVisible(action, camp, mined, ORE_BLOCKS, ORE_DROPS, protectedGround,
          { guardExposures: true, interruptedDigs });
        if (mined.size + interruptedDigs.size > before) continue;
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
        const result = blockage && await breakVisible(action, blockage);
        // N27aMI: an interruption tells us nothing about the passage. Reassess
        // footing, threats and the face from the mark once before turning back.
        if (result?.reason?.startsWith('interrupted:') && !interruptedDigs.has(String(blockage))) {
          interruptedDigs.add(String(blockage));
          // 3eLOFr: defend before surveying again. A zombie can duck behind the
          // gravel during the survey and interrupt the next swing as well.
          const stopped = await action('observe');
          if (stopped?.inWorld && stopped.onGround && !stopped.inWater && !stopped.onFire && !stopped.dead) {
            const danger = await defendCavePassage(action, stopped);
            if (danger) {
              turnback = danger;
              break;
            }
          }
          continue;
        }
        if (result?.broken) {
          await setTimeout(300);
          const refreshed = await surveyAt(action, current);
          next = refreshed?.nextSteps(current).find(tile => sameTile(tile, blockage));
        }
      }
      if (!next) {
        const source = survey.sideSpring(current) ?? survey.wetStep(current);
        if (source && await drainSpring(action, source, current)) {
          await narrate('Action', 'Blocked the spring. Checking the stairs before going down.');
          continue;
        }
      }
      if (next) {
        if (await move(current, next)) {
          current = next;
          continue;
        }
        // FAnVCM, Ha44xx: retry once after a hit even if the native reflex already killed the attacker.
        const stopped = await action('observe');
        if (shouldRetryInterruptedStep(interruptedSteps, next, stopped, player, current)) continue;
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
    for (let i = surveyedPath.length - 1; i >= 0; i--) {
      const tile = surveyedPath[i];
      const player = await action('observe');
      if (player.inWater) await swimToDryGround(action, player, false, tile);
      if (await returnToCaveMark(action, tile, undefined, false, { nextToIsEnough: sameTile(tile, camp) })) continue;
      // K9A4jm: fleeing a creeper carried us up the stairs past this mark. A player already standing on a later
      // (closer to home) route tile does not walk back down to the step they skipped; they carry on from here.
      const now = await action('observe');
      const ahead = now?.inWorld ? surveyedPath.findLastIndex((t, j) => j < i && sameTile(t, feet(now))) : -1;
      assert.ok(ahead >= 0, `Could not retrace the cave footing at ${tile}`);
      i = ahead;
    }
  }
  assert.ok((await campDog(8))?.sitting, 'The original Mushroom was not waiting safely at the cave entrance');
  await narrate('Objective', `Back on the surface with Mushroom · deepest Y=${minimumY}`);
}

// #876: play with Mushroom the way an 8-year-old does, not the way a speedrunner does.
// Each profile is short and messy on purpose: rapid commands, wandering off, overfeeding.
// The native scenario (ExpeditionNoellePlayClientScenario) checks the original Mushroom is alive, owned and
// close at the end; the invariant monitors (M3 follow, M7 stay, M8 friendly fire, M9 neglect) watch throughout.
import { setTimeout } from 'node:timers/promises';

export const DOG = 'mushroom_yorkie:mushroom_yorkie';
export const NOELLE_PROFILES = ['command-spam', 'stay-wander', 'feed-spam'];

export async function findMushroom(action, uuid, radius = 48) {
  return (await action('get_entities', { type: DOG, radius }))?.entities?.find(dog => dog.uuid === uuid);
}

// Walk like a kid: a few short legs in different directions, a beat of standing around between them.
export function wanderLegs([x, y, z], distance, legs = 3) {
  const out = [];
  for (let leg = 1; leg <= legs; leg++) {
    const side = leg % 2 ? 1 : -1;
    out.push([x + Math.round(distance * leg / legs), y, z + side * Math.round(distance / 6)]);
  }
  return out;
}

async function walk(action, pos) {
  return (await action('go_to', { pos, stopDistance: 1, maxTicks: 400 }))?.arrived === true;
}

// Mushroom should come to the owner within `seconds` once he is free to follow.
export async function cameAlong(action, uuid, { seconds = 20, near = 8, wait = setTimeout } = {}) {
  for (let second = 0; second < seconds; second++) {
    const dog = await findMushroom(action, uuid);
    if (dog && dog.distance <= near) return true;
    await wait(1000);
  }
  return false;
}

// Seated Mushroom gets one empty-hand press to stand back up (the kid's "come on, boy").
async function release(action, uuid, press) {
  const dog = await findMushroom(action, uuid, 12);
  if (dog?.sitting) await press();
}

export async function playLikeNoelle(action, uuid, start, profile, { pet, stay, feed, wait = setTimeout, rand = Math.random,
  log = () => {} }) {
  if (!NOELLE_PROFILES.includes(profile)) throw new Error(`Unknown Noelle profile ${profile}`);
  const home = start.map(Math.floor);
  if (profile === 'command-spam') {
    // Sit! Up! Sit! Up! ... as fast as small hands click.
    for (let press = 0; press < 10; press++) {
      await pet();
      await wait(150 + Math.floor(rand() * 450));
    }
    log('Spammed sit and stand ten times');
    await release(action, uuid, pet);
  } else if (profile === 'stay-wander') {
    if (!await stay()) throw new Error('Mushroom did not take the stay cue');
    const parked = await findMushroom(action, uuid, 12);
    for (const pos of wanderLegs(home, 40)) await walk(action, pos);
    await wait(3000);
    for (const pos of wanderLegs(home, 40).reverse().slice(1)) await walk(action, pos);
    await walk(action, home);
    const back = await findMushroom(action, uuid, 12);
    if (!back || !parked || Math.hypot(...back.pos.map((v, i) => v - parked.pos[i])) > 2) {
      throw new Error('Mushroom left his stay spot while Noelle was away');
    }
    log('Wandered 40 blocks away and back while Mushroom stayed');
    await release(action, uuid, pet);
  } else if (profile === 'feed-spam') {
    // Treats, pats, more treats. A full dog should politely refuse, never break.
    for (let round = 0; round < 3; round++) {
      await feed();
      await pet();
      await wait(400);
      await release(action, uuid, pet);
    }
    log('Fed and petted Mushroom three times in a row');
  }
  // Then run off to the next thing; Mushroom should come along.
  const next = [home[0] + 12, home[1], home[2] + (rand() < 0.5 ? -6 : 6)];
  await walk(action, next);
  if (!await cameAlong(action, uuid, { wait })) throw new Error('Mushroom did not follow Noelle to the next spot');
  return true;
}

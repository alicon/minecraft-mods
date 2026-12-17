import { setTimeout } from 'node:timers/promises';
import { breakVisible } from './expedition-home.mjs';
import { GRAVITY_BLOCK } from './expedition-mine-route.mjs';

const HAZARD = /:(?:lava|water|powder_snow|fire|soul_fire|magma_block)$/;
const UNBREAKABLE = /:(?:bedrock|end_portal_frame|end_portal|barrier|spawner|reinforced_deepslate)$/;
// IeJ7YS (creative-portal-round-trip): the nose pointed at the chest the player had just looted; breaking it spilled
// the supplies it was meant to keep. A player opens storage, never mines it as a wall.
const STORAGE = /:(?:(?:trapped_)?chest|ender_chest|barrel|(?:\w+_)?shulker_box|furnace|blast_furnace|smoker|crafting_table|hopper|dropper|dispenser|lectern|(?:\w+_)?bed)$/;
const AIR = /:(?:air|cave_air|void_air)$/;

export function scentDigCueTarget(dog, maxDistance = 6.5, noticedSpot) {
  if (!dog || (Number.isFinite(dog.distance) && dog.distance > maxDistance)) return null;
  const scent = dog?.custom?.scent ?? dog?.scent;
  const target = scent?.state === 'dig_cue' ? scent.digSpot : noticedSpot;
  if (!target) return null;
  const spot = Array.isArray(target) ? target : [target.x, target.y, target.z];
  if (spot.length !== 3 || !spot.every(Number.isInteger)) return null;
  return spot;
}

export async function mineScentDigCue(action, dog, { maxDistance = 6.5, noticedSpot } = {}) {
  const spot = scentDigCueTarget(dog, maxDistance, noticedSpot);
  if (!spot) return false;
  const [x, y, z] = spot;
  const head = [x, y + 1, z];
  // snAcS7: keep the low block in place until the last falling block has landed and been cleared.
  // Mushroom can walk into the gap before the gravel does.
  let expectLanding = false;
  for (let layer = 0; layer < 12; layer++) {
    const blocks = await surveyWall(action, spot, layer > 0, expectLanding);
    if (!blocks) return false;
    const targets = [head, spot].filter(pos => {
      const id = blocks.get(String(pos));
      return id && !AIR.test(id);
    });
    if (!targets.length) return layer > 0;
    if (!safeWall(blocks, targets)) return false;
    expectLanding = GRAVITY_BLOCK.test(blocks.get(String([x, y + 2, z])));
    if (expectLanding && !targets.includes(head)) return false;
    const loose = expectLanding || GRAVITY_BLOCK.test(blocks.get(String(head)));
    for (const pos of targets) {
      const cut = await breakVisible(action, pos, { at: pos }, { expectedBlock: blocks.get(String(pos)) });
      if (!cut?.broken) return false;
      if (loose) break;
    }
    if (!loose) return true;
  }
  return false;
}

async function surveyWall(action, spot, settling, expectLanding) {
  const [x, y, z] = spot;
  // rZ4zDH: air above a fresh cut can be a falling entity. Watch for a refill or sustained clearance.
  for (let check = 0; check < 15; check++) {
    if (settling) await setTimeout(100);
    const survey = await action('get_blocks', { center: spot, size: [3, 5, 3], format: 'json' });
    if (!survey?.cells || survey.stats?.unloadedChunks) return;
    const blocks = new Map(survey.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
    const head = blocks.get(String([x, y + 1, z]));
    if (!settling || (head && !AIR.test(head)) || (!expectLanding && check >= 6)) return blocks;
  }
}

function safeWall(blocks, targets) {
  for (const [tx, ty, tz] of targets) {
    const id = blocks.get(String([tx, ty, tz]));
    if (!id || UNBREAKABLE.test(id) || STORAGE.test(id) || HAZARD.test(id)) return false;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const neighbor = blocks.get(String([tx + dx, ty + dy, tz + dz]));
      if (neighbor && HAZARD.test(neighbor)) return false;
    }
  }
  return true;
}

import { breakVisible } from './expedition-home.mjs';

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
  const survey = await action('get_blocks', { center: spot, size: [3, 5, 3], format: 'json' });
  if (!survey?.cells || survey.stats?.unloadedChunks) return false;
  const blocks = new Map(survey.cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const targets = [
    [x, y + 1, z],
    [x, y, z],
  ].filter(pos => {
    const id = blocks.get(String(pos));
    return id && !AIR.test(id);
  });
  if (!targets.length) return false;
  for (const [tx, ty, tz] of targets) {
    const id = blocks.get(String([tx, ty, tz]));
    if (!id || UNBREAKABLE.test(id) || STORAGE.test(id) || HAZARD.test(id)) return false;
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const neighbor = blocks.get(String([tx + dx, ty + dy, tz + dz]));
      if (neighbor && HAZARD.test(neighbor)) return false;
    }
  }
  let brokenAny = false;
  for (const pos of targets) {
    const res = await breakVisible(action, pos);
    if (!res?.broken) return brokenAny;
    brokenAny = true;
  }
  return brokenAny;
}

import { setTimeout as wait } from 'node:timers/promises';
import { AGILITY, steerToward } from './expedition-agility.mjs';

export const PARKOUR_SPACE = Object.freeze({
  sprintLead: { type: 'float', min: 0.75, max: 5 },
  jumpAt: { type: 'float', min: 0.12, max: 0.48 },
  jumpPulse: { type: 'int', min: 1, max: 5 },
  airPulse: { type: 'int', min: 1, max: 4 },
  brakeAt: { type: 'float', min: 0.35, max: 0.95 },
  cruiseTicks: { type: 'int', min: 2, max: 6 },
  turnWithTravel: { type: 'bool' },
});

const point = ([x, y, z]) => ({ x, y, z });
const MAX_TICKS = 1_500;
const DOG_WAIT = 100;

export function parkourScore({ cleared, falls, ticks, completed }, total, maxTicks = MAX_TICKS) {
  const progress = 70 * cleared / total;
  const speed = completed ? 30 * Math.max(0, 1 - ticks / maxTicks) : 0;
  return Math.max(0, Math.round((progress + speed - 3 * falls) * 10) / 10);
}

/** Translate a known traversal into a short movement pulse. Shared steering owns heading and gait. */
export function parkourPulse(pose, station, params) {
  const { position: here, onGround, inWater } = pose;
  const launch = point(station.launch);
  const land = point(station.land);
  const dx = land.x - launch.x;
  const dz = land.z - launch.z;
  const [ax, az] = Math.abs(dx) >= Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
  const toLip = (launch.x - here.x) * ax + (launch.z - here.z) * az + 0.5;
  const toLand = (land.x - here.x) * ax + (land.z - here.z) * az;
  const sprint = ['gap', 'sprint', 'ice', 'soul-sand', 'head-hitter'].includes(station.kind)
    && (!onGround || toLip <= (params.sprintLead ?? 5));
  const base = { look: params.turnWithTravel, ticks: params.cruiseTicks };
  if (['ladder', 'vines'].includes(station.kind)) {
    return { target: land, gait: { ...base, jump: true } };
  }
  if (inWater) return { target: land, gait: { ...base, jump: true } };
  if (!onGround) {
    const near = toLand < params.brakeAt;
    // Keep aiming along the jump to brake. Turning toward a passed target would reverse the brake.
    return { target: near ? { x: here.x + ax, z: here.z + az } : land,
      gait: { ...base, look: false, ticks: params.airPulse, sprint: !near && sprint, forward: !near, back: near } };
  }
  if (toLip < -0.65) {
    return { target: land, gait: { ...base, ticks: 2, sneak: here.y >= land.y - 0.28, jump: here.y < land.y - 0.28 } };
  }
  if (station.kind === 'water-drop') return { target: land, gait: { ...base, ticks: 2 } };
  const jump = toLip <= params.jumpAt;
  // The pillar occupies the old lane just beyond the gap. Shift on the wide approach pad.
  // At the lip keep the chosen lane and aim past takeoff so we never turn back.
  const lane = toLip > 1.25 ? land : here;
  const target = station.kind === 'corner' && !jump
    ? { x: ax ? launch.x + ax * 0.75 : lane.x, z: az ? launch.z + az * 0.75 : lane.z } : land;
  return { target, gait: { ...base, ticks: jump ? params.jumpPulse : toLip < 1.25 ? 1 : params.cruiseTicks, sprint, jump } };
}

export async function parkourTry(action, arena, overrides, { readState, say, sleep = wait }) {
  const params = { ...AGILITY, ...overrides };
  const total = arena.stations.length;
  const maxTicks = arena.drill === 'gap' ? 150 : MAX_TICKS;
  let finishTick;
  let lastDisplay;
  let state = await readState();
  const dog = arena.dog_variant && state.dog_uuid;
  const landings = [];
  let cursor = 0;
  let lastTeleports = state.dog_teleports ?? 0;
  while (state.ticks < maxTicks) {
    if (dog && state.cursor > cursor) {
      const station = state.cursor;
      const arrived = state.ticks;
      if (state.completed) finishTick ??= arrived;
      const limit = Math.min(maxTicks, arrived + (state.completed ? DOG_WAIT : 40));
      const nearby = () => state.dog_alive && state.dog_uuid === dog && state.dog_distance <= 4;
      for (let polls = 0; polls < 40 && state.ticks < limit && state.cursor === station
          && state.dog_alive && state.dog_uuid === dog && !nearby(); polls++) {
        await sleep(150);
        state = await readState();
      }
      landings.push({ station, arrived, wait: state.ticks - arrived, distance: state.dog_distance,
        together: state.cursor === station && nearby(), followed: state.dog_uuid === dog && state.dog_cleared >= station,
        teleported: state.dog_teleports > lastTeleports });
      lastTeleports = state.dog_teleports;
      if (state.completed || state.ticks >= maxTicks || !state.dog_alive || state.dog_uuid !== dog) break;
    }
    cursor = state.cursor;
    const display = `PARKOUR lvl ${arena.level} · ${state.cleared}/${total} obstacles · ${state.falls} falls · ${Math.floor(state.ticks / 20)}s`
      + (arena.dog_variant ? ` · Mushroom ${state.dog_cleared}/${total}` : '');
    if (display !== lastDisplay) {
      await say(display);
      lastDisplay = display;
    }
    if (state.completed) {
      finishTick ??= state.ticks;
      if (!arena.dog_variant || state.dog_cleared === total || state.ticks - finishTick >= DOG_WAIT) break;
      await wait(150);
    } else {
      const pose = await action('observe');
      if (!pose?.inWorld || !pose.position || pose.dead) throw new Error('Parkour player lost the live world');
      const { target, gait } = parkourPulse(pose, arena.stations[state.cursor], params);
      await steerToward(action, pose, target, gait);
    }
    state = await readState();
  }
  return { ...state, ...(dog && { landings, dog_wait_ticks: landings.reduce((n, l) => n + l.wait, 0) }),
    ticks: finishTick ?? state.ticks, total, origin: arena.origin,
    dogVariant: arena.dog_variant, score: parkourScore({ ...state, ticks: finishTick ?? state.ticks }, total) };
}

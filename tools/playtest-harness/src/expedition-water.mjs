import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import {
  companionWaterAtFeet, hold, placeBeside, swimToDryGround, waitForForagingCompanion,
} from './expedition-home.mjs';
import { planksFromWood } from './expedition-crafting.mjs';
import { hasDrySupport } from './expedition-navigation.mjs';
import { recoverWorkbench } from './expedition-workbench.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const TABLE = 'minecraft:crafting_table';
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];
const TWO_SEAT_BOATS = [...WOODS.map(wood => `minecraft:${wood}_boat`), 'minecraft:bamboo_raft'];
const WATER = /^minecraft:(?:water|kelp(?:_plant)?|(?:tall_)?seagrass)$/;
const AIR = /^minecraft:(?:air|cave_air|void_air)$/;
const range = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
const bearing = (from, to) => Math.atan2(from[0] - to[0], to[2] - from[2]) * 180 / Math.PI;
const angle = (a, b) => ((a - b + 540) % 360) - 180;
const feet = ({ position: { x, y, z } }) => [x, y, z];
const safe = p => p?.inWorld && !p.dead && !p.onFire && p.health >= 12
  && !p.threats?.some(threat => threat.distance <= 6);

export function surveyVoyages(cells, origin, toward) {
  const blocks = new Map(cells.map(({ x, y, z, b }) => [String([x, y, z]), b]));
  const at = (x, y, z) => blocks.get(String([x, y, z]));
  const open = (x, y, z) => {
    const block = at(x, y, z);
    return block === undefined || AIR.test(block);
  };
  const dry = (x, y, z) => hasDrySupport(at(x, y - 1, z))
    && open(x, y, z) && open(x, y + 1, z);
  const base = origin.map(Math.floor);
  const y = base[1] + Number(WATER.test(at(...base)));
  const direct = toward ? bearing(origin, toward) : 0;
  const voyages = [];
  for (let index = 0; index < 16; index++) {
    const yaw = angle(direct + index * 22.5, 0);
    if (toward && Math.abs(angle(yaw, direct)) > 80) continue;
    const dx = -Math.sin(yaw * Math.PI / 180);
    const dz = Math.cos(yaw * Math.PI / 180);
    let launch, lastWet;
    for (let block = 1; block <= 24; block++) {
      const x = Math.floor(origin[0] + block * dx);
      const z = Math.floor(origin[2] + block * dz);
      if (WATER.test(at(x, y - 1, z)) && open(x, y, z) && open(x, y + 1, z)) {
        if (lastWet?.[0] === x && lastWet[2] === z) continue;
        launch ??= [x, y - 1, z];
        lastWet = [x, y - 1, z];
        if (block === 24) voyages.push({ yaw, launch, distance: block });
      } else if (launch) {
        const bank = [x, y, z];
        const forward = dry(Math.floor(origin[0] + (block + 1.5) * dx), y,
          Math.floor(origin[2] + (block + 1.5) * dz));
        if (block >= 5 && dry(...bank) && forward && (!toward || range(bank, toward) + 3 < range(origin, toward))) {
          voyages.push({ yaw, launch, landing: lastWet, bank, distance: block });
        }
        break;
      } else if (block >= 2 || !dry(x, y, z)) break;
    }
  }
  return voyages.sort((a, b) => {
    if (a.bank && b.bank) return toward ? range(a.bank, toward) - range(b.bank, toward) : b.distance - a.distance;
    return Number(!!b.bank) - Number(!!a.bank) || Math.abs(angle(a.yaw, direct)) - Math.abs(angle(b.yaw, direct));
  });
}

function boatMaterial(stock) {
  const count = id => stock.slots.filter(stack => stack.id === id).reduce((n, stack) => n + stack.count, 0);
  for (const boat of TWO_SEAT_BOATS) {
    if (count(boat)) return { boat, carried: true };
  }
  for (const wood of WOODS) {
    const planks = `minecraft:${wood}_planks`;
    const amount = count(planks);
    const table = count(TABLE) > 0;
    const need = (table ? 5 : 9) - amount;
    const logs = Math.max(0, Math.ceil(need / 4));
    const timber = stock.slots.filter(stack => planksFromWood(stack.id) === planks)
      .reduce((n, stack) => n + stack.count, 0);
    if (timber >= logs) {
      return { boat: `minecraft:${wood}_boat`, planks, logs, table };
    }
  }
}

async function craftBoat(action, plan) {
  if (plan.carried) return true;
  if (plan.logs && !(await action('craft', { item: plan.planks, count: plan.logs * 4 }))?.success) return false;
  if (!plan.table && !(await action('craft', { item: TABLE, count: 1 }))?.success) return false;
  const table = await placeBeside(action, TABLE, { required: false });
  if (!table) return false;
  try {
    const opened = await action('interact_block', { pos: table });
    if (opened?.screenOpened !== 'CraftingScreen') return false;
    return await boatGrid(action, plan); // GTZIiG: finish slot clicks before finally closes the workbench.
  } finally {
    await action('stop', { closeScreen: true });
    await recoverWorkbench(action, table);
  }
}

export function readBoatView(directory) {
  const request = join(directory, 'boat-observation-request');
  const response = join(directory, 'boat-observation.json');
  let query = 0;
  return {
    async observe(id) {
      const token = String(++query);
      await writeFile(request, `${id} ${token}`);
      for (let attempt = 0; attempt < 16; attempt++) {
        await setTimeout(100);
        const raw = await readFile(response, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        const view = raw && JSON.parse(raw);
        if (view?.request === token) return view;
      }
      throw new Error('Watercraft observation did not answer');
    },
    async close() {
      await unlink(request).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    },
  };
}

async function findOriginalDog(action, uuid) {
  return (await action('get_entities', { type: DOG, radius: 24 }))?.entities.find(entity => entity.uuid === uuid);
}

export async function recoverBoat(action, boat, item, observe) {
  const count = async () => (await action('get_inventory')).slots
    .filter(stack => stack.id === item).reduce((n, stack) => n + stack.count, 0);
  const stock = await count();
  for (let hit = 0; hit < 10; hit++) {
    const entity = (await action('get_entities', { type: item, radius: 8 }))?.entities
      .find(candidate => candidate.uuid === boat.uuid);
    if (!entity) break;
    const view = await observe(entity.id);
    if (view?.boat !== boat.uuid || view.passengers?.length !== 0) return false;
    if (entity.distance > 3.5 || !await action('look', { entityId: entity.id })) return false;
    await action('attack_entity', { entityId: entity.id });
    await setTimeout(75);
  }
  if (await count() > stock) return true;
  const drop = (await action('get_entities', { type: 'item', radius: 6 }))?.entities
    .find(entity => entity.item?.id === item && range(entity.pos, boat.pos) < 3);
  if (drop && safe(await action('observe'))) {
    await action('go_to', { entityId: drop.id, stopDistance: 0.4, maxTicks: 35 });
    let player = await action('observe');
    if (player?.inWater) await swimToDryGround(action, player, false);
  }
  return await count() > stock;
}

async function chart(action, player, target) {
  const terrain = await action('get_blocks', { center: feet(player).map(Math.floor), size: [51, 5, 51], format: 'json' });
  if (!terrain?.cells || terrain.stats?.unloadedChunks) return [];
  return surveyVoyages(terrain.cells, feet(player), target);
}

async function row(action, boat, observe, route, companion, origin) {
  let heading = route.yaw;
  let previous = origin;
  let still = 0;
  for (let pulse = 0; pulse < 64; pulse++) {
    const player = await action('observe');
    const view = await observe(boat.id);
    if (!safe(player) || view.boat !== boat.uuid || !view.driving || view.riding !== boat.uuid
        || (companion && !view.passengers.includes(companion))) return false;
    const here = [view.x, origin[1], view.z];
    if (route.landing && range(here, [route.landing[0] + 0.5, origin[1], route.landing[2] + 0.5]) <= 1.5) return route;
    if (range(here, previous) < 0.25) still++;
    else still = 0;
    if (still >= 8 || range(here, origin) > 120) return false;
    if (!route.landing && pulse % 3 === 0) {
      const onward = (await chart(action, player, undefined)).find(path => path.bank && Math.abs(angle(path.yaw, heading)) < 65);
      if (onward) route = onward;
    }
    if (route.landing) heading = bearing(here, [route.landing[0] + 0.5, route.landing[1], route.landing[2] + 0.5]);
    const turn = angle(heading, view.yaw);
    const steer = Math.abs(turn) > 10;
    await action('move', { forward: Math.abs(turn) < 28, left: steer && turn < 0,
      right: steer && turn > 0, ticks: steer ? 4 : route.landing && range(here, route.landing) <= 6 ? 4 : 12 });
    previous = here;
  }
  return false;
}

async function voyage(action, start, route, material, companion, observe, report) {
  if (companion) {
    const dog = await findOriginalDog(action, companion);
    if (!dog || dog.sitting || dog.health < 9 || dog.distance > 6 || dog.recentlyHurt) return false;
  }
  if (!await craftBoat(action, material)) return false;
  const prior = new Set((await action('get_entities', { type: material.boat, radius: 8 }))?.entities.map(e => e.uuid));
  await hold(action, material.boat);
  // TxBbzh: aiming through the first water block clips the boat into the bank.
  const [x, y, z] = route.launch;
  const yaw = route.yaw * Math.PI / 180;
  let aim = [x + 0.5 - Math.sin(yaw), y + 0.88, z + 0.5 + Math.cos(yaw)];
  let from = feet(await action('observe'));
  if (companion) {
    // Swim ahead first. Walking through the hull just pushes it away from the dog (Mt1pQS).
    for (let step = 0; step < 13; step++) {
      const dog = await findOriginalDog(action, companion);
      const player = await action('observe');
      if (!safe(player) || player.air < 230 || !dog || dog.recentlyHurt || dog.health < 9 || dog.distance > 6) return false;
      from = feet(player);
      const [dx, , dz] = dog.pos;
      const gap = range(from, dog.pos);
      const offshore = (dx - x - 0.5) * -Math.sin(yaw) + (dz - z - 0.5) * Math.cos(yaw);
      if (gap > 2.4 && gap < 3.7 && offshore > 0.6 && await companionWaterAtFeet(action, dog.pos)) {
        await action('look', { yaw: bearing(from, dog.pos), pitch: 30, fastAim: true });
        break;
      }
      if (range(from, aim) > 5) return false;
      await action('move', { yaw: bearing(from, route.bank), forward: true, jump: player.inWater, ticks: 6 });
    }
  }
  let boat;
  for (let attempt = 0; attempt < 4 && !boat; attempt++) {
    if (companion) {
      const dog = await findOriginalDog(action, companion);
      const owner = await action('observe');
      if (!safe(owner) || owner.air < 210 || !dog || dog.health < 9 || dog.recentlyHurt || dog.distance > 6) return false;
      from = feet(owner);
      const gap = range(from, dog.pos);
      if (gap < 2.9 || from[1] < y - 0.1 || attempt > 0) {
        await action('move', { yaw: bearing(from, dog.pos), jump: true, back: gap < 3.4, ticks: 9 });
      }
      const current = await findOriginalDog(action, companion);
      from = feet(await action('observe'));
      if (!current || current.recentlyHurt || current.health < 9 || range(from, current.pos) > 5) return false;
      if (range(from, current.pos) < 2.4 || from[1] < y - 0.3) continue;
      aim = [(from[0] + current.pos[0]) / 2, y + 0.9, (from[2] + current.pos[2]) / 2];
    }
    const pitch = Math.atan2(from[1] + 1.62 - aim[1], range(from, aim)) * 180 / Math.PI;
    if (!await action('look', { yaw: bearing(from, aim), pitch, fastAim: true })) return false;
    const use = await action('use_item');
    if (!use?.success && use?.result !== 'Fail') return false;
    // o2lYQD: a predicted use can be rejected by the server. Only retry
    // when there is no new hull and this same boat is still in hand.
    for (let retry = 0; retry < (use.success ? 4 : 1); retry++) {
      await setTimeout(150);
      const vessels = await action('get_entities', { type: material.boat, radius: 8 });
      if (!vessels?.entities) return false;
      boat = vessels.entities.find(entity => !prior.has(entity.uuid));
      if (boat) {
        if (range(boat.pos, aim) > 1.5) return false;
        break;
      }
    }
    if (!boat && (!companion || (await action('get_inventory'))?.mainHand?.id !== material.boat)) return false;
  }
  if (!boat) return false;
  if (companion) {
    // Swim alongside the unoccupied boat so vanilla pickup can seat the following dog.
    const boarded = async () => (await observe(boat.id)).passengers?.includes(companion);
    for (let wait = 0; wait < 16 && !await boarded(); wait++) {
      const player = await action('observe');
      const dog = await findOriginalDog(action, companion);
      const view = await observe(boat.id);
      if (!safe(player) || player.air < 230 || !dog || dog.recentlyHurt || dog.health < 9
          || dog.distance > 7 || view.boat !== boat.uuid) break;
      const hull = [view.x, y, view.z];
      const angle = bearing(dog.pos, hull) * Math.PI / 180;
      const past = [view.x - 2.8 * Math.sin(angle), y, view.z + 2.8 * Math.cos(angle)];
      if (range(past, feet(start)) > 9) break;
      await action('move', { yaw: bearing(feet(player), past), forward: range(feet(player), past) > 0.6,
        jump: player.inWater, ticks: 5 });
    }
    if (!await boarded()) {
      const player = await action('observe');
      if (player?.inWater) await swimToDryGround(action, player, false, feet(start));
      await recoverBoat(action, boat, material.boat, observe);
      return false;
    }
  }
  // sle0D6: the client predicted a mount beyond server reach. Close the gap
  // and wait for authoritative passenger state before starting to steer.
  for (let step = 0; step < 6; step++) {
    const view = await observe(boat.id);
    const player = await action('observe');
    if (!safe(player) || player.air < 210 || view.boat !== boat.uuid
        || (companion && !view.passengers?.includes(companion))) return false;
    const hull = [view.x, y, view.z];
    if (range(feet(player), hull) <= 2.4) break;
    await action('move', { yaw: bearing(feet(player), hull), forward: true, jump: true, ticks: 5 });
  }
  await action('look', { entityId: boat.id });
  await action('interact_entity', { entityId: boat.id });
  for (let retry = 0; ; retry++) {
    const boarded = await observe(boat.id);
    if (boarded.boat === boat.uuid && boarded.driving && boarded.riding === boat.uuid) break;
    if (retry >= 4) return false;
    await setTimeout(100);
  }
  await report('boarded', { boat: boat.uuid, dog: companion ?? null });
  let completed;
  try {
    completed = await row(action, boat, observe, route, companion, feet(start));
  } finally {
    const atShore = await observe(boat.id);
    if (atShore.riding === boat.uuid) await action('move', { sneak: true, ticks: 4 });
  }
  let player = await action('observe');
  // 4RMg3F and 46y2kO: dismount can leave the player standing on the hull,
  // then briefly airborne as it drifts away. Walk to the center of the bank.
  if (completed) {
    const [bx, by, bz] = completed.bank;
    const bank = [bx + 0.5, by, bz + 0.5];
    for (let i = 0; i < 6 && safe(player); i++) {
      if (player.onGround && !player.inWater && !await companionWaterAtFeet(action, feet(player))) break;
      await action('move', { yaw: bearing(feet(player), bank), forward: true, jump: player.inWater, ticks: 6 });
      player = await action('observe');
    }
  }
  if (player?.inWater) await swimToDryGround(action, player, false, completed?.bank ?? route.bank ?? feet(start));
  player = await action('observe');
  if (!player?.onGround || player.inWater) throw new Error('Water route could not reach dry footing after dismounting');
  if (companion) {
    const dog = await findOriginalDog(action, companion);
    if ((await observe(boat.id)).passengers?.includes(companion) && dog?.distance <= 3.3) {
      await action('look', { entityId: dog.id });
      await action('interact_entity', { entityId: dog.id });
    }
    await setTimeout(350);
    player = await action('observe');
    if (!await waitForForagingCompanion(action, player, await findOriginalDog(action, companion), 6,
      { waitForBank: true, stableArrival: true })) throw new Error('The original Mushroom did not reach dry ground after sailing');
  }
  const boatOnLanding = (await action('get_entities', { type: material.boat, radius: 8 }))?.entities
    .find(entity => entity.uuid === boat.uuid);
  const recovered = boatOnLanding ? await recoverBoat(action, boatOnLanding, material.boat, observe) : false;
  player = await action('observe');
  // vyzPQz: walking into the dropped boat can end a tick before touching water.
  if (completed && recovered && (!player?.onGround || player.inWater)) {
    const [bx, by, bz] = completed.bank;
    const bank = [bx + 0.5, by, bz + 0.5];
    // JMHtdv: holding jump after leaving the water bounces across the bank.
    // Stop pressing keys over the destination and let gravity settle the landing.
    for (let i = 0; i < 10 && safe(player) && (!player.onGround || player.inWater); i++) {
      if (!player.inWater && range(feet(player), bank) < 1) await setTimeout(200);
      else await action('move', { yaw: bearing(feet(player), bank), forward: true, jump: player.inWater, ticks: 5 });
      player = await action('observe');
    }
  }
  const landed = Boolean(completed && recovered && player?.onGround && !player.inWater && range(feet(player), completed.bank) <= 5);
  await report('landed', { mode: 'boat', boat: boat.uuid, dog: companion ?? null, landed, recovered, position: feet(player) });
  return { player, landed };
}

export async function traverseWater(action, player, target, companion, attempted, boatView, report) {
  if (!safe(player) || !player.onGround || player.inWater || player.air < 270) return false;
  const start = feet(player);
  if (attempted.some(point => range(point, start) < 6)) return false;
  const routes = await chart(action, player, target);
  const short = routes.find(path => path.bank && path.distance <= 11);
  const long = routes.find(path => path.distance > 11 && path.bank);
  if (!short && !long) return false;
  attempted.push(start);
  if (long && !short) {
    const material = boatMaterial(await action('get_inventory'));
    if (material) {
      await report('planned', { mode: 'boat', target: long.bank ?? null, bearing: long.yaw });
      try {
        return await voyage(action, player, long, material, companion, boatView.observe, report);
      } finally {
        await boatView.close();
      }
    }
  }
  // Without a boat, cross to a surveyed bank; chart farther only after reaching
  // breathing water. An owned dog stays on supervised short swims.
  const crossing = short ?? (!companion && long);
  if (!crossing || (companion && (crossing.distance > 11 || !crossing.bank))) return false;
  const follow = companion ? async () => {
    const dog = await findOriginalDog(action, companion);
    return dog?.health >= 9 && !dog.sitting && !dog.recentlyHurt && dog.distance <= 7;
  } : undefined;
  if (follow && !await follow()) return false;
  await report('planned', { mode: 'swim', target: crossing.bank ?? null, bearing: crossing.yaw });
  const supervised = async (name, ...args) => {
    if (name === 'move' && follow && !await follow()) throw new Error('Lost sight of the original Mushroom');
    return action(name, ...args);
  };
  const swam = await swimToDryGround(supervised, player, true, crossing.bank, {
    acceptBank: pos => range(pos, crossing.bank) <= 3,
  });
  let owner = await action('observe');
  if (!swam && owner?.inWater) {
    await swimToDryGround(action, owner, false, start.map(Math.floor));
    owner = await action('observe');
  }
  if (!owner?.onGround || owner.inWater) throw new Error('Water scouting could not regain dry ground');
  if (companion) {
    const dog = await findOriginalDog(action, companion);
    if (!dog || await companionWaterAtFeet(action, dog.pos) === undefined
        || !await waitForForagingCompanion(action, owner, dog, 6, { waitForBank: true, stableArrival: true })) {
      throw new Error('The original Mushroom did not reach dry ground after swimming');
    }
  }
  const landed = swam && range(start, feet(owner)) >= 4;
  await report('landed', { mode: 'swim', landed, dog: companion ?? null, position: feet(owner) });
  return { player: owner, landed };
}

// Use the normal 3x3 workbench after confirming CraftingScreen. Never disturb someone else's grid.
export async function boatGrid(action, { boat, planks }) {
  const menu = await action('get_container');
  if (!menu?.slots || menu.carried || menu.slots.some(s => s.slot < 10)) return false;
  const targets = [1, 3, 4, 5, 6];
  for (const stack of menu.slots.filter(s => s.section === 'player' && s.id === planks)) {
    const picked = await action('click_slot', { slot: stack.slot, action: 'left' });
    if (picked?.carried?.id !== planks) return false;
    for (let i = 0; i < stack.count && targets.length; i++) {
      await action('click_slot', { slot: targets.shift(), action: 'right' });
    }
    const current = await action('get_container');
    if (current?.carried?.id === planks) await action('click_slot', { slot: stack.slot, action: 'left' });
    if (!targets.length) break;
  }
  for (let retry = 0; retry < 6; retry++) {
    const current = await action('get_container');
    if (!current?.carried && current?.slots?.some(s => s.slot === 0 && s.id === boat)) {
      await action('click_slot', { slot: 0, action: 'shift' });
      return (await action('get_inventory')).slots.some(s => s.id === boat);
    }
    await setTimeout(75);
  }
  return false;
}

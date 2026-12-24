import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { breakVisible, hold, isCloseCreeper, swimToDryGround } from './expedition-home.mjs';
import { dryWaypoint } from './expedition-navigation.mjs';
import { showCompanionRecallFood } from './expedition-gear.mjs';
import { cameAlong, findMushroom } from './expedition-noelle-play.mjs';

const WATER_BREATHING = 'minecraft:potion';
const VERTICAL_TOLERANCE = 0.8;

async function blockAt(action, pos) {
  return (await action('get_blocks', { center: pos, size: [1, 1, 1], format: 'json' }))?.cells?.[0]?.b;
}

function towards([x, y, z], player) {
  const dx = x + 0.5 - player.position.x;
  const dz = z + 0.5 - player.position.z;
  return { dx, dz, dy: y - player.position.y, yaw: Math.atan2(-dx, dz) * 180 / Math.PI };
}

// Being within reach of a block is enough to mine it. To breathe in a dry
// cell, swim into the block itself, including over a raised edge.
export function atSwimTarget(target, player, { horizontalOnly = false, enter = false, descending = false } = {}) {
  const { dx, dy, dz } = towards(target, player);
  const horizontal = Math.hypot(dx, dz);
  if (enter) return horizontal < 0.5 && Math.abs(dy) <= VERTICAL_TOLERANCE;
  // tP3Cid: once the current has pulled us past a depth, turn out instead of fighting back up.
  return horizontal <= 0.8 && (horizontalOnly || Math.abs(dy) <= 1.15 || (descending && player.inWater && dy > 0));
}

// 99D0g7, Jrwi8G: re-aim once after settling out of a swim or taking a glancing hit.
export async function mineUnderwater(action, observe, pos, expectedBlock) {
  const swing = () => breakVisible(action, pos, { at: pos }, { expectedBlock });
  const first = await swing();
  if (first?.broken) return true;
  if (first && !first.reason?.startsWith('interrupted: took damage')) return false;
  const diver = await observe();
  if (!diver.waterBreathing || !diver.onGround || diver.health < 16
      || diver.threats?.some(threat => threat.distance <= 6)) return false;
  return (await swing())?.broken === true;
}

// qzPTPt: a hurt diver with hostiles close does not go back down for optional work.
export function safeForOptionalDive(player) {
  return !(player?.health < 12 || player?.threats?.some(threat => threat.distance <= 10));
}

export async function swimPulse(action, target, player, horizontalOnly = false) {
  const { dx, dy, dz, yaw } = towards(target, player);
  const horizontal = Math.hypot(dx, dz);
  if (horizontal < 0.5) {
    if (horizontalOnly || Math.abs(dy) <= VERTICAL_TOLERANCE) return;
    await action('move', { [dy > 0 ? 'jump' : 'sneak']: true, ticks: Math.abs(dy) > 3 ? 16 : 7 });
    return;
  }
  const pitch = horizontalOnly || !player.inWater ? 0
    : Math.max(-78, Math.min(78, -Math.atan2(dy, horizontal) * 180 / Math.PI));
  await action('look', { yaw, pitch });
  await action('move', { yaw, forward: true, sprint: player.inWater && horizontal > 1.2,
    // B1idO5: even a fraction of a block below the lip still blocks forward motion.
    jump: player.inWater && dy > 0 && !horizontalOnly, ticks: horizontal > 3 ? 18 : 8 });
}

// YDMIr5: reaching the door is an approach. Wait for the native eye-level air check.
export async function breatheAtDoor(action, observe, target, approach, wait = setTimeout) {
  for (let stroke = 0; stroke < 14; stroke++) {
    const player = await observe();
    if (player.doorPocket) return true;
    if (!player.waterBreathing && player.air <= 50) return false;
    if (atSwimTarget(target, player, { enter: true })) {
      await wait(300);
      continue;
    }
    // 7WFAnR: rise beside the support before swimming into the door above it.
    await swimPulse(action, player.position.y < target[1] - 1 ? approach : target, player);
  }
  return (await observe()).doorPocket === true;
}

// vKpCnb: a nearby bank can be on the other side of the pool from Mushroom's pier.
export function swimToPier(action, player, deck) {
  return swimToDryGround(action, player, false, deck, {
    acceptBank: landing => Math.hypot(...landing.map((v, i) => v - deck[i])) <= 4,
  });
}

export async function regroupOnPier(action, dry, uuid, deck, wait = setTimeout) {
  if (!dry.onGround || dry.inWater || !uuid) return false;
  const pierRadius = 4.5;
  const onPier = player => {
    if (!player?.onGround || player.inWater || player.dead) return false;
    const { dx, dy, dz } = towards(deck, player);
    return Math.hypot(dx, dy, dz) <= pierRadius;
  };
  // ZU1le6: a creeper can drive the player off the pier while they watch Mushroom.
  const canReturn = player => player?.inWorld && !player.dead && !player.threats?.some(isCloseCreeper);
  const returnToPier = async player => {
    if (onPier(player)) return true;
    if (!canReturn(player)) return false;
    if (!player.inWater) {
      await action('go_to', { pos: deck, stopDistance: 1, maxTicks: 80 });
      player = await action('observe');
    }
    // wkuw7n: an interrupted walk across the pool can leave a short swim to finish.
    if (player?.inWater && canReturn(player)) {
      await swimToPier(action, player, deck);
      player = await action('observe');
    }
    return onPier(player);
  };
  if (!await returnToPier(dry)) return false;
  const near = 4;
  // cIKLSG: if Mushroom stops just out of reach, meet him partway without leaving the pier.
  const onStall = async pos => {
    let player = await action('observe');
    if (!onPier(player)) return returnToPier(player);
    if (!pos) return true;
    const [dogX, dogY, dogZ] = pos;
    const stopDistance = 0.3;
    const gap = ([x, y, z]) => Math.hypot(dogX - x, dogY - y, dogZ - z);
    for (let turn = 0; turn < 3; turn++) {
      const { x, y, z } = player.position;
      if (gap([x, y, z]) <= near || player.onFire || player.threats?.some(isCloseCreeper)) break;
      const survey = await action('get_blocks', { center: deck, size: [11, 7, 11], format: 'json' });
      if (!survey?.cells || survey.stats?.unloadedChunks) break;
      const step = dryWaypoint(survey.cells, [x, y, z].map(Math.floor), [], pos,
        undefined, undefined, undefined, undefined, {
          survey, maxDrop: 0, searchSteps: 6,
          // Lu9kF2: a diagonal bank can be inside both radii even with room to stop.
          acceptEndpoint: ([a, b, c], path) => gap([a + 0.5, b, c + 0.5]) + stopDistance <= near
            && path.every(([u, v, w]) => v === deck[1] && Math.hypot(u - deck[0], w - deck[2]) <= pierRadius),
        });
      if (!step) break;
      const moved = await action('go_to', { pos: step, stopDistance, maxTicks: 35 });
      player = await action('observe');
      if (!onPier(player) || !moved?.arrived) break;
    }
    return onPier(player);
  };
  // 1xA4Ed: the player bridge can omit the owner flag. Follow the dog that started the dive.
  const dog = await findMushroom(action, uuid);
  if (!(dog?.health > 0) || dog.tameable?.ownedByPlayer === false) return false;
  // 3BU0js: finish a swim together, even when the player reaches the pier first.
  if (dog.distance > near) await showCompanionRecallFood(action);
  // sw2aAK: a single stroke past the pier can put a swimmer briefly within reach.
  return await cameAlong(action, dog.uuid, { near, confirmations: 2, wait, onStall })
    && onPier(await action('observe'));
}

export async function runDeepDive(action, report, narrate, mark) {
  const config = JSON.parse(await readFile(join(report, 'deep-dive-fixture.json'), 'utf8'));
  const { profile, surface_y: surface, floor_y: floor, deck, entry, chest, prismarine, up, down, kelp_probe: kelpProbe, probes } = config;
  // AzIU2V: keep control of the swim and the return to air when an archer appears.
  await action('set_reflexes', { chargeRanged: false });
  const liveFile = join(report, 'deep-dive-live.json');
  let lastHud;
  let potionUsed = false;

  async function observe() {
    const player = await action('observe');
    assert.ok(player?.inWorld && !player.dead, 'The diver is no longer in the disposable world');
    const sample = await readFile(liveFile, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const bubbles = Math.max(0, Math.min(10, Math.ceil(10 * player.air / (sample?.max_air ?? 300))));
    const goal = [`DIVE Y=${Math.floor(player.position.y)}`, `air ${bubbles}/10`,
      sample?.door_pocket && 'door pocket refilled air', sample?.dog_state].filter(Boolean).join(' · ');
    if (goal !== lastHud) {
      lastHud = goal;
      await narrate('Objective', goal);
    }
    return { ...player, waterBreathing: sample?.water_breathing === true,
      doorPocket: sample?.door_pocket_breathable === true };
  }

  async function breathe() {
    if (potionUsed) return false;
    potionUsed = true;
    await hold(action, WATER_BREATHING);
    await action('look', { pitch: -55 });
    const drunk = await action('use_item', { ticks: 36 });
    if (drunk?.completed) await narrate('Decision', 'Drink Water Breathing for the underwater work.');
    return drunk?.completed === true;
  }

  async function reach(target, { horizontalOnly = false, enter = false, descending = false, pulses = 38 } = {}) {
    for (let tries = 0; tries < pulses; tries++) {
      const player = await observe();
      if (atSwimTarget(target, player, { horizontalOnly, enter, descending })) return true;
      if (player.inWater && !player.waterBreathing && player.air <= 80 && !await breathe() && player.air <= 45) return false;
      await swimPulse(action, target, player, horizontalOnly);
    }
    return false;
  }

  async function tryProbe(probe) {
    await hold(action, probe.item);
    const result = await action('interact_block', { pos: probe.support, face: probe.face });
    if (result?.screenOpened) await action('stop', { closeScreen: true });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await blockAt(action, probe.target) === probe.item) return true;
      await setTimeout(125);
    }
    return false;
  }

  async function lootWreck() {
    const opened = await action('interact_block', { pos: chest });
    if (opened?.screenOpened !== 'ContainerScreen') return false;
    try {
      const menu = await action('get_container');
      for (const slot of menu?.slots.filter(stack => stack.section === 'container' && stack.count > 0) ?? []) {
        await action('click_slot', { slot: slot.slot, action: 'shift' });
      }
      return (await action('get_inventory'))?.slots.some(stack => stack.id === 'minecraft:nautilus_shell');
    } finally {
      await action('stop', { closeScreen: true });
    }
  }

  async function ascend() {
    if (profile === 'currents') {
      // qPi2Mf: aim for the top of the rising current to clear the rim around the kelp.
      await reach([up[0], surface, up[2]], { enter: true, pulses: 14 });
    }
    const player = await observe();
    if (player.inWater && !player.waterBreathing && player.air <= 100) await breathe();
    await swimToPier(action, player, deck);
    const dry = await observe();
    return regroupOnPier(action, dry, config.dog_uuid, deck);
  }

  const work = [chest[0] + 1, floor + 1, chest[2]];
  const door = probes[0];
  let entered = false;
  let earned = false;
  try {
    await narrate('Objective', 'DIVE · enter from the pier and check where Mushroom goes');
    const descending = profile === 'currents';
    // xNJLSN: the column keeps pulling while we turn. Leave room for a full stroke across it.
    const descent = descending ? [down[0], floor + 10, down[2]] : work;
    entered = await reach(descending ? [down[0], surface - 1, down[2]] : entry,
      { horizontalOnly: !descending, descending, pulses: 18 });
    const submerged = await observe();
    entered ||= submerged.inWater;
    if (!entered) throw new Error('Could not enter the native dive lane');
    assert.ok(await reach(descent, { descending }), 'Could not safely reach the ocean floor');
    if (descending) await swimPulse(action, work, await observe(), true);
    assert.ok(await reach(work), 'Could not line up with the wreck and ruin');
    if (profile === 'wreck') {
      assert.ok(await tryProbe(door), 'The Java door did not place underwater');
      // Open the door so the diver can swim into the air cells.
      await hold(action, 'minecraft:iron_pickaxe');
      await action('interact_block', { pos: door.target });
      for (let sample = 0; sample < 25 && (await observe()).air > 265; sample++) await setTimeout(300);
      assert.ok(await breatheAtDoor(action, observe, door.target, work), 'Could not breathe in the wreck doorway');
      // Finish the remaining trials with breathing time to spare. Native
      // scoring checks the resulting fluid state for each actual placement.
      await breathe();
      await reach(work, { pulses: 14 });
      for (const probe of probes.slice(1)) await tryProbe(probe);
    } else {
      await breathe();
    }
    await mark('deep-dive-screenshot');
    if (profile === 'ruin') {
      const workNearOre = [prismarine[0] + 1, floor + 1, prismarine[2]];
      assert.ok(await reach(workNearOre, { pulses: 18 }), 'Could not approach prismarine on the safe side of the ruins');
      await action('move', { sneak: true, ticks: 8 });
      await hold(action, 'minecraft:iron_pickaxe');
      assert.ok(await mineUnderwater(action, observe, prismarine, 'minecraft:prismarine'), 'Could not mine the submerged prismarine');
      await reach(prismarine, { pulses: 12 });
      await setTimeout(400);
      if (!(await action('get_inventory'))?.slots.some(stack => stack.id === 'minecraft:prismarine')) {
        const drops = await action('get_entities', { type: 'item', radius: 5 });
        const ore = drops?.entities.find(entity => entity.item?.id === 'minecraft:prismarine');
        if (ore?.pos) await reach(ore.pos.map(Math.floor), { pulses: 12 });
      }
      earned = (await action('get_inventory'))?.slots.some(stack => stack.id === 'minecraft:prismarine');
    } else {
      earned = await lootWreck();
      if (earned && kelpProbe && safeForOptionalDive(await observe())) {
        const approach = [kelpProbe[0], kelpProbe[1] + 2, kelpProbe[2]];
        if (await reach(approach, { pulses: 14 }) && await tryProbe({ item: 'minecraft:kelp', target: kelpProbe,
          support: [kelpProbe[0], kelpProbe[1] - 1, kelpProbe[2]], face: 'up' })) {
          await narrate('Decision', 'Planted kelp in the flowing-water practice column.');
        }
      }
    }
  } finally {
    const player = await observe();
    if (entered || player.inWater) {
      await narrate('Decision', 'Return to air and regroup on the pier.');
      assert.ok(await ascend(), 'The diver and Mushroom could not regroup at the dry pier');
    }
  }
  assert.ok(earned, 'The dive ended before the underwater objective was collected');
}

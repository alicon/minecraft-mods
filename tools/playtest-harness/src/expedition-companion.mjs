import { setTimeout } from 'node:timers/promises';
import { hold, selectShieldUseSlot, ZOMBIE } from './expedition-home.mjs';
import { askReach, fireAtTarget } from './expedition-target-reach.mjs';
import { dryWaypoint } from './expedition-navigation.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const DOG_FULL_HEALTH = 12;
const NEUTRAL_PIGLIN = 'minecraft:zombified_piglin';
const ARCHER = /^minecraft:(?:skeleton|stray|bogged|parched|pillager)$/;
const SWORDS = ['minecraft:iron_sword', 'minecraft:stone_sword', 'minecraft:wooden_sword'];
const distance = (from, to) => Math.hypot(...from.map((axis, index) => axis - to[index]));
const MELEE_APPROACH_DISTANCE = 2.8;
const MELEE_DEFENSE_DISTANCE = 4.25;
const CREEPER_APPROACH_RADIUS = 8;
const CREEPER_DANGER = 4;
const CREEPER_BLAST_RADIUS = 6;
const creeperRetreats = new WeakMap();
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SOLID_QUARRY_ROCK = /^minecraft:(?:stone|deepslate|andesite|diorite|granite|tuff|cobblestone|(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore)$/;
const ADJACENT_CELLS = [-1, 0, 1].flatMap(x =>
  [-1, 0, 1].flatMap(y => [-1, 0, 1].filter(z => x || y || z).map(z => [x, y, z])));

const interruptibleWork = new Set(['go_to', 'move', 'break_block', 'interact_block', 'use_item']);

// RGj4lt: two dirt cuts took 42 ticks. A zombie bit Mushroom twice while both cuts used the same view.
export function createCompanionWorkCheck(observe, check) {
  let previous;
  return async (name, player) => {
    if (!interruptibleWork.has(name)) return false;
    if (player === previous) player = await observe();
    previous = player;
    return check(player);
  };
}

function shouldIntercept(entity, dog, player, engaging = false) {
  if (entity.type === 'minecraft:creeper') return false;
  const gap = distance(entity.pos, dog.pos);
  // SAVt7z: don't turn our backs on a visible hostile already close enough to threaten both of us.
  if (gap <= MELEE_DEFENSE_DISTANCE && entity.distance <= MELEE_DEFENSE_DISTANCE
      && player.threats?.some(t => t.id === entity.id && t.lineOfSight)) return true;
  // Intercept a close hostile after even a glancing hit (ihg5gM: 12 to 10.6 with a spider two blocks away).
  if (gap <= 4.5 && (engaging || dog.recentlyHurt || dog.health < DOG_FULL_HEALTH)) return true;
  // weD1cQ: a hit on an archer behind cover is no reason to charge out while Mushroom is unhurt.
  if (ARCHER.test(entity.type) && player.threats?.some(t => t.id === entity.id && t.lineOfSight === false)
      && !dog.recentlyHurt && dog.health === DOG_FULL_HEALTH) return false;
  // d6H4x1: step in when a hostile beside Mushroom takes a hit, even if he is still unhurt.
  if (entity.recentlyHurt && gap <= 3 && dog.distance <= 12) return true;
  const heightGap = Math.abs(entity.pos[1] - dog.pos[1]);
  // Protect an injured dog while the hostile is still close and near its elevation
  // (expedition-survival.q5VVKH: the Drowned followed 9.7-HP Mushroom onto the beach).
  if (dog.health <= 10 && gap <= 6.5 && heightGap <= 2) return true;
  // A player draws a sword on a zombie heading for their dog well before it bites, uphill or not (d07bRq: a zombie
  // climbed a hillside after a full-health Mushroom, never came within 1.25 height, and five bites killed him).
  return ZOMBIE.test(entity.type) && dog.health > 6 && dog.distance <= 12 && gap <= 6 && heightGap <= 3;
}

export async function defendCompanion(action, player, dogUuid, record = () => {}) {
  const snapshot = await action('get_entities', { radius: 24, max: 128 });
  let dog = snapshot?.entities.find(entity => entity.type === DOG && entity.uuid === dogUuid);
  if (!dog) return false;
  // One zombie hit can leave a full-health Mushroom at nine until the next hit.
  const injured = dog.recentlyHurt || dog.health <= 9;
  // ZmiysZ: the bridge also flags neutral mobs. Only engage an Enderman already trading hits.
  const threatensDog = entity => entity.hostile && entity.type !== NEUTRAL_PIGLIN
    && (entity.type !== 'minecraft:enderman' || entity.recentlyHurt);
  let threats = snapshot.entities.filter(threatensDog);
  // A creeper more than 3 blocks below both of us is on a lower floor and cannot reach (futlU8 froze 8 minutes on a
  // ravine ledge over two creepers 6 blocks down).
  const below = entity => entity.pos[1] < Math.min(player.position?.y ?? Infinity, dog.pos[1]) - 3;
  const nearbyCreepers = threats.filter(entity => entity.type === 'minecraft:creeper' && !below(entity)
    && (entity.distance <= CREEPER_DANGER || distance(entity.pos, dog.pos) <= 5 || (injured || dog.distance <= 6) && entity.distance <= 7))
    .sort((a, b) => a.distance - b.distance);
  for (const creeper of nearbyCreepers) {
    if (!injured && await quarryRockBlocksApproach(action, player, dog, creeper)) continue;
    const retreated = await avoidCreeper(action, player, creeper, record);
    await guardEmptyHand(action, player, threats);
    return retreated;
  }
  creeperRetreats.delete(action);
  let attacker = threats.filter(entity => shouldIntercept(entity, dog, player))
    .sort((a, b) => distance(a.pos, dog.pos) - distance(b.pos, dog.pos))[0];
  if (!attacker) {
    await guardEmptyHand(action, player, threats);
    return false;
  }
  // JabcEy: let knockback finish before starting a chase. A swing already in reach can still protect Mushroom.
  if (player.onGround === false && !player.inWater && attacker.distance > MELEE_APPROACH_DISTANCE) return false;
  // The owner's shield or retreat can keep the route to Mushroom open. Let it
  // finish if a closer archer can punish a chase and the dog can still move away.
  // Arrows take a player from 12 to dead in seconds (Eba6Rz: 12.8 to dead in 30 s guarding Mushroom in a cave), so the
  // owner's own retreat wins from 12 health down, not only from 8.
  if (player.health <= 12 && !dog.recentlyHurt && distance(attacker.pos, dog.pos) > 3
      && threats.some(threat => ARCHER.test(threat.type) && threat.distance <= 12
        && threat.distance < attacker.distance)) return false;

  await action('stop', { closeScreen: Boolean(player.screen) });
  if (player.health < 7) {
    // A badly hurt owner backs away from whatever is closest to them, wherever the dog is. Standing still beside a
    // zombie because Mushroom was 5+ blocks off killed haSXk7 at 1.3 health.
    const closest = threats.filter(threat => threat.type !== 'minecraft:creeper')
      .sort((a, b) => a.distance - b.distance)[0] ?? attacker;
    await retreat(action, player, closest, true);
    return true;
  }

  // s5QWpz: deal with a visible rush before committing to a bow draw or a chase.
  if (attacker.distance > MELEE_DEFENSE_DISTANCE) {
    attacker = threats.filter(t => t.distance <= MELEE_DEFENSE_DISTANCE && t.type !== 'minecraft:creeper'
      && player.threats?.some(seen => seen.id === t.id && seen.lineOfSight))
      .sort((a, b) => a.distance - b.distance)[0] ?? attacker;
  }
  if (attacker.distance > MELEE_DEFENSE_DISTANCE) {
    let bowAttempted = false;
    // 3X5rWm: a full bow draw takes longer than one short rush with a sword already out.
    const closeFight = SWORDS.includes(player.mainHand?.id) && attacker.distance <= 2 * MELEE_APPROACH_DISTANCE
      && Math.abs(attacker.pos[1] - player.position?.y) <= 1 && distance(attacker.pos, dog.pos) <= 3;
    // BPNjmW, Zz7NwE: take a clear shot from here before crossing open ground to protect Mushroom.
    if (!closeFight && player.threats?.some(t => t.id === attacker.id && t.lineOfSight)) {
      const inventory = await action('get_inventory');
      const ready = inventory?.slots.some(stack => stack.id === 'minecraft:bow' && stack.slot < 9)
        && inventory.slots.some(stack => stack.id === 'minecraft:arrow' && stack.count > 0);
      bowAttempted = Boolean(ready);
      const shot = ready && await fireAtTarget(action, { entityId: attacker.id }, 'minecraft:bow', { allowStep: false });
      if (shot?.completed) {
        // ebUKsN: if the draw cost health, block the next volley unless Mushroom is in melee reach.
        if (shot.health < player.health && !threats.some(t => distance(t.pos, dog.pos) <= 3)) {
          await faceWithShield(action, attacker.id, 40);
        }
        return true;
      }
      // v2RZRa: when the shot hits cover and Mushroom is fine, block the reply from here.
      if (shot?.status === 'blocked' && ARCHER.test(attacker.type) && dog.health === DOG_FULL_HEALTH
          && !dog.recentlyHurt && await faceWithShield(action, attacker.id, 20)) return true;
    }
    // OWuBGX: leave cover armed and let the sword charge during the approach.
    if (bowAttempted || (player.mainHand && !SWORDS.includes(player.mainHand.id))) await equipSword(action);
    const clearSwing = await approach(action, attacker, dog.pos);
    // Finish the defense on this interrupt when the walk reaches melee range.
    // A new planning turn can lose the target when the mob moves around the dog.
    const view = await action('get_entities', { radius: 24, max: 128 });
    const nearbyDog = view?.entities.find(entity => entity.uuid === dogUuid && entity.health > 0);
    if (!nearbyDog) return true;
    dog = nearbyDog;
    threats = view.entities.filter(threatensDog);
    attacker = threats.find(entity => entity.id === attacker.id
      && entity.distance <= MELEE_DEFENSE_DISTANCE && (clearSwing || shouldIntercept(entity, nearbyDog, player, true)));
    if (!attacker) return true;
  }
  await equipSword(action);
  let aimed = await aimAtAttacker(action, attacker.id);
  const obstruction = aimed?.crosshair;
  // BQDNlS: hanging vines stopped a charged swing while the Piglin kept biting Mushroom.
  const vines = aimed?.onGround && !aimed.inWater
    && /^minecraft:(?:weeping|cave)_vines(?:_plant)?$/.test(obstruction?.block ?? '');
  if (obstruction?.pos && (vines || /^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(obstruction.block ?? ''))
      && (await action('break_block', { pos: obstruction.pos, maxTicks: 8 }))?.broken) {
    // Track the pursuer through sword recharge below, while the line is open.
    if (!vines) await setTimeout(650);
    aimed = await aimAtAttacker(action, attacker.id);
  }
  // Nn6oq4, ZqUUme: before stepping out to line up a missed swing, block a
  // visible attacker in reach or a second hostile closing on the dog.
  let target = aimed?.crosshair?.id;
  const blocked = aimed?.crosshair?.type === 'block';
  if (!target && (blocked || attacker.distance > MELEE_APPROACH_DISTANCE)) {
    const rush = aimed?.threats?.find(t => t.lineOfSight && threats.some(entity => entity.id === t.id)
      && t.distance <= (t.id === attacker.id ? MELEE_APPROACH_DISTANCE : MELEE_DEFENSE_DISTANCE));
    if (rush && await faceWithShield(action, rush.id, 12)) return true;
    if (blocked) {
      await approachOnDryFooting(action, dog.pos);
      return true;
    }
    await approach(action, attacker, dog.pos, aimed);
    aimed = await aimAtAttacker(action, attacker.id);
    if (aimed?.crosshair?.type === 'block') {
      await approachOnDryFooting(action, dog.pos);
      return true;
    }
    target = aimed?.crosshair?.id;
  }
  // In a narrow passage a second hostile can block the swing at the dog's attacker.
  const blocker = threats.find(entity => entity.id === target && entity.distance <= 3
    && entity.type !== 'minecraft:creeper');
  // At three health the next zombie hit can be fatal. Take a solid swing
  // while the actual pursuer is in reach and the crosshair is clear.
  const urgentStrike = target === attacker.id && dog.health <= 3 && ZOMBIE.test(attacker.type);
  if (target !== attacker.id && !blocker) return true;
  // FCBgFZ: switching back to food between checks kept resetting the sword. Keep aiming
  // through one cooldown, stopping as soon as anything comes between us and the attacker.
  const charge = urgentStrike ? 0.75 : 0.88;
  // XitRvv: keep the sword out while the same attacker is in reach and taking damage.
  let previousHealth;
  do {
    for (let check = 0; aimed.attackStrength < charge && check < 4; check++) {
      aimed = await aimAtAttacker(action, target);
      if (aimed?.crosshair?.id !== target || aimed.dead || aimed.health < 7) return true;
    }
    if (!(aimed.attackStrength >= charge)) break;
    const health = aimed.threats?.find(mob => mob.id === target)?.health;
    if (previousHealth !== undefined && !(health < previousHealth)) break;
    const hit = await action('attack_entity', { entityId: target });
    if (!hit?.targetAlive || !(health > 0)) break;
    previousHealth = health;
    await setTimeout(110);
    aimed = await action('observe');
  } while (aimed?.crosshair?.id === target && !aimed.dead && aimed.health >= 7);
  return true;
}

async function quarryRockBlocksApproach(action, player, dog, creeper) {
  if (!player.onGround || player.inWater || creeper.distance <= 4.5 || distance(dog.pos, creeper.pos) <= 4.5) return false;

  const center = creeper.pos.map(Math.floor);
  const width = CREEPER_APPROACH_RADIUS * 2 + 1;
  const size = [width, width, width];
  const volume = await action('get_blocks', { center, size, format: 'json' });
  const origin = center.map(axis => axis - CREEPER_APPROACH_RADIUS);
  if (!volume?.cells || volume.stats?.unloadedChunks !== 0
      || String(volume.origin) !== String(origin) || String(volume.size) !== String(size)) return false;

  const targets = [[player.position.x, player.position.y, player.position.z], dog.pos]
    .map(position => position.map(Math.floor));
  const rock = new Set(volume.cells.filter(cell => SOLID_QUARRY_ROCK.test(cell.b))
    .map(cell => [cell.x, cell.y, cell.z].join(',')));
  const visited = new Set([center.join(',')]);
  const frontier = [{ pos: center, steps: 0 }];
  for (const { pos, steps } of frontier) {
    if (targets.some(target => target.every((axis, index) => Math.abs(axis - pos[index]) <= 2))) return false;
    if (steps === CREEPER_APPROACH_RADIUS) continue;
    // Let the search move vertically and squeeze through diagonals. Only
    // observed solid rock can rule out a short approach for the real mob.
    for (const offset of ADJACENT_CELLS) {
      const next = pos.map((axis, index) => axis + offset[index]);
      const key = next.join(',');
      if (rock.has(key) || visited.has(key)) continue;
      visited.add(key);
      frontier.push({ pos: next, steps: steps + 1 });
    }
  }
  return true;
}

async function faceWithShield(action, entityId, ticks) {
  if (!await selectShieldUseSlot(action) || !await action('look', { entityId, fastAim: true })) return false;
  await action('use_item', { ticks });
  return true;
}

async function aimAtAttacker(action, entityId) {
  if (!await action('look', { entityId })) return null;
  await setTimeout(110);
  const aimed = await action('observe');
  // u3Yk7u: overhead leaves hid the center of the zombie after the climb.
  // Check the reachable edge of the hitbox from this footing before detouring.
  if (!aimed?.onGround || aimed.inWater || !aimed.position || !/_leaves$/.test(aimed.crosshair?.block ?? '')) return aimed;
  const reach = await askReach(action, { entityId, operation: 'melee', suggest: false });
  const point = reach?.targetPoint;
  if (!reach?.ok || !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) return aimed;
  const [x, y, z] = point;
  const dx = x - aimed.position.x;
  const dz = z - aimed.position.z;
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  const pitch = -Math.atan2(y - aimed.position.y - 1.62, Math.hypot(dx, dz)) * 180 / Math.PI;
  if (!await action('look', { yaw, pitch, fastAim: true })) return aimed;
  await setTimeout(110);
  const adjusted = await action('observe');
  return adjusted?.crosshair?.type === 'entity' && adjusted.crosshair.id === entityId ? adjusted : aimed;
}

async function approach(action, attacker, dogPosition, player) {
  // QrzjsQ: the first aim missed a zombie overhead. Take a checked rise toward that zombie
  // before spending a walk against the hillside or following Mushroom away from the fight.
  if (player?.onGround && attacker.pos[1] - player.position.y >= 2) {
    const climb = await approachOnDryFooting(action, attacker.pos, attacker.id, player);
    if (climb !== null) return climb;
  }
  const direct = await action('go_to', { entityId: attacker.id, stopDistance: 2.3, maxTicks: 24 });
  // Native walking can report horizontal arrival on a different floor.
  const wrongFloor = direct?.arrived && Math.abs(direct.position?.[1] - attacker.pos[1]) > 2;
  const blocked = /^(?:blocked by |timed out |stuck |drop of more than )/.test(direct?.reason ?? '');
  if (wrongFloor || blocked) return approachOnDryFooting(action, dogPosition, attacker.id);
  return false;
}

async function approachOnDryFooting(action, target, attackerId, climbFrom) {
  let player = climbFrom;
  for (let sample = 0; sample < 6; sample++) {
    player ??= await action('observe');
    if (!player?.inWorld || player.dead || player.inWater || player.health < 7) return null;
    // expedition-survival.4YzXPQ: The piglin came down a ledge during the walk. Swing before taking a detour.
    if (attackerId != null && player.crosshair?.type === 'entity' && player.crosshair.id === attackerId) return true;
    if (player.onGround) break;
    player = undefined;
    await setTimeout(125);
  }
  if (!player?.onGround) return null;
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  const local = await action('get_blocks', { center: start, size: [23, 15, 23], format: 'json' });
  const ground = climbFrom ? 'uphill' : 'elevation';
  const acceptEndpoint = climbFrom ? ([, height]) => height > start[1] : undefined;
  const waypoint = local && !local.stats?.unloadedChunks
    && dryWaypoint(local.cells, start, [start], target, ground, undefined, undefined, undefined, { acceptEndpoint });
  if (!waypoint) return null;
  await action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 24 });
  return false;
}

async function equipSword(action) {
  const inventory = await action('get_inventory');
  const sword = SWORDS.map(id => inventory?.slots.find(stack => stack.id === id && stack.slot < 9)).find(Boolean);
  if (sword) {
    if (sword.slot !== inventory.selectedSlot) await action('select_slot', { slot: sword.slot });
    return;
  }
  const packedSword = SWORDS.find(id => inventory?.slots.some(stack => stack.id === id));
  if (packedSword) return hold(action, packedSword);
  // GFHB1M: when the last sword breaks mid-fight, use a tool already within reach.
  await drawBackup(action, inventory);
}

// SYxk3F: the reflex can restore an empty food slot while another threat is still in sight.
async function guardEmptyHand(action, player, threats) {
  // 6sUhtC: a neutral Enderman in view equipped a pickaxe between aiming at Mushroom and giving the stay cue.
  const needsBackup = threat => threat.type !== 'minecraft:enderman'
    || threats.some(mob => mob.id === threat.id)
    || player.events?.some(event => event.includes(`damage from ${threat.type} #${threat.id},`));
  if (player.mainHand || player.screen || !Number.isInteger(player.selectedSlot)
      || !player.threats?.some(threat => threat.lineOfSight && threat.distance <= 8 && needsBackup(threat))) return;
  const inventory = await action('get_inventory');
  if (inventory?.selectedSlot === player.selectedSlot && !inventory.mainHand) await drawBackup(action, inventory);
}

async function drawBackup(action, inventory) {
  const hotbar = inventory?.slots.filter(stack => stack.slot >= 0 && stack.slot < 9) ?? [];
  const backup = ['_sword', '_axe', '_pickaxe'].map(suffix => hotbar.find(stack => stack.id.endsWith(suffix))).find(Boolean);
  if (backup && backup.slot !== inventory.selectedSlot) await action('select_slot', { slot: backup.slot });
}

function movementHeld(player) {
  return player.agent?.moveTicksLeft > 0 || player.agent?.coverRetreat?.state === 'retreating';
}

async function avoidCreeper(action, player, creeper, record) {
  // stop and new movement commands both clear the native flee input.
  if (movementHeld(player)) {
    creeperRetreats.delete(action);
    return true;
  }
  const previous = creeperRetreats.get(action);
  const failures = (previous?.id === creeper.id ? previous.failures : 0) + 1;
  const urgent = creeper.distance <= CREEPER_DANGER;
  const escaped = await retreat(action, player, creeper, urgent || failures >= 3);
  if (escaped) {
    creeperRetreats.delete(action);
    return true;
  }

  creeperRetreats.set(action, { id: creeper.id, failures });
  record('companion_retreat', { outcome: 'no_escape_step', threat: creeper.id, gap: creeper.distance, failures });
  if (!urgent) return false;

  // Striking is the last option when the player has no safe step and the creeper
  // is in melee reach. Leave cooldown and line of sight to the native tool.
  if (!player.screen && creeper.distance <= 3 && player.attackStrength >= 0.88) {
    await equipSword(action);
    // VX6oD4: the native sprint can start during the survey. Aiming back reverses it.
    if (movementHeld(await action('observe'))) return true;
    if (await action('look', { entityId: creeper.id })) {
      const strike = await action('attack_entity', { entityId: creeper.id });
      if (Number.isFinite(strike?.attackStrength)) {
        record('companion_retreat', { outcome: 'knockback_attempt', threat: creeper.id });
      }
    }
  }
  return true;
}

async function retreat(action, player, threat, trySprint = false) {
  const from = [player.position.x, player.position.y, player.position.z];
  const start = from.map(Math.floor);
  const [dx, , dz] = from.map((axis, index) => axis - threat.pos[index]);
  const goal = [start[0] + Math.sign(dx) * 6, start[1], start[2] + Math.sign(dz) * 6];
  const local = await action('get_blocks', { center: start, size: [15, 7, 15], format: 'json' });
  if (!local?.cells || local.stats?.unloadedChunks) return false;
  const gap = distance(from, threat.pos);
  const farther = ([x, y, z]) => distance([x + 0.5, y, z + 0.5], threat.pos) > gap + 0.1;
  let waypoint = dryWaypoint(local.cells, start, [start], goal, undefined, new Set(), threat.pos);
  if (waypoint && !farther(waypoint)) waypoint = null;
  // wV8kYa: take the turn along dry ground while there is blast clearance if it leads farther away.
  if (!waypoint && threat.type === 'minecraft:creeper' && gap >= CREEPER_BLAST_RADIUS) {
    waypoint = dryWaypoint(local.cells, start, [start], goal, undefined, new Set(), threat.pos, undefined, {
      hazardsUseBlockCenters: true, stayOutsideHazards: true, minimumHazardClearance: CREEPER_BLAST_RADIUS,
      acceptEndpoint: farther, searchSteps: 3,
    });
  }
  if (waypoint) {
    if (player.screen) await action('stop', { closeScreen: true });
    const walked = await action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 24 });
    if (walked?.arrived || (walked?.position && distance(walked.position, threat.pos) > gap + 0.25)) return true;
    // An interrupted move may already have yielded to the client reflex.
    if (walked?.reason?.startsWith('interrupted:')) return true;
    if (walked?.position && distance(walked.position, from) > 0.3) return false;
  }
  if (!trySprint || !player.onGround) return false;
  const exits = CARDINAL.flatMap(([x, z]) => [0, -1, -2].map(drop =>
    [start[0] + x, start[1] + drop, start[2] + z])).filter(farther);
  const step = dryWaypoint(local.cells, start, [], undefined, undefined, new Set(), threat.pos, exits,
    { allowTwoBlockDrop: true });
  if (!step) return false;
  if (player.screen && !waypoint) await action('stop', { closeScreen: true });
  const yaw = Math.atan2(from[0] - step[0] - 0.5, step[2] + 0.5 - from[2]) * 180 / Math.PI;
  const sprinted = await action('move', { yaw, forward: true, sprint: true, ticks: 6 });
  return Boolean(sprinted?.interrupted || (sprinted?.player?.position
    && distance(sprinted.player.position, threat.pos) > gap + 0.25));
}

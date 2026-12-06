import { setTimeout } from 'node:timers/promises';
import { hold } from './expedition-home.mjs';
import { dryWaypoint } from './expedition-navigation.mjs';

const DOG = 'mushroom_yorkie:mushroom_yorkie';
const NEUTRAL_PIGLIN = 'minecraft:zombified_piglin';
const ZOMBIE = /^minecraft:(?:zombie|husk|zombie_villager)$/;
const SPIDER = /^minecraft:(?:spider|cave_spider)$/;
const ARCHER = /^minecraft:(?:skeleton|stray|bogged|parched|pillager)$/;
const SWORDS = ['minecraft:iron_sword', 'minecraft:stone_sword', 'minecraft:wooden_sword'];
const distance = (from, to) => Math.hypot(...from.map((axis, index) => axis - to[index]));
const CREEPER_APPROACH_RADIUS = 8;
const SOLID_QUARRY_ROCK = /^minecraft:(?:stone|deepslate|andesite|diorite|granite|tuff|cobblestone|(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore)$/;
const ADJACENT_CELLS = [-1, 0, 1].flatMap(x =>
  [-1, 0, 1].flatMap(y => [-1, 0, 1].filter(z => x || y || z).map(z => [x, y, z])));

function shouldIntercept(entity, dog, engaging = false) {
  if (entity.type === 'minecraft:creeper') return false;
  const gap = distance(entity.pos, dog.pos);
  if (gap <= 4.5 && (engaging || dog.recentlyHurt || dog.health <= 9)) return true;
  const heightGap = Math.abs(entity.pos[1] - dog.pos[1]);
  // One spider hit leaves the dog at ten. Intercept during the pursuit instead
  // of waiting until it lands a second hit or pins the dog at an obstacle.
  if (SPIDER.test(entity.type)) return dog.health <= 10 && gap <= 6.5 && heightGap <= 2;
  if (!ZOMBIE.test(entity.type)) return false;
  // Start sooner if a pursuing zombie can finish the dog in one or two hits.
  if (dog.health <= 6) return gap <= 6.5 && heightGap <= 2;
  return dog.distance <= 12 && gap <= 3 && heightGap <= 1.25;
}

export async function defendCompanion(action, player, dogUuid) {
  const snapshot = await action('get_entities', { radius: 24, max: 128 });
  let dog = snapshot?.entities.find(entity => entity.type === DOG && entity.uuid === dogUuid);
  if (!dog) return false;
  // One zombie hit can leave a full-health Mushroom at nine until the next hit.
  const injured = dog.recentlyHurt || dog.health <= 9;
  // The bridge's hostile flag includes unprovoked zombified piglins.
  const threatensDog = entity => entity.hostile && entity.type !== NEUTRAL_PIGLIN;
  let threats = snapshot.entities.filter(threatensDog);
  const nearbyCreepers = threats.filter(entity => entity.type === 'minecraft:creeper'
    && (distance(entity.pos, dog.pos) <= 5 || (injured || dog.distance <= 6) && entity.distance <= 7))
    .sort((a, b) => a.distance - b.distance);
  for (const creeper of nearbyCreepers) {
    if (!injured && await quarryRockBlocksApproach(action, player, dog, creeper)) continue;
    await action('stop', { closeScreen: Boolean(player.screen) });
    await retreat(action, player, creeper);
    return true;
  }
  let attacker = threats.filter(entity => shouldIntercept(entity, dog))
    .sort((a, b) => distance(a.pos, dog.pos) - distance(b.pos, dog.pos))[0];
  if (!attacker) return false;
  // The owner's shield or retreat can keep the route to Mushroom open. Let it
  // finish if a closer archer can punish a chase and the dog can still move away.
  if (player.health <= 8 && !dog.recentlyHurt && distance(attacker.pos, dog.pos) > 3
      && threats.some(threat => ARCHER.test(threat.type) && threat.distance <= 12
        && threat.distance < attacker.distance)) return false;

  await action('stop', { closeScreen: Boolean(player.screen) });
  if (player.health < 7) {
    if (dog.distance <= 4) await retreat(action, player, attacker);
    return true;
  }

  if (attacker.distance > 4.25) {
    await approach(action, attacker, dog.pos);
    // Finish the defense on this interrupt when the walk reaches melee range.
    // A new planning turn can lose the target when the mob moves around the dog.
    const view = await action('get_entities', { radius: 24, max: 128 });
    const nearbyDog = view?.entities.find(entity => entity.uuid === dogUuid && entity.health > 0);
    if (!nearbyDog) return true;
    dog = nearbyDog;
    threats = view.entities.filter(threatensDog);
    attacker = threats.find(entity => entity.id === attacker.id
      && entity.distance <= 4.25 && shouldIntercept(entity, nearbyDog, true));
    if (!attacker) return true;
  }
  const inventory = await action('get_inventory');
  const sword = SWORDS.map(id => inventory?.slots.find(stack => stack.id === id && stack.slot < 9)).find(Boolean);
  if (sword) {
    if (sword.slot !== inventory.selectedSlot) await action('select_slot', { slot: sword.slot });
  } else {
    const packedSword = SWORDS.find(id => inventory?.slots.some(stack => stack.id === id));
    if (packedSword) await hold(action, packedSword);
  }
  let aimed = await aimAtAttacker(action, attacker.id);
  const obstruction = aimed?.crosshair;
  if (obstruction?.pos && /^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(obstruction.block ?? '')
      && (await action('break_block', { pos: obstruction.pos, maxTicks: 8 }))?.broken) {
    // The plant swing also spends the server-side sword cooldown.
    await setTimeout(650);
    aimed = await aimAtAttacker(action, attacker.id);
  }
  const target = aimed?.crosshair?.id;
  // In a narrow passage a second hostile can block the swing at the dog's attacker.
  const blocker = threats.find(entity => entity.id === target && entity.distance <= 3
    && entity.type !== 'minecraft:creeper');
  // At three health the next zombie hit can be fatal. Take a solid swing
  // while the actual pursuer is in reach and the crosshair is clear.
  const urgentStrike = target === attacker.id && dog.health <= 3 && ZOMBIE.test(attacker.type);
  if ((target === attacker.id || blocker) && aimed.attackStrength >= (urgentStrike ? 0.75 : 0.88)) {
    await action('attack_entity', { entityId: target });
  }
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

async function aimAtAttacker(action, entityId) {
  if (!await action('look', { entityId })) return null;
  await setTimeout(110);
  return action('observe');
}

async function approach(action, attacker, dogPosition) {
  const direct = await action('go_to', { entityId: attacker.id, stopDistance: 2.3, maxTicks: 24 });
  // Native walking can report horizontal arrival on a different floor.
  const wrongFloor = direct?.arrived && Math.abs(direct.position?.[1] - attacker.pos[1]) > 2;
  const blocked = /^(?:blocked by |timed out |stuck |drop of more than )/.test(direct?.reason ?? '');
  if (!wrongFloor && !blocked) return;
  let player;
  for (let sample = 0; sample < 6; sample++) {
    player = await action('observe');
    if (!player?.inWorld || player.dead || player.inWater || player.health < 7) return;
    if (player.onGround) break;
    await setTimeout(125);
  }
  if (!player.onGround) return;
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  const local = await action('get_blocks', { center: start, size: [23, 15, 23], format: 'json' });
  const waypoint = local && !local.stats?.unloadedChunks
    && dryWaypoint(local.cells, start, [start], dogPosition, 'elevation');
  if (waypoint) await action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 24 });
}

async function retreat(action, player, threat) {
  const { x, y, z } = player.position;
  const start = [x, y, z].map(Math.floor);
  const [dx, , dz] = [x, y, z].map((axis, index) => axis - threat.pos[index]);
  const goal = [start[0] + Math.sign(dx) * 6, start[1], start[2] + Math.sign(dz) * 6];
  const local = await action('get_blocks', { center: start, size: [15, 7, 15], format: 'json' });
  const waypoint = local && dryWaypoint(local.cells, start, [start], goal, undefined, new Set(), threat.pos);
  if (waypoint && distance(waypoint, threat.pos) > distance(start, threat.pos)) {
    await action('go_to', { pos: waypoint, stopDistance: 0.3, maxTicks: 24 });
  }
}

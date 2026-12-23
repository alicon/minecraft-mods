import { hold, observeAfterLanding } from './expedition-home.mjs';
import { hasDrySupport, hazardClearance, overlapsFootprint, waterExitWaypoint } from './expedition-navigation.mjs';

const BUCKET = 'minecraft:bucket';
const WATER_BUCKET = 'minecraft:water_bucket';

// 1JmR6p: a fall can leave only the edge of the player in the stream. Climb the water until a bank is in view.
function waterfallTarget(cells, { x, y, z }) {
  const level = Math.floor(y);
  const water = cells.filter(cell => cell.b === 'minecraft:water');
  const columns = [];
  for (const cell of water) {
    if (cell.y !== level) continue;
    const dx = Math.abs(x - cell.x - 0.5);
    const dz = Math.abs(z - cell.z - 0.5);
    if (dx > 0.8 || dz > 0.8) continue;
    const wet = height => water.some(other => other.x === cell.x && other.z === cell.z && other.y === height);
    if (!wet(level - 1)) continue;
    let top = level;
    while (wet(top + 1)) top++;
    columns.push({ target: [cell.x, top, cell.z], range: Math.hypot(dx, dz) });
  }
  return columns.sort((a, b) => b.target[1] - a.target[1] || a.range - b.range)[0]?.target;
}

// REFuyS: climb a waterfall off the island edge, but ride it down if it lands on the island.
async function waterfallFloor(action, [x, , z], level) {
  const column = await action('get_blocks', { center: [x, level - 16, z], size: [1, 31, 1], format: 'json' });
  if (!column?.cells || column.stats?.unloadedChunks) return;
  const blocks = new Map(column.cells.map(cell => [cell.y, cell.b]));
  let y = level - 1;
  while (blocks.get(y) === 'minecraft:water') y--;
  if (hasDrySupport(blocks.get(y))) return [x, y + 1, z];
}

export async function swimToEndBank(action, player, { allows, runoffOnly = false }) {
  if (!player.inWater || (runoffOnly && player.onGround)) return false;
  const { x, y, z } = player.position;
  const center = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const volume = await action('get_blocks', { center, size: [13, 7, 13], format: 'json' });
  if (!volume?.cells || volume.stats?.unloadedChunks) return false;
  if (runoffOnly && volume.cells.some(cell => cell.x === center[0] && cell.y === center[1] - 1
      && cell.z === center[2] && hasDrySupport(cell.b))) return false;
  const route = waterExitWaypoint(volume.cells, center, center[1] + 3);
  let target = route?.waypoint ? [route.waypoint[0], route.surface + 1, route.waypoint[1]]
    : runoffOnly && waterfallTarget(volume.cells, player.position);
  if (target && !route?.waypoint) {
    const floor = await waterfallFloor(action, target, center[1]);
    if (floor && allows(floor)) target = floor;
  }
  if (!target || !allows(target)) return false;
  const [bankX, , bankZ] = target;
  const dx = bankX + 0.5 - x;
  const dz = bankZ + 0.5 - z;
  const yaw = Math.atan2(-dx, dz) * 180 / Math.PI;
  const forward = Boolean(route?.waypoint) || Math.hypot(dx, dz) > 0.2;
  const descend = !route?.waypoint && target[1] < center[1];
  const move = { yaw, forward, jump: !descend, ticks: runoffOnly ? 8 : 14 };
  if (descend) move.sneak = true;
  if (!runoffOnly) return Boolean((await action('move', move))?.completed);
  // A breath damage tick must not cancel the short swim and leave us in the current.
  const evade = action.evade ?? action;
  const restoreInterrupt = (await evade('set_reflexes'))?.interruptOnDamage;
  if (restoreInterrupt) await evade('set_reflexes', { interruptOnDamage: false });
  try {
    if (!(await evade('move', move))?.completed) return false;
    if (route?.waypoint && volume.cells.some(cell => cell.x === bankX && cell.y === route.surface
        && cell.z === bankZ && hasDrySupport(cell.b))) {
      // The jump can clear the bank vertically before the player crosses its edge.
      // Keep steering toward that same verified bank while between water and ground.
      const swimmer = await evade('observe');
      if (swimmer?.inWorld && !swimmer.dead && !swimmer.onGround && !swimmer.inWater
          && swimmer.position.y >= target[1]) {
        const dx = bankX + 0.5 - swimmer.position.x;
        const dz = bankZ + 0.5 - swimmer.position.z;
        const range = Math.hypot(dx, dz);
        if (range > 0.15 && range <= 2) {
          await evade('move', { yaw: Math.atan2(-dx, dz) * 180 / Math.PI, forward: true,
            ticks: Math.min(8, Math.ceil(range / 0.2)) });
        }
      }
    }
    return true;
  } finally {
    if (restoreInterrupt) await evade('set_reflexes', { interruptOnDamage: true });
  }
}

export function swimOutOfEndRunoff(action, player, hazards) {
  const { x, y, z } = player.position;
  const from = [x, y, z];
  return swimToEndBank(action, player, {
    runoffOnly: true,
    allows: ([bankX, bankY, bankZ]) => {
      const delta = [bankX + 0.5 - x, bankY - y, bankZ + 0.5 - z];
      const steps = Math.max(1, Math.ceil(Math.hypot(...delta) * 2));
      return hazards.every(hazard => {
        const allowed = Math.min(0, hazardClearance(hazard, from));
        for (let step = 1; step <= steps; step++) {
          const position = from.map((coordinate, axis) => coordinate + delta[axis] * step / steps);
          if (hazardClearance(hazard, position) < allowed) return false;
        }
        return true;
      });
    },
  });
}

export async function keepLandingBucketOnHotbar(action, stock) {
  const buckets = stock.slots.filter(stack => stack.id === WATER_BUCKET);
  if (!buckets.length) return;
  if (buckets.some(stack => stack.slot < 9)) {
    if (buckets.some(stack => stack.slot === stock.selectedSlot)) {
      const next = Array.from({ length: 8 }, (_, offset) => (stock.selectedSlot + 1 + offset) % 9)
        .find(slot => !buckets.some(bucket => bucket.slot === slot));
      if (next !== undefined) await action('select_slot', { slot: next });
    }
    return;
  }
  const hotbar = Array.from({ length: 9 }, (_, slot) => stock.slots.find(stack => stack.slot === slot));
  const free = hotbar.findIndex(stack => !stack);
  const replacement = free >= 0 ? free : hotbar.findIndex(stack =>
    ['minecraft:bucket', 'minecraft:arrow', 'minecraft:cobblestone'].includes(stack.id));
  const slot = replacement >= 0 ? replacement : stock.selectedSlot;
  await action('select_slot', { slot });
  await hold(action, WATER_BUCKET);
  const workingSlot = slot === stock.selectedSlot ? (slot + 1) % 9 : stock.selectedSlot;
  await action('select_slot', { slot: workingSlot });
}

export async function refillEndBucket(action, inventory, water, { fillAdditional = false } = {}) {
  const previousFull = inventory.slots.filter(stack => stack.id === WATER_BUCKET).length;
  if (previousFull && !fillAdditional) {
    await keepLandingBucketOnHotbar(action, inventory);
    return false;
  }
  if (!inventory.slots.some(stack => stack.id === BUCKET)) return false;
  await hold(action, BUCKET);
  await action('look', water ? { at: water } : { pitch: 90 });
  const scooped = await action('use_item');
  if (!water && scooped?.success === false) {
    const source = await reachNearbyEndWater(action);
    if (source) {
      await action('look', { at: source, fastAim: true });
      await action('use_item');
    }
  }
  const after = await action('get_inventory');
  if (after.slots.filter(stack => stack.id === WATER_BUCKET).length <= previousFull) return false;
  const selected = after.selectedSlot;
  const workSlot = selected === inventory.selectedSlot ? (selected + 1) % 9 : inventory.selectedSlot;
  await action('select_slot', { slot: workSlot });
  await keepLandingBucketOnHotbar(action, await action('get_inventory'));
  return true;
}

async function reachNearbyEndWater(action) {
  let player = await action('observe');
  if (!player?.inWorld || player.dead || !player.inWater) return;
  const scan = await action('scan_blocks', { blocks: ['water'], radius: 5, max: 32, waterSourcesOnly: true });
  if (!scan?.waterSourcesOnly) return;
  const sources = scan.matches?.find(group => group.name === 'minecraft:water')?.positions ?? [];
  const reachable = sources.find(source => endWaterInReach(source, player));
  // Xdg9Q2: a straight-down miss while grounded means only our toes may be on the ledge.
  // Step back over the block supporting the water before taking it away.
  if (reachable && player.onGround && player.crosshair?.type === 'miss') {
    const [sx, sy, sz] = reachable;
    if (sy !== Math.floor(player.position.y) || !overlapsFootprint(player.position, sx, sz)) return;
    const below = await action('get_blocks', { center: [sx, sy - 1, sz], size: [1, 1, 1], format: 'json' });
    if (!hasDrySupport(below?.cells?.[0]?.b)) return;
    const yaw = Math.atan2(player.position.x - sx - 0.5, sz + 0.5 - player.position.z) * 180 / Math.PI;
    await action('move', { yaw, forward: true, jump: true, ticks: 8 });
    player = await observeAfterLanding(action);
    if (!player?.inWorld || player.dead || !player.onGround || Math.floor(player.position.x) !== sx
        || Math.floor(player.position.z) !== sz || player.position.y !== sy) return;
  }
  if (reachable || !sources.length) return reachable;

  // fWqv26: measure the upstream hop after landing. Take one more only if we're still closing.
  const source = sources[0];
  const [sx, , sz] = source;
  for (let stroke = 0; stroke < 2; stroke++) {
    const distance = endWaterDistance(source, player);
    if (distance > 5.2) return;
    const { x, z } = player.position;
    const yaw = Math.atan2(x - sx - 0.5, sz + 0.5 - z) * 180 / Math.PI;
    await action('look', { yaw, pitch: 0, fastAim: true });
    await action('move', { yaw, forward: true, jump: true, ticks: 8 });
    player = await observeAfterLanding(action);
    if (!player?.inWorld || player.dead || !player.inWater) return;
    if (endWaterInReach(source, player)) return source;
    if (endWaterDistance(source, player) >= distance) return;
  }
}

function endWaterDistance([wx, wy, wz], { position: { x, y, z } }) {
  return Math.hypot(wx + 0.5 - x, wy + 0.5 - y - 1.62, wz + 0.5 - z);
}

export function endWaterInReach(source, player) {
  return endWaterDistance(source, player) <= 4.15;
}

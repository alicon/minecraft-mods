import { dryWaypoint } from './expedition-navigation.mjs';

const useful = /^minecraft:(?:[a-z_]+_(?:log|sapling)|apple|wheat_seeds|coal|cobblestone|raw_iron)$/;
const naturalLog = /^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|pale_oak|mangrove|cherry)_log$/;
const dogType = 'mushroom_yorkie:mushroom_yorkie';
const coords = ({ position }) => [position.x, position.y, position.z];
const range = (first, second) => Math.hypot(...first.map((axis, index) => axis - second[index]));

export function safeIdleWork(pose) {
  return pose?.inWorld && pose.dimension === 'minecraft:overworld' && pose.onGround && !pose.dead
    && !pose.screen && !pose.inWater && !pose.onFire && !pose.sleeping && pose.health >= 14 && pose.food >= 8
    && pose.timeOfDay >= 0 && pose.timeOfDay % 24_000 < 11_500
    && Number.isFinite(pose.gameTime) && !pose.threats?.some(threat => threat.distance <= 10);
}

/** One job inside a known work area. The caller owns the main task and its deadline. */
export async function doIdleWork(action, pose, { anchor, due, tried, leash = 3 }) {
  if (!safeIdleWork(pose) || range(coords(pose), anchor) > leash || due - pose.gameTime < 12) return;
  const dog = action.idleCompanion?.();
  let companion;
  if (dog) {
    const nearby = await action('get_entities', { type: dogType, radius: 8 });
    companion = nearby?.entities?.find(entity => entity.uuid === dog && entity.health > 8
      && !entity.recentlyHurt && Array.isArray(entity.pos) && range(entity.pos, anchor) <= 5);
    if (!companion) return;
  }
  const origin = coords(pose).map(Math.floor);
  const area = await action('get_blocks', { center: origin, size: [9, 7, 9], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return;
  const viable = tile => {
    const point = tile.map((value, axis) => value + (axis === 1 ? 0 : 0.5));
    return tile[1] === origin[1] && range(point, anchor) <= leash
      && (!companion || range(point, companion.pos) <= 5)
      && String(dryWaypoint(area.cells, origin, [], undefined, 'surface', new Set(), undefined, [tile],
        { searchSteps: 3 })) === String(tile);
  };
  const drops = await action('get_entities', { type: 'item', radius: leash + 1 });
  for (const item of drops?.entities ?? []) {
    if (!item.pos || !useful.test(item.item?.id ?? '') || tried.has(item.id)
        || !viable(item.pos.map(Math.floor))) continue;
    const fresh = await action('observe');
    if (!safeIdleWork(fresh) || fresh.gameTime + 18 >= due) return;
    tried.add(item.id);
    const before = await action('get_inventory');
    const moved = await action('go_to', { pos: item.pos.map(Math.floor), stopDistance: 0.35, maxTicks: 18 });
    const after = await action('get_inventory');
    const count = stock => stock?.slots?.filter(stack => stack.id === item.item.id)
      .reduce((total, stack) => total + stack.count, 0) ?? 0;
    return { job: 'gather', arrived: moved?.arrived === true, item: item.item.id, gathered: Math.max(0, count(after) - count(before)) };
  }
  const tree = area.cells.find(({ x, y, z, b }) => naturalLog.test(b)
    && !tried.has(String([x, y, z]))
    && range([x + 0.5, y + 0.5, z + 0.5], [pose.position.x, pose.position.y + 1.62, pose.position.z]) <= 3.2
    && area.cells.some(leaf => leaf.b.endsWith('_leaves') && Math.abs(leaf.x - x) <= 1
      && Math.abs(leaf.z - z) <= 1 && leaf.y > y && leaf.y <= y + 3));
  if (tree) {
    const tile = [tree.x, tree.y, tree.z];
    const fresh = await action('observe');
    if (!safeIdleWork(fresh) || fresh.gameTime + 70 >= due) return;
    tried.add(String(tile));
    await action('look', { at: tile });
    const aimed = await action('observe');
    if (safeIdleWork(aimed) && aimed.gameTime + 60 < due && String(aimed.crosshair?.pos) === String(tile)) {
      const broken = await action('break_block', { pos: tile, maxTicks: 60 });
      return { job: 'gather-wood', block: tree.b, broken: broken?.broken === true };
    }
  }
  const [x, y, z] = origin;
  const alternatives = [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]];
  tried.add(String(origin));
  const tile = alternatives.find(candidate => !tried.has(String(candidate)) && viable(candidate));
  if (tile) {
    const fresh = await action('observe');
    if (!safeIdleWork(fresh) || fresh.gameTime + 15 >= due) return;
    tried.add(String(tile));
    const moved = await action('go_to', { pos: tile, stopDistance: 0.4, maxTicks: 15 });
    return { job: 'scout', arrived: moved?.arrived === true };
  }
  if (!tried.has('look')) {
    tried.add('look');
    await action('look', { yaw: (pose.yaw ?? 0) + 55 });
    return { job: 'survey' };
  }
}

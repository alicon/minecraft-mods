import { hold } from './expedition-home.mjs';
import { dryWaypoint, hasDrySupport, pickupNeighbors } from './expedition-navigation.mjs';

// lVKhev: collect loose sticks for tools and torches during safe waits.
const useful = /^minecraft:(?:[a-z_]+_(?:log|sapling)|stick|apple|wheat_seeds|coal|cobblestone|raw_iron|poppy|dandelion|cornflower|azure_bluet|oxeye_daisy|[a-z]+_tulip)$/;
const naturalLog = /^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|pale_oak|mangrove|cherry)_log$/;
const dogType = 'mushroom_yorkie:mushroom_yorkie';
const coords = ({ position }) => [position.x, position.y, position.z];
const range = (first, second) => Math.hypot(...first.map((axis, index) => axis - second[index]));
const tileCenter = ([x, y, z]) => [x + 0.5, y, z + 0.5];
const adjacentStop = 0.3;
const pickupTicks = 18;

// AgC1wm: a window stops the crosshair, but we can still see outside.
const isWindow = block => /^minecraft:(?:[a-z_]+_stained_)?glass(?:_pane)?$/.test(block);
const blocksView = crosshair => crosshair?.type === 'block' && !isWindow(crosshair.block);

// qcLmKM: the crosshair can miss through a narrow gap in the leaves.
// Check the clearest sector at eye level first, then trust the camera.
function surveyHeadings(pose, cells) {
  const step = 55;
  const turns = Array.from({ length: 6 }, (_, i) => (pose.yaw ?? 0) + (i + 1) * step);
  if (!cells) return turns;
  const { x, y, z } = pose.position;
  const obstacles = cells.filter(cell => cell.y === Math.floor(y) + 1 && !isWindow(cell.b))
    .map(cell => Math.atan2(x - cell.x - 0.5, cell.z + 0.5 - z));
  const edge = Math.cos(step * Math.PI / 360);
  const coverage = yaw => obstacles.filter(angle => Math.cos(angle - yaw * Math.PI / 180) >= edge).length;
  return turns.sort((a, b) => coverage(a) - coverage(b));
}

export function safeIdleWork(pose) {
  return pose?.inWorld && pose.dimension === 'minecraft:overworld' && pose.onGround && !pose.dead
    && !pose.screen && !pose.inWater && !pose.onFire && !pose.sleeping && pose.health >= 14 && pose.food >= 8
    && pose.timeOfDay >= 0 && pose.timeOfDay % 24_000 < 11_500
    && Number.isFinite(pose.gameTime) && pose.position && coords(pose).every(Number.isFinite)
    && Array.isArray(pose.threats) && !pose.threats.some(threat => threat.distance <= 10);
}

async function plantSapling(action, soil, sapling, due) {
  if (!safeIdleWork(await action('observe'))) return;
  if (!await hold(action, sapling.id, { allowConsumed: true })) return;
  const fresh = await action('observe');
  if (!safeIdleWork(fresh) || fresh.gameTime + 30 >= due) return;
  const pos = [soil.x, soil.y + 1, soil.z];
  const result = await action('place_block', { pos });
  return { job: 'plant-sapling', block: sapling.id, planted: result?.blockAtPos === sapling.id };
}

/** One job inside a known work area. The caller owns the main task and its deadline. */
export async function doIdleWork(action, pose, { activity, anchor, due, tried, leash = 3,
  lookOnly = false, surveyFirst = false, gatherSupplies = true }) {
  if (!safeIdleWork(pose) || range(coords(pose), anchor) > (lookOnly ? Math.max(leash, 0.35) : leash) || due - pose.gameTime < 12) return;
  const lookAround = async cells => {
    // drMdJj: a clear view from the previous stance doesn't help when we stop facing a wall.
    const stance = `look:${coords(pose).map(Math.floor)}`;
    const obstructed = blocksView(pose.crosshair);
    if (tried.has('look') && (!obstructed || tried.has(stance))) return;
    tried.add(stance);
    tried.add('look');
    const yaw = pose.yaw ?? 0;
    // aKFdfA: survey a blocked view at scouting pitch so every turn doesn't stare at the ground.
    const pitch = obstructed ? 4 : pose.pitch;
    // 8hlcjM: when waiting against an obstruction, look for a clear view from the same spot.
    for (const heading of surveyHeadings(pose, obstructed && cells)) {
      await action('look', { yaw: heading, pitch });
      if (!['miss', 'block'].includes(pose.crosshair?.type)) break;
      const facing = await action('observe');
      if (!safeIdleWork(facing) || facing.gameTime + 12 >= due || !blocksView(facing.crosshair)) break;
      // IwrBHc: keep the clear view when a waiting survey ends facing a block.
      if (!obstructed) {
        await action('look', { yaw });
        break;
      }
    }
    return { job: 'survey' };
  };
  if (lookOnly) return lookAround();
  if (!gatherSupplies && tried.has('area-clear')) return lookAround();
  const dog = action.idleCompanion?.();
  let companion;
  if (dog) {
    const nearby = await action('get_entities', { type: dogType, radius: 8 });
    companion = nearby?.entities?.find(entity => entity.uuid === dog && entity.health > 8
      && !entity.recentlyHurt && Array.isArray(entity.pos) && range(entity.pos, anchor) <= 5);
    if (!companion) return;
  }
  const origin = coords(pose).map(Math.floor);
  // Nb5aEj: keep the footing scan and include three layers of canopy above reachable logs.
  const [x, y, z] = origin;
  const area = await action('get_blocks', { center: [x, y + 2, z], size: [9, 11, 9], format: 'json' });
  if (!area?.cells || area.stats?.unloadedChunks) return;
  const direct = (cells, from, to, maxDrop = 1) => String(dryWaypoint(cells, from, [], undefined, 'surface',
    new Set(), undefined, [to], { searchSteps: 3, maxDrop })) === String(to);
  const inBounds = tile => {
    const point = tileCenter(tile);
    return range(point, anchor) <= leash && (!companion || range(point, companion.pos) <= 5);
  };
  // onj3Fb: take a one-block step for a pickup when the dry walk works both ways.
  const viable = (tile, cells = area.cells, from = origin) => Math.abs(tile[1] - from[1]) <= 1 && inBounds(tile)
    && direct(cells, from, tile) && (tile[1] === from[1] || direct(cells, tile, from));
  const drops = gatherSupplies && await action('get_entities', { type: 'item', radius: Math.min(6, Math.ceil(leash + 1)) });
  const wanted = (drops?.entities ?? []).filter(item => Array.isArray(item.pos) && useful.test(item.item?.id ?? ''));
  const stock = wanted.length ? await action('get_inventory') : null;
  const wood = stock?.slots?.filter(item => /_(?:log|planks)$/.test(item.id))
    .reduce((sum, item) => sum + item.count, 0) ?? 0;
  const need = item => {
    const id = item.item.id;
    if (pose.food < 14 && id === 'minecraft:apple') return 0;
    if (wood < 12 && id.endsWith('_log')) return 0;
    return 1;
  };
  wanted.sort((first, second) => need(first) - need(second)
    || range(first.pos, coords(pose)) - range(second.pos, coords(pose)));
  for (const item of wanted) {
    if (tried.has(item.id)) continue;
    const drop = item.pos.map(Math.floor);
    const [x, y, z] = drop;
    // rfrYDZ: A drop across the camp boundary can still be picked up from within it.
    const nearby = pickupNeighbors(drop, item.pos, adjacentStop)
      .sort((a, b) => range(tileCenter(a), item.pos) - range(tileCenter(b), item.pos));
    // y4N8B8: try the same dry turn for every pickup stance, including those beside the drop.
    const stances = [drop, ...nearby];
    let stance = stances.find(tile => viable(tile));
    let corner;
    if (!stance) {
      for (const tile of stances) {
        const [tx, , tz] = tile;
        if (tx === origin[0] || tz === origin[2] || !inBounds(tile)) continue;
        corner = [[tx, origin[1], origin[2]], [origin[0], origin[1], tz]].find(turn => inBounds(turn)
          && direct(area.cells, origin, turn, 0) && viable(tile, area.cells, turn));
        if (corner) {
          stance = tile;
          break;
        }
      }
    }
    if (!stance) continue;
    const fresh = await action('observe');
    if (!safeIdleWork(fresh) || fresh.gameTime + pickupTicks * (corner ? 2 : 1) >= due) return;
    tried.add(item.id);
    const before = await action('get_inventory');
    if (corner) {
      const step = await action('go_to', { pos: corner, stopDistance: adjacentStop, maxTicks: pickupTicks });
      if (!step?.arrived) return;
      const here = await action('observe');
      if (!safeIdleWork(here) || here.gameTime + pickupTicks >= due
          || String(coords(here).map(Math.floor)) !== String(corner)) return;
    }
    // rAlSVd: For a pickup from an adjacent tile, stop as close to its center as the bridge allows.
    const moved = await action('go_to', { pos: stance, stopDistance: stance === drop ? 0.35 : adjacentStop, maxTicks: pickupTicks });
    const after = await action('get_inventory');
    const count = stock => stock?.slots?.filter(stack => stack.id === item.item.id)
      .reduce((total, stack) => total + stack.count, 0) ?? 0;
    const gathered = Math.max(0, count(after) - count(before));
    // 2zCkPP: allow one fresh approach if the unfinished walk gained a block toward the drop.
    const retry = `retry:${item.id}`;
    if (!gathered && moved?.arrived === false && Array.isArray(moved.position) && !tried.has(retry)
        && range(moved.position, item.pos) + 1 <= range(coords(fresh), item.pos)) {
      tried.add(retry);
      tried.delete(item.id);
    }
    return { job: 'gather', arrived: moved?.arrived === true, item: item.item.id, gathered };
  }
  // 9JGbCu: a watcher can ask us to look first. Resume unfinished work after that look.
  if (surveyFirst && !tried.has('look')) return lookAround(area.cells);
  const eyeDistance = ({ x, y, z }) => range([x + 0.5, y + 0.5, z + 0.5],
    [pose.position.x, pose.position.y + 1.62, pose.position.z]);
  // iTfLsi: use Survival block reach for both logs and grass. The drop still needs a dry route.
  const inReach = (x, y, z) => eyeDistance({ x, y, z }) <= 4.5;
  const tree = gatherSupplies && pose.gameTime + 70 < due && area.cells.find(log => {
    const { x, y, z, b } = log;
    if (!naturalLog.test(b) || tried.has(String([x, y, z]))
        || !inReach(x, y, z)) return false;
    // ls4shL: a mushroom on a fallen trunk marks the whole continuous row as natural timber.
    const natural = area.cells.some(c => {
      if (c.b.endsWith('_leaves')) return Math.abs(c.x - x) <= 1 && Math.abs(c.z - z) <= 1
        && c.y > y && c.y <= y + 3;
      if (c.y !== y + 1 || (c.x !== x && c.z !== z) || !/^minecraft:(red|brown)_mushroom$/.test(c.b)) return false;
      const dx = Math.sign(c.x - x), dz = Math.sign(c.z - z);
      for (let i = 1; i <= Math.abs(c.x - x) + Math.abs(c.z - z); i++) {
        if (!area.cells.some(t => t.b === b && t.y === y && t.x === x + i * dx && t.z === z + i * dz)) return false;
      }
      return true;
    });
    if (!natural) return false;

    // ijfNB1: Only chop during a wait when the drop can land on reachable footing.
    const [startX, footY, startZ] = origin;
    if (y < footY || area.cells.some(cell => cell.x === x && cell.z === z && cell.y >= footY + 2 && cell.y < y)) {
      return false;
    }
    const landing = [x, footY, z];
    if ((x === startX && z === startZ) || viable(landing, area.cells.filter(cell => cell !== log))) return true;
    // gCZPSI: a supported drop can be collected beside a trunk even when the next log blocks headroom.
    return y === footY && area.cells.some(c => c.x === x && c.z === z && c.y === y - 1 && hasDrySupport(c.b))
      && pickupNeighbors(landing, tileCenter(landing), adjacentStop).some(tile => viable(tile));
  });
  if (tree) {
    const tile = [tree.x, tree.y, tree.z];
    const fresh = await action('observe');
    if (!safeIdleWork(fresh)) return;
    tried.add(String(tile));
    await action('look', { at: tile });
    const aimed = await action('observe');
    if (safeIdleWork(aimed) && aimed.gameTime + 60 < due && String(aimed.crosshair?.pos) === String(tile)) {
      const broken = await action('break_block', { pos: tile, maxTicks: 60 });
      return { job: 'gather-wood', block: tree.b, broken: broken?.broken === true };
    }
  }
  // n9KANp: clear adjacent grass before sleep so it won't intercept feeding or calling Mushroom.
  if (activity === 'before-bed' && !dog && pose.gameTime + 30 < due) {
    // yefqaK: the wake-up area includes both halves of the bed as well as the player's stance.
    const bedside = [origin];
    for (const { x, y, z, b } of area.cells) {
      if (/^minecraft:\w+_bed$/.test(b) && range(tileCenter([x, y, z]), anchor) <= 1) bedside.push([x, y, z]);
    }
    // 0VaiJi: grass on a step beside the bed can block the first look at Mushroom at eye level.
    // HtPCO2: clear nearer grass first so it cannot block the next bedside target.
    const grass = area.cells.filter(({ x, y, z, b }) => /^minecraft:(?:short_grass|tall_grass|fern|large_fern)$/.test(b)
      // qnxvQu: use full Survival block reach for grass. The crosshair confirms a clear hit.
      && inReach(x, y, z) && bedside.some(([bx, by, bz]) => y >= by && y <= by + 1
        && Math.abs(x - bx) <= 1 && Math.abs(z - bz) <= 1)
      && range(tileCenter([x, y, z]), anchor) <= leash && !tried.has(String([x, y, z])))
      .sort((a, b) => eyeDistance(a) - eyeDistance(b))[0];
    if (grass) return clearGrass(grass);
    async function clearGrass(grass) {
      const tile = [grass.x, grass.y, grass.z];
      tried.add(String(tile));
      await action('look', { at: tile });
      const aimed = await action('observe');
      if (!safeIdleWork(aimed)) return;
      const hit = aimed.crosshair;
      const broken = aimed.gameTime + 8 < due && hit?.block === grass.b && String(hit.pos) === String(tile)
        && await action('break_block', { pos: tile, maxTicks: 8 });
      await action('look', { yaw: pose.yaw, pitch: pose.pitch });
      return { job: 'clear-grass', block: grass.b, broken: broken?.broken === true };
    }
    // eitNrd: give the next visit a source of wood. Keep the tree off both the bed and our stance.
    if (bedside.length >= 3 && !tried.has('sapling') && pose.gameTime + 200 < due) {
      // AnBKg4: keep replanting on separate open sites while we have spare saplings.
      const clearOf = bedside.concat(area.cells.filter(cell => cell.b.endsWith('_sapling'))
        .map(({ x, y, z }) => [x, y, z]));
      // KZK0Qo: plant on reachable ground up to one step above or below our feet.
      const sites = area.cells.filter(({ x, y, z, b }) => Math.abs(y + 1 - origin[1]) <= 1
        && /^minecraft:(?:grass_block|dirt|podzol)$/.test(b) && inBounds([x, y + 1, z])
        && eyeDistance({ x, y, z }) <= 4.5
        && !tried.has(String([x, y + 1, z]))
        && clearOf.every(([bx, , bz]) => Math.hypot(x - bx, z - bz) >= 3))
        .map(soil => ({ soil, above: area.cells.filter(c => c.x === soil.x && c.z === soil.z && c.y > soil.y) }));
      // NBuMOl: prefer bare soil. With a spare sapling, clear a single tuft and resurvey before planting.
      const site = sites.find(s => !s.above.length) ?? sites.find(({ soil, above }) =>
        above.length === 1 && above[0].y === soil.y + 1 && /^minecraft:(?:short_grass|fern)$/.test(above[0].b));
      if (site) {
        const { soil, above: [cover] } = site;
        const supply = stock ?? await action('get_inventory');
        // Only trees that can grow from a single sapling.
        const sapling = supply?.slots?.find(stack => /^minecraft:(?:oak|spruce|birch|jungle|acacia|cherry)_sapling$/.test(stack.id));
        if (sapling && cover) {
          const cleared = await clearGrass(cover);
          if (cleared?.broken) tried.delete(String([cover.x, cover.y, cover.z]));
          return cleared;
        }
        tried.add(String([soil.x, soil.y + 1, soil.z]));
        const job = sapling && await plantSapling(action, soil, sapling, due);
        // 0bstBl: a failed placement rules out this site only. Try different soil next pulse.
        if (job) return job;
        tried.add('sapling');
      }
    }
  }
  if (!gatherSupplies) tried.add('area-clear');
  // WSjEbF: During a wait, walk only for a specific errand. Survey from here otherwise.
  return lookAround(area.cells);
}

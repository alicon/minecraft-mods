// One one-block movement transition over observed, loaded terrain.
const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const CLEAR = /^minecraft:(?:air|cave_air|void_air|short_grass|dead_bush|fern)$/;
const SOIL = /^minecraft:(?:grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|sand|red_sand|gravel|clay|snow_block)$/;
const ROCK = /^minecraft:(?:stone|deepslate|andesite|diorite|granite|tuff|calcite|terracotta|sandstone|red_sandstone|end_stone)$/;
const WOOD = /^minecraft:(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_(?:log|wood)$/;
const FOOTING = /^minecraft:(?:cobblestone|cobbled_deepslate|(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak)_planks|netherrack)$/;
const HAZARD = /^minecraft:(?:water|lava|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass|soul_fire|fire|magma_block|powder_snow|cactus|sweet_berry_bush|pointed_dripstone)$/;
const FALLING = /^minecraft:(?:sand|red_sand|gravel|suspicious_sand|suspicious_gravel|\w+_concrete_powder)$/;

const open = block => block === undefined || CLEAR.test(block);
const ground = block => SOIL.test(block) || ROCK.test(block) || WOOD.test(block) || FOOTING.test(block);
const walkDistance = (a, b) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * 1.8, a[2] - b[2]);

export function terrainSupplies(slots) {
  const useable = slot => slot.count > 0 && (!slot.maxDamage || slot.maxDamage - (slot.damage ?? 0) > 1);
  const pick = slots.some(slot => slot.id.endsWith('_pickaxe') && useable(slot));
  const material = slots.find(slot => slot.count > 0
    && /^minecraft:(?:cobblestone|cobbled_deepslate|dirt|coarse_dirt|netherrack)$/.test(slot.id))?.id;
  return { pick, material };
}

export function terrainStep(cells, from, target, { pick, material, rejected = new Set(), protect = new Set(), dog } = {}) {
  const grid = new Map(cells.map(cell => [String([cell.x, cell.y, cell.z]), cell.b]));
  const at = (x, y, z) => grid.get(String([x, y, z]));
  const [x, y, z] = from;
  if (!ground(at(x, y - 1, z)) || HAZARD.test(at(x, y - 1, z))) return null;
  const edits = [];
  const dogTile = dog?.map(Math.floor);
  const touchingDog = point => dogTile?.[0] === point[0] && dogTile[2] === point[2]
    && Math.abs(dogTile[1] - point[1]) <= 1;
  const canEdit = point => !protect.has(String(point)) && !touchingDog(point);
  const canCut = (bx, by, bz) => {
    const block = at(bx, by, bz);
    if (!canEdit([bx, by, bz]) || !(SOIL.test(block) || WOOD.test(block) || pick && ROCK.test(block))) return false;
    if ([1, 2].some(height => FALLING.test(at(bx, by + height, bz)))) return false;
    return [[0, 0], ...CARDINAL].every(([dx, dz]) =>
      ![-1, 0, 1].some(dy => HAZARD.test(at(bx + dx, by + dy, bz + dz))));
  };
  const naturalOut = (tx, ty, tz, support) => CARDINAL.some(([dx, dz]) => {
    if (tx + dx === x && tz + dz === z) return false;
    return [0, -1, 1].some(dy => ground(at(tx + dx, ty + dy - 1, tz + dz))
      && open(at(tx + dx, ty + dy, tz + dz)) && open(at(tx + dx, ty + dy + 1, tz + dz)));
  }) || support;
  for (const [dx, dz] of CARDINAL) {
    const tx = x + dx;
    const tz = z + dz;
    for (const dy of [1, -1, 0]) {
      const ty = y + dy;
      const landing = [tx, ty, tz];
      if (rejected.has(String(landing))) continue;
      const foot = [tx, ty - 1, tz];
      const support = at(...foot);
      if (HAZARD.test(support) || HAZARD.test(at(tx, ty, tz)) || HAZARD.test(at(tx, ty + 1, tz))) continue;
      const place = !ground(support) && open(support) && material && canEdit(foot)
        && ground(at(tx, ty - 2, tz)) ? foot : undefined;
      if (!ground(support) && !place) continue;
      if (place && FALLING.test(at(tx, ty - 2, tz))) continue;
      const clearance = dy < 0 ? [ty + 2, ty + 1, ty] : [ty + 1, ty];
      const cut = clearance.filter(by => !open(at(tx, by, tz))).map(by => [tx, by, tz]);
      if (dy > 0 && !open(at(x, y + 2, z))) cut.push([x, y + 2, z]);
      if (cut.length > 3 || cut.some(block => !canCut(...block))) continue;
      const beyond = naturalOut(...landing,
        dy > 0 && ground(at(tx + dx, ty, tz + dz)) && open(at(tx + dx, ty + 1, tz + dz))
        && open(at(tx + dx, ty + 2, tz + dz)));
      if (!target && !beyond) continue;
      if (!target && !dy && !cut.length && !place) continue;
      const gain = target ? walkDistance(from, target) - walkDistance(landing, target) : 1;
      // A small sidestep can expose the next riser. Do not march sideways into another dead end.
      if (gain < 0.2 && !(beyond && !cut.length && !place && gain >= -0.45)) continue;
      const score = gain + (beyond ? 0.3 : 0) - cut.length * 0.24 - (place ? 0.42 : 0);
      edits.push({ landing, cut, place, material, score });
    }
  }
  return edits.sort((a, b) => b.score - a.score)[0] ?? null;
}

export function blockedTravel(result, from, to) {
  if (result?.arrived !== false || !Array.isArray(result.position) || !from || !to) return false;
  if (!/blocked by|stuck|drop of more than|timed out|no path/i.test(result.reason ?? '')) return false;
  const advanced = Math.hypot(...result.position.map((axis, i) => axis - from[i]));
  const stationary = advanced < 0.65 || result.ticks >= 40 && /^stuck\b/i.test(result.reason);
  return stationary && walkDistance(result.position, to) >= 0.9;
}

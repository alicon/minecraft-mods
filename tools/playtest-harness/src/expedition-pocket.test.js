const assert = require('node:assert/strict');
const test = require('node:test');

test('tc7x4V: cut a safe stair before repeating the only walk in a stone pocket', async () => {
  const { stepOut } = await import('./expedition-home.mjs');
  const here = [295, 10, -243], back = [294, 10, -243], up = [296, 11, -243];
  const rock = (x, y, b = 'stone') => ({ x, y, z: -243, b: 'minecraft:' + b });
  const pick = { slot: 0, id: 'minecraft:wooden_pickaxe', count: 1, maxDamage: 59, damage: 35 };
  async function scout(hazard) {
    const cells = [rock(294, 9), rock(295, 9), rock(296, 10), rock(296, 11), rock(296, 12)];
    if (hazard) cells.push(rock(296, 13, hazard));
    const cuts = [];
    let at = here, looked;
    const observe = () => ({ inWorld: true, onGround: true, health: 13, food: 17, threats: [],
      position: { x: at[0] + .5, y: at[1], z: at[2] + .5 },
      crosshair: looked && { pos: looked, block: 'minecraft:stone' } });
    const action = async (name, args) => {
      switch (name) {
        case 'observe': return observe();
        case 'get_blocks': return { cells };
        case 'get_entities': return { entities: [] };
        case 'get_inventory': return { slots: [pick], mainHand: pick, selectedSlot: 0 };
        case 'select_slot': return { mainHand: pick };
        case 'look': looked = args.at; return {};
        case 'break_block': cuts.push(args.pos); return { broken: true };
        case 'go_to': at = args.pos; return { arrived: true, position: at };
        default: assert.fail(name);
      }
    };
    await stepOut(action, observe(), [here, back, here, back, here], undefined, 'grass',
      new Set(), undefined, undefined, 90, { rejectedClimbs: new Set(), preferPasture: true });
    return { at, cuts };
  }
  assert.deepEqual(await scout(), { at: up, cuts: [up, [296, 12, -243]] });
  for (const hazard of ['lava', 'water', 'gravel']) assert.deepEqual((await scout(hazard)).cuts, []);
});

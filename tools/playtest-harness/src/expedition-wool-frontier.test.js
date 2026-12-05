const assert = require('node:assert/strict');
const test = require('node:test');

async function runWoolStall(landing) {
  const { gatherWool } = await import('./expedition-home.mjs');
  const cells = [[0, 0], [0, 1], [0, 2], [1, 0], [1, -1], [1, -2], [1, -3]]
    .map(([x, z]) => ({ x, y: 63, z, b: 'minecraft:grass_block' }));
  let position = [0, 64, 0];
  const moves = [];
  const endOfObservation = new Error('End after recording the frontier attempt');
  const messages = [];
  const action = async (name, args) => {
    switch (name) {
      case 'get_inventory':
        if (moves.length === 2 && landing !== 'supported') throw endOfObservation;
        return { slots: position[2] === -2 ? [{ id: 'minecraft:white_wool', count: 3 }] : [] };
      case 'observe':
        return { inWorld: true, onGround: position[0] !== 1 || landing !== 'airborne', inWater: false, health: 20, food: 20,
          position: { x: position[0] + 0.5, y: position[1], z: position[2] + 0.5 } };
      case 'get_entities':
        return { entities: [{ id: 1, type: 'minecraft:sheep', distance: 40, pos: [0, 64, 40] }] };
      case 'get_blocks':
        return { cells: position[0] === 1 && landing === 'unsupported' ? [] : cells,
          stats: { unloadedChunks: 0 } };
      case 'go_to':
        moves.push(args.pos);
        if (args.pos[0] === 1) position = args.pos;
        return { arrived: args.pos[0] === 1, position: [position[0] + 0.5, position[1], position[2] + 0.5] };
      default:
        assert.fail(name);
    }
  };

  const result = gatherWool(action, async () => false, undefined, undefined,
    message => messages.push(message));
  if (landing === 'supported') assert.equal(await result, 'white');
  else await assert.rejects(result, error => error === endOfObservation);
  assert.deepEqual(moves, landing === 'supported'
    ? [[0, 64, 2], [1, 64, 0], [1, 64, -1], [1, 64, -2]]
    : [[0, 64, 2], [1, 64, 0]]);
  return messages;
}

test('a grounded wool stall takes a supported turn away from the unreachable flock', async () => {
  const messages = await runWoolStall('supported');
  assert.ok(messages.some(message => message.includes('verified new grounded terrain at 1,64,0')));
  assert.ok(messages.some(message => message.includes('verified new grounded terrain at 1,64,-2')));
});

test('reported arrival in the air never verifies grounded frontier progress', async () => {
  const messages = await runWoolStall('airborne');
  assert.ok(messages.some(message => message.includes('onGround=false')));
  assert.ok(messages.every(message => !message.includes('verified new grounded terrain')));
});

test('ground contact without a fresh dry support scan never verifies frontier progress', async () => {
  const messages = await runWoolStall('unsupported');
  assert.ok(messages.some(message => message.includes('no verified dry support')));
  assert.ok(messages.every(message => !message.includes('verified new grounded terrain')));
});

test('fresh terrain beyond a known junction can use it until its waypoint allowance is exhausted', async () => {
  const { dryWaypoint } = await import('./expedition-navigation.mjs');
  const cells = [[0, 0], [0, 1], [-1, 0], [-1, -1], [-1, -2]]
    .map(([x, z]) => ({ x, y: 63, z, b: 'minecraft:grass_block' }));
  const visited = new Set(['0,64,0', '0,64,1', '-1,64,0']);
  const exhausted = new Set();
  const groundedFrontier = { visited, canTry: tile => !exhausted.has(String(tile)) };
  const plan = () => dryWaypoint(cells, [0, 64, 0], [], undefined, 'surface',
    new Set(), undefined, undefined, { groundedFrontier });
  assert.deepEqual(plan(), [-1, 64, 0]);
  exhausted.add('-1,64,0');
  assert.equal(plan(), null);
});

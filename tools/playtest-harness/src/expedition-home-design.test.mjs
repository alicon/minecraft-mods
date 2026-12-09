import assert from 'node:assert/strict';
import test from 'node:test';
import {
  finishExpeditionHome, inspectHomeDesign, validateHomeDesign,
} from './expedition-home-design.mjs';
import { latestDebugMessages } from './expedition-chat-debug.mjs';
import { parseCampaignAdvice } from './expedition-coach.mjs';

const site = { door: [0, 79, 0], inside: [0, 79, 1] };
const pose = {
  inWorld: true, position: { x: 0.5, y: 79, z: 1.5 }, dimension: 'minecraft:overworld',
  health: 20, onGround: true,
};
const id = material => 'minecraft:' + material;

function world() {
  const blocks = new Map([
    ['0,79,0', id('oak_door')], ['0,80,0', id('oak_door')],
    ['0,78,0', id('dirt')], ['0,78,1', id('oak_planks')],
    ['0,81,1', id('netherrack')], ['0,81,0', id('netherrack')],
    ['1,81,0', id('netherrack')], ['1,81,1', id('netherrack')],
    ['1,79,0', id('netherrack')], ['1,80,0', id('netherrack')],
    ['1,78,1', id('grass_block')], ['1,77,1', id('dirt')],
    ['-1,78,-1', id('dirt')], ['1,81,3', id('netherrack')],
    ['1,78,3', id('oak_planks')],
  ]);
  const stock = { slots: ['oak_planks', 'glass', 'netherrack', 'dirt', 'torch', 'poppy'].map(
    (item, slot) => ({ id: id(item), slot, count: 1 }),
  ) };
  const cells = () => [...blocks].map(([pos, b]) => {
    const [x, y, z] = pos.split(',').map(Number);
    return { x, y, z, b };
  });
  return { blocks, stock, cells };
}

const design = placements => ({
  name: 'A window over the garden', intent: 'Bring in the afternoon light.',
  direction: 'Follow the roofline with a small sheltered entry when more timber is ready.', placements,
});
const choice = (id, material) => ({ id, material: 'minecraft:' + material });

test('one site supports distinct designs without spending the same materials twice', () => {
  const { cells, stock } = world();
  const survey = inspectHomeDesign({ cells: cells() }, site, stock, pose);
  const porch = inspectHomeDesign({ cells: cells() }, site, stock,
    { ...pose, position: { x: 0.5, y: 79, z: -0.5 } });
  const first = validateHomeDesign(design([choice('eave@0,81,-1', 'oak_planks'), choice('plant@-1,79,-1', 'poppy')]), porch);
  const second = validateHomeDesign(design([
    choice('window@1,80,0', 'glass'), choice('floor@1,78,1', 'oak_planks'),
    choice('light@1,79,3', 'torch'),
  ]), survey);
  assert.deepEqual(first.placements.map(block => block.category), ['eave', 'plant']);
  assert.deepEqual(second.placements.map(block => block.category), ['window', 'floor', 'light']);
  assert.throws(() => validateHomeDesign(design([
    choice('eave@0,81,-1', 'oak_planks'), choice('eave@1,81,-1', 'oak_planks'),
  ]), porch), /unavailable/);
  assert.throws(() => validateHomeDesign(design([choice('window@0,80,0', 'glass')]), survey), /unavailable/);
});

test('a failed window placement restores the wall and earns zero verified placements', async () => {
  const { blocks, cells, stock } = world();
  let hand;
  const action = async (name, args) => {
    if (name === 'observe') return pose;
    if (name === 'get_inventory') return stock;
    if (name === 'get_blocks') {
      return { cells: args.size[0] > 1 ? cells() : cells().filter(({ x, y, z }) => [x, y, z].join() === args.center.join()) };
    }
    if (name === 'select_slot') {
      hand = stock.slots[args.slot];
      return { mainHand: hand };
    }
    if (name === 'break_block') return { broken: blocks.delete(args.pos.join()) };
    if (name === 'place_block') {
      if (hand.id === id('glass')) return { success: false };
      blocks.set(args.pos.join(), hand.id);
      return { success: true };
    }
    assert.fail(name);
  };
  const result = await finishExpeditionHome(action, site, '', {
    design: async () => design([choice('window@1,80,0', 'glass')]),
  });
  assert.equal(blocks.get('1,80,0'), id('netherrack'));
  assert.equal(blocks.get('0,79,0'), id('oak_door'));
  assert.equal(result.status, 'placement failed');
  assert.deepEqual(result.placed, []);
});

test('player dialogue is opt-in and the debug chat renders it as avatar speech', () => {
  const line = 'I built one door and immediately got promoted to facilities.';
  const answer = JSON.stringify({ goal: 'continue', reason: 'Wait for daylight.', say: line });
  assert.throws(() => parseCampaignAdvice(answer), /Invalid/);
  const voice = parseCampaignAdvice(answer, undefined, undefined, { avatarVoice: true });
  const now = Date.now();
  const log = [`[${new Date(now).toISOString()}] Avatar | ${voice.say}`];
  assert.deepEqual(latestDebugMessages(log, [], now), [['Avatar', '[Avatar] ' + line]]);
});

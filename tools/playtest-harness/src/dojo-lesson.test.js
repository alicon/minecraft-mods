const test = require('node:test');
const assert = require('node:assert/strict');

test('a temporary missing pose does not discard a native movement attempt', async () => {
  const { PRODUCTION_LESSON, lessonTry } = await import('./dojo-lesson.mjs');
  let acted = false;
  let observations = 0;
  const arena = { drill: 'regroup', level: 1, max_ticks: 60, target: [2, 0, 0], origin: 'assisted' };
  const result = await lessonTry(async name => {
    if (name === 'observe') {
      return ++observations === 1 ? null : { position: { x: 0, y: 0, z: 0 } };
    }
    if (name === 'go_to') acted = true;
  }, arena, PRODUCTION_LESSON, {
    say: async () => {},
    readState: async () => ({ completed: acted, dead: false, required: 1, progress: Number(acted), ticks: 10, health: 20 }),
  });
  assert.equal(observations, 2);
  assert.equal(result.completed, true);
});

test('clutch rewards a real landing and retained health, never a healthy timeout on the ledge', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const arena = { drill:'clutch', level:5, max_ticks:650, drop:60, origin:'assisted' };
  for (const [landed, health, score] of [[true,20,100],[true,12,80],[false,20,0],[false,0,0]]) {
    const result = await lessonTry(async () => {}, arena, {}, {
      say: async () => {},
      readState: async () => ({ landed, completed:landed && health === 20, health, dead:health === 0,
        required:1, progress:Number(landed && health === 20), ticks:650 }),
    });
    assert.equal(result.score, score);
    assert.equal(result.drop, 60);
  }
});

test('one-block mines only the regenerating origin and scores unique native pickups until a fall', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const arena = { drill:'one-block', level:2, max_ticks:650, target:[5,278,-2], origin:'assisted' };
  for (const fell of [false,true]) {
    const breaks = [];
    const result = await lessonTry(async (name, args) => {
      if (name === 'observe') return {position:{x:5.5,y:279,z:-1.5}};
      if (name === 'break_block') breaks.push(args.pos);
    }, arena, { mineTicks:72 }, {
      say: async () => {},
      readState: async () => ({ completed:false, health:20, required:4, progress:2, dead:false,
        fell:fell && breaks.length > 0, ticks:breaks.length ? 650 : 0 }),
    });
    assert.deepEqual(breaks, [arena.target]);
    assert.equal(result.score, fell ? 0 : 50);
  }
});

test('first night collects logs from an empty start and reserves a full night for shelter', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  const arena = {drill:'first-night', level:1, work:[[1,64,0]], target:[3,64,0], max_ticks:1350, origin:'assisted'};
  const mined = [];
  await lessonTry(async (name,args) => {
    if (name==='observe') return {position:{x:0,y:64,z:0}};
    if (name==='get_inventory') return {slots:[]};
    if (name==='break_block') { mined.push(args.pos); return {broken:true}; }
  }, arena, PRODUCTION_LESSON, {say:async()=>{},readState:async()=>({
    completed:false,dead:false,ticks:mined.length?1350:0,health:20,progress:0,required:1,
  })});
  assert.deepEqual(mined, arena.work);
});

test('raid defense requires defeating the wave, with points for living villagers and health', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const arena = { drill:'raid-defense', level:2, max_ticks:1000, origin:'assisted' };
  for (const [villagers, health, enemies, score] of [[3,20,0,100],[2,10,0,62.5],[3,20,1,0],[3,0,0,0]]) {
    const result = await lessonTry(async () => {}, arena, {}, {
      say: async () => {}, readState: async () => ({villagers, health, enemies,
        completed:!enemies && villagers === 3, dead:health===0, ticks:1000, progress:0, required:1}),
    });
    assert.equal(result.score, score);
  }
});

test('cjQwY4 never scores a stale one-heart sample after observed death', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const result = await lessonTry(async name => name === 'observe' ? {dead:true} : {},
    {drill:'first-night', max_ticks:1350}, {}, {say:async()=>{},
      readState:async()=>({health:1,dead:false,ticks:830,required:1,progress:0})});
  assert.equal(result.dead,true);
  assert.equal(result.health,0);
});

test('pWofiy closes with a retreating pillager by id outside the threat radius', async () => {
  const { lessonTry, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  let done = false;
  const moves = [];
  await lessonTry(async (name,args) => {
    if (name === 'observe') { done = true; return { position:{x:0,y:0,z:0}, threats:[] }; }
    if (name === 'get_inventory') return {slots:[{id:'minecraft:stone_sword',slot:0,count:1}]};
    if (name === 'select_slot') return {mainHand:{id:'minecraft:stone_sword'}};
    if (name === 'get_entities') return {entities:[{id:34,type:'minecraft:pillager',distance:11}]};
    if (name === 'go_to') moves.push(args.entityId);
    return {success:true};
  }, {drill:'raid-defense',level:1,max_ticks:1000}, PRODUCTION_LESSON, {
    say:async()=>{}, readState:async()=>({completed:done, enemies:done?0:1, villagers:3,health:20,ticks:4}),
  });
  assert.deepEqual(moves,[34]);
});

test('Pk9ay8 jumps to reach the top support and seals the entrance from inside', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const placed = [];
  let jumped = false;
  const arena = {drill:'first-night', work:[], target:[0,288,-8], max_ticks:1350};
  await lessonTry(async (name,args) => {
    if (name==='observe') return {position:{x:0,y:288,z:-8}};
    if (name==='get_inventory') return {slots:[{id:'minecraft:oak_planks',count:12,slot:0}]};
    if (name==='select_slot') return {mainHand:{id:'minecraft:oak_planks'}};
    if (name==='go_to') assert.ok(args.stopDistance >= 0.3);
    if (name==='move') jumped ||= args.jump;
    if (name==='place_block') { placed.push(args.pos); return {success:true,blockAtPos:'minecraft:oak_planks'}; }
    return {arrived:true};
  }, arena, {}, {say:async()=>{},readState:async()=>({health:20,required:1,progress:0,ticks:placed.length?1350:0})});
  assert.ok(jumped);
  assert.ok(placed.some(([x,y,z]) => x===-1 && y===288 && z===-8));
});

test('first-night annealing changes the support jump and construction order without changing the room', async () => {
  const { lessonTry, LESSON_SPACE, PRODUCTION_LESSON } = await import('./dojo-lesson.mjs');
  assert.deepEqual(Object.keys(LESSON_SPACE['first-night']).sort(), ['backWallFirst', 'roofJumpTicks']);
  const arena = { drill: 'first-night', work: [], target: [0, 288, -8], max_ticks: 1350 };
  async function build(params) {
    const walls = [];
    let jump;
    await lessonTry(async (name, args) => {
      if (name === 'observe') return { position: { x: 0, y: 288, z: -8 } };
      if (name === 'get_inventory') return { slots: [{ id: 'minecraft:oak_planks', count: 12, slot: 0 }] };
      if (name === 'select_slot') return { mainHand: { id: 'minecraft:oak_planks' } };
      if (name === 'move' && args.jump) jump = args.ticks;
      if (name === 'place_block') {
        walls.push(args.pos.join());
        return { blockAtPos: 'minecraft:oak_planks' };
      }
      return { arrived: true };
    }, arena, params, { say: async () => {}, readState: async () =>
      ({ health: 20, required: 1, progress: 0, ticks: walls.length ? 1350 : 0 }) });
    return { jump, walls };
  }
  const base = await build(PRODUCTION_LESSON);
  const tuned = await build({ ...PRODUCTION_LESSON, backWallFirst: true, roofJumpTicks: 6 });
  assert.equal(base.jump, 4);
  assert.equal(tuned.jump, 6);
  assert.notEqual(base.walls[0], tuned.walls[0]);
  assert.deepEqual(tuned.walls.sort(), base.walls.sort());
});

test('oYvWKK builds from the entry side on mirrored arenas and scores depleted attempts', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const arena = { drill: 'first-night', start: [-4,285,3], work: [], target: [-8,285,3], max_ticks: 1350 };
  const moves = [];
  let empty = false, polls = 0;
  const result = await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: -6, y: 285, z: 3 } };
    if (name === 'get_inventory') return { slots: empty ? [] : [{ id: 'minecraft:oak_planks', count: 12, slot: 0 }] };
    if (name === 'select_slot') return { mainHand: { id: 'minecraft:oak_planks' } };
    if (name === 'go_to') moves.push(args.pos);
    if (name === 'place_block') { empty = true; return { success: false }; }
    return { arrived: true };
  }, arena, {}, { say: async () => {}, readState: async () =>
    ({ health: 20, required: 1, progress: 0, completed: false, ticks: ++polls >= 4 ? 1350 : 0 }) });
  assert.deepEqual(moves, [[-7,285,3]]);
  assert.equal(result.completed, false);
});

test('DIqCbk converts the spare log before building so the server cannot place a log in a plank wall', async () => {
  const { lessonTry } = await import('./dojo-lesson.mjs');
  const orders = [];
  let polls = 0;
  await lessonTry(async (name, args) => {
    if (name === 'observe') return { position: { x: 0, y: 64, z: 0 } };
    if (name === 'get_inventory') return { slots: [
      { id: 'minecraft:oak_log', count: 1, slot: 0 }, { id: 'minecraft:oak_planks', count: 12, slot: 1 },
    ] };
    if (name === 'craft') orders.push(args.item);
    return { success: true };
  }, { drill: 'first-night', work: [], max_ticks: 1350 }, {},
  { say: async () => {}, readState: async () => ({ health: 20, required: 1, progress: 0, ticks: polls++ ? 1350 : 0 }) });
  assert.deepEqual(orders, ['minecraft:oak_planks']);
});

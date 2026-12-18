const test = require('node:test');
const assert = require('node:assert/strict');

test('a public outing can reproduce every draw without moving a sealed or ordinary trial', async () => {
  const { playStyle } = await import('./expedition-persona.mjs');
  const env = { MUSHROOM_NOELLE_PERSONA:'chaotic-kid', MUSHROOM_NOELLE_NOISE_SEED:'470' };
  assert.equal(playStyle({}), null);
  assert.equal(playStyle({...env,MUSHROOM_EXPEDITION_PRIVATE_RUN:'1'}), null);
  assert.throws(()=>playStyle({...env,MUSHROOM_NOELLE_PERSONA:'unknown'}));
  assert.throws(()=>playStyle({...env,MUSHROOM_NOELLE_NOISE_SEED:'-1'}));
  const run = async (persona, seed='470') => {
    const profile = playStyle({...env,MUSHROOM_NOELLE_PERSONA:persona,MUSHROOM_NOELLE_NOISE_SEED:seed});
    const calls = [];
    const base = async (name,args) => {
      calls.push([name,args]);
      if (name==='observe') return {inWorld:true,onGround:true,health:20,position:{x:0,y:65,z:0},threats:[]};
      return {arrived:true};
    };
    base.reportObjectiveProgress = () => {};
    const action = profile.wrap(base, async ms=>calls.push(['delay',ms]));
    assert.equal(action.reportObjectiveProgress, base.reportObjectiveProgress);
    for (let i=0;i<20;i++) assert.ok((await action('go_to',{pos:[i+1,65,1]})).arrived);
    assert.equal(calls.filter(([k])=>k==='go_to').length,20);
    assert.ok(profile.line.includes(persona));
    return {calls,draws:profile.draws,order:[profile.rand(),profile.rand()]};
  };
  const chaotic = await run('chaotic-kid');
  assert.deepEqual(chaotic,await run('chaotic-kid'));
  assert.notDeepEqual(chaotic,await run('chaotic-kid','471'));
  assert.ok(chaotic.draws.some(o=>o.missed));
  assert.ok(chaotic.draws.some(o=>o.extra));
  for (const name of ['builder','cautious','explorer','speedrunner']) {
    const variant = await run(name);
    assert.deepEqual(variant.order,chaotic.order);
    assert.notDeepEqual(variant.calls,chaotic.calls);
  }
});

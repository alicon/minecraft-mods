'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const scenarios = require('./scenarios');

test('doggy-daycare QA scenario is registered and exercises daycare kit, client pup coat/harness, and sunset window', async () => {
  const scenario = scenarios['doggy-daycare'];
  assert.ok(scenario, 'doggy-daycare scenario must be registered in scenarios.js');
  assert.equal(typeof scenario.run, 'function');
  assert.equal(scenario.keepAlive, false);

  const commands = [];
  const snapshots = [];
  const assertions = [];
  const chats = [];
  const harness = {
    bot: { username: 'NoelleQA' },
    async command(cmd) { commands.push(cmd); },
    async wait() {},
    async assertCommandEntity(type, label) { assertions.push({ type, label }); },
    async snapshot(name) { snapshots.push(name); },
    async chat(msg) { chats.push(msg); },
  };

  await scenario.run(harness);

  assert.ok(commands.includes('time set 1000'), 'must start during daytime daycare hours');
  assert.ok(commands.some(c => c.includes('give NoelleQA minecraft:sponge 1')));
  assert.ok(commands.some(c => c.includes('give NoelleQA minecraft:lead 2')));
  assert.ok(commands.some(c => c.includes('give NoelleQA mushroom_yorkie:yorkie_treat 8')));
  assert.ok(commands.some(c => c.includes('give NoelleQA mushroom_yorkie:yorkie_ball 1')));
  assert.ok(commands.some(c => c.includes('CoatIndex:1') && c.includes('DaycareClient:1b') && c.includes('Harness:1b')));
  assert.ok(commands.includes('time set 12000'), 'must exercise sunset closing time');
  assert.deepEqual(assertions, [{ type: 'mushroom_yorkie:mushroom_yorkie', label: 'daycare_client_pup_present' }]);
  assert.deepEqual(snapshots, ['doggy_daycare_client_pup', 'doggy_daycare_sunset']);
  assert.equal(chats.length, 1);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const path = require('node:path');

test('the official Bedrock lead fixture cannot certify an operator guest', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../../../scripts/fixtures/mushroom-bedrock-expedition-client-lead.js'), 'utf8');
  const member = 1;
  const operator = 2;
  for (const guestPermission of [operator, member]) {
    const messages = [];
    const hud = { owner: [], guest: [] };
    const owner = { id: 'owner', getGameMode: () => 'Survival', inputInfo: { lastInputModeUsed: 'KeyboardAndMouse' } };
    const guest = { id: 'guest', playerPermissionLevel: guestPermission, getGameMode: () => 'Survival',
      inputInfo: { lastInputModeUsed: 'Touch' } };
    const state = { owner: owner.id, guest: guest.id, dog: 'original', phase: 'owner_lead',
      post: { x: 0, y: 0, z: 0 }, walkPoint: { x: 12.5, y: 1, z: 0.5 } };
    const knot = { id: 'knot', typeId: 'minecraft:leash_knot', location: { x: .5, y: 1, z: .5 } };
    let holder = owner;
    const dog = { id: state.dog, isValid: true, location: { x: 0, y: 0, z: 0 }, dimension: { getEntities: () => [dog] },
      getComponent: component => ({
        'minecraft:health': { currentValue: 12 },
        'minecraft:is_tamed': { tamedToPlayerId: owner.id },
        'minecraft:leashable': { isLeashed: Boolean(holder), leashHolder: holder },
      })[component] };
    for (const player of [owner, guest]) {
      player.sendMessage = () => {};
      player.getHeadLocation = () => ({ x: 0, y: 1.62, z: -2 });
      player.getRotation = () => ({ x: 25, y: 0 });
      player.getEntitiesFromViewDirection = () => [{ entity: dog }];
      player.getBlockFromViewDirection = () => ({ block: { location: state.post } });
      player.onScreenDisplay = { setActionBar: line => hud[player.id].push(line) };
    }
    let raw = JSON.stringify(state);
    let load;
    let tick;
    let players = [owner, guest];
    vm.runInNewContext(source.replace(/^import .*;$/gm, ''), {
      startSurvivalObserver: () => {},
      GameMode: { Survival: 'Survival' },
      PlayerPermissionLevel: { Member: member, Operator: operator },
      console: { warn: line => messages.push(line) },
      system: { runInterval: callback => { tick = callback; return 1; }, clearRun: () => {} },
      world: {
        afterEvents: { worldLoad: { subscribe: callback => { load = callback; } }, playerSpawn: { subscribe: () => {} }, playerLeave: { subscribe: () => {} } },
        getAllPlayers: () => players,
        getEntity: () => dog,
        getDynamicProperty: () => raw,
        setDynamicProperty: (_key, state) => { raw = state; },
        sendMessage: () => {},
      },
    });
    load();
    await tick();
    if (guestPermission === operator) {
      assert.equal(JSON.parse(raw).phase, 'owner_lead');
      assert.match(messages.at(-1), /MUSHROOM_LEAD_TEST_FAIL .* Survival member/);
      assert.deepEqual(hud, { owner: [], guest: [] });
      continue;
    }
    for (const client of [owner, guest]) {
      assert.match(hud[client.id].at(-1), /^QA LEAD 11 \d+ \d+ 200 1$/);
    }
    holder = { ...knot, location: { x: 10, y: 1, z: 10 } };
    await tick();
    assert.equal(JSON.parse(raw).phase, 'owner_release');
    assert.match(hud.owner.at(-1), /^QA POST 12 /);
    holder = knot;
    await tick();
    assert.equal(JSON.parse(raw).phase, 'guest_lead');
    await tick();
    assert.match(hud.guest.at(-1), /^QA KNOT 13 /);
    holder = guest;
    await tick();
    await tick();
    assert.match(hud.guest.at(-1), /^QA PATH 14 /);
    dog.location = { x: 3, y: 0, z: 0 };
    await tick();
    holder = knot;
    await tick();
    assert.equal(JSON.parse(raw).phase, 'guest_release');
    assert.match(hud.guest.at(-1), /^QA KNOT 15 /);
    holder = undefined;
    await tick();
    const handoff = messages.find(line => line.startsWith('MUSHROOM_LEAD_HANDOFF_VERIFIED '));
    assert.ok(handoff);
    const proof = JSON.parse(handoff.slice(handoff.indexOf(' ') + 1));
    assert.equal(proof.guestPermission, 'member');
    assert.equal(proof.ownerLeadInput, 'KeyboardAndMouse');
    assert.equal(proof.guestLeadInput, 'Touch');
    assert.equal(proof.guestWalkInput, 'Touch');
    assert.equal(JSON.parse(raw).phase, 'complete');
    const rejoined = () => messages.filter(line => line.startsWith('MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED '));
    await tick();
    assert.equal(rejoined().length, 0);
    assert.ok(hud.guest.at(-1).startsWith('QA DONE 16 '));
    players = [owner];
    await tick();
    players = [];
    await tick();
    players = [owner, guest];
    await tick();
    assert.equal(rejoined().length, 0);
    players = [owner];
    await tick();
    players = [owner, guest];
    await tick();
    await tick();
    assert.equal(rejoined().length, 1);
    assert.equal(JSON.parse(rejoined()[0].split(' ').at(-1)).dog, state.dog);
    for (const client of [owner, guest]) {
      assert.ok(hud[client.id].at(-1).startsWith('QA RETURN 17 '));
    }
    load();
    await tick();
    assert.ok(messages.some(line => line.startsWith('MUSHROOM_LEAD_REOPEN_VERIFIED ')));
  }
});

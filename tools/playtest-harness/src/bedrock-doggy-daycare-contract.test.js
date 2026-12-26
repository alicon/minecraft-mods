'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../../..');
const BEDROCK = path.join(ROOT, 'mods/mushroom-the-yorkie/bedrock');
const BP = path.join(BEDROCK, 'behavior_pack');
const RP = path.join(BEDROCK, 'resource_pack');

test('Bedrock entity JSON preserves native Leads while enabling Switch care interactions on client pups', () => {
  const entity = JSON.parse(fs.readFileSync(path.join(BP, 'entities/mushroom_yorkie.json'), 'utf8'));
  const groups = entity['minecraft:entity'].component_groups;
  const events = entity['minecraft:entity'].events;
  const props = entity['minecraft:entity'].description.properties;

  // Client group must have minecraft:interact AND exclude Leads & already-leashed pups
  const clientGroup = groups['mushroom_yorkie:daycare_client'];
  assert.ok(clientGroup, 'mushroom_yorkie:daycare_client component group must exist');
  const interactions = clientGroup['minecraft:interact']?.interactions ?? [];
  assert.equal(interactions.length, 1);
  const filters = interactions[0].on_interact?.filters?.all_of ?? [];
  assert.ok(
    filters.some(f => f.test === 'has_equipment' && f.operator === '!=' && f.value === 'minecraft:lead'),
    'client interact must exclude minecraft:lead so native leashable attaches Leads',
  );
  assert.ok(
    filters.some(f => f.test === 'is_leashed' && f.value === false),
    'client interact must exclude already-leashed pups so empty-hand unleashing works',
  );

  // enter_daycare_client must remove untamed and add harnessed + daycare_client
  const enter = events['mushroom_yorkie:enter_daycare_client'];
  assert.ok(enter?.remove?.component_groups?.includes('mushroom_yorkie:untamed'));
  assert.ok(enter?.add?.component_groups?.includes('mushroom_yorkie:harnessed'));
  assert.ok(enter?.add?.component_groups?.includes('mushroom_yorkie:daycare_client'));
  assert.equal(enter?.set_property?.['mushroom_yorkie:wearing_harness'], true);

  // ordered_sit must be client-synced and native is_sitting triggers must be guarded by is_tamed
  assert.equal(props['mushroom_yorkie:ordered_sit']?.client_sync, true);
  const triggers = entity['minecraft:entity'].components['minecraft:environment_sensor'].triggers;
  const standTrigger = triggers.find(t => t.event === 'mushroom_yorkie:ordered_stand');
  assert.ok(
    standTrigger?.filters?.all_of?.some(f => f.test === 'has_component' && f.value === 'minecraft:is_tamed'),
    'ordered_stand sensor must be guarded by is_tamed so client_sit is not immediately cleared',
  );
  const awakeTrigger = triggers.find(t => t.event === 'mushroom_yorkie:restore_awake');
  assert.ok(
    awakeTrigger?.filters?.all_of?.some(f => f.domain === 'mushroom_yorkie:ordered_sit' && f.value === false),
    'restore_awake sensor must not wake a sitting client pup',
  );
});

test('Bedrock client coat variants have matching properties, textures, render controller, and localization', () => {
  const entity = JSON.parse(fs.readFileSync(path.join(BP, 'entities/mushroom_yorkie.json'), 'utf8'));
  const clientEntity = JSON.parse(fs.readFileSync(path.join(RP, 'entity/mushroom_yorkie.entity.json'), 'utf8'));
  const render = JSON.parse(fs.readFileSync(path.join(RP, 'render_controllers/mushroom_yorkie.render_controllers.json'), 'utf8'));
  const lang = fs.readFileSync(path.join(RP, 'texts/en_US.lang'), 'utf8');

  const coats = ['cream', 'caramel', 'apricot', 'silver', 'cocoa'];
  const coatProp = entity['minecraft:entity'].description.properties['mushroom_yorkie:coat'];
  assert.equal(coatProp?.client_sync, true);
  assert.equal(coatProp?.default, 'mushroom');
  for (const coat of coats) {
    assert.ok(coatProp.values.includes(coat), `coat enum missing ${coat}`);
    const texRel = clientEntity['minecraft:client_entity'].description.textures[coat];
    assert.ok(texRel, `client entity missing texture key ${coat}`);
    const pngPath = path.join(RP, `${texRel}.png`);
    assert.ok(fs.existsSync(pngPath), `missing coat texture PNG ${pngPath}`);
    const rcTex = render.render_controllers['controller.render.mushroom_yorkie'].textures[0];
    assert.ok(rcTex.includes(`'${coat}'`) && rcTex.includes(`Texture.${coat}`), `render controller missing ${coat}`);
  }

  // Client entity sit/idle/walk animations must honor ordered_sit property for client pups
  const anims = clientEntity['minecraft:client_entity'].description.scripts.animate;
  const sitExpr = anims.find(a => a.sit)?.sit ?? '';
  assert.ok(sitExpr.includes("query.property('mushroom_yorkie:ordered_sit')"), 'sit animation must check ordered_sit');

  // Daycare interact prompt must be localized
  assert.match(lang, /^action\.interact\.mushroom_daycare_care=/m);
});

test('Bedrock scripts pause caretaker follow during fetch/care/flight and allow untamed client return nudge', () => {
  const daycareSrc = fs.readFileSync(path.join(BP, 'scripts/doggy-daycare.js'), 'utf8');
  const fetchSrc = fs.readFileSync(path.join(BP, 'scripts/fetch.js'), 'utf8');
  const carrySrc = fs.readFileSync(path.join(BP, 'scripts/carry.js'), 'utf8');
  const domesticSrc = fs.readFileSync(path.join(BP, 'scripts/domestic-care.js'), 'utf8');
  const vestSrc = fs.readFileSync(path.join(BP, 'scripts/expedition-vest.js'), 'utf8');

  // Caretaker follow must yield to fetch, home_goal, flight, and riding
  assert.match(daycareSrc, /fetch_busy.*fetch_seeking/s);
  assert.match(daycareSrc, /home_goal.*!== "idle"/);
  assert.match(daycareSrc, /FLIGHT_MODE.*!== "ground"/);
  assert.match(daycareSrc, /minecraft:riding/);

  // Fetch return phase must nudge untamed client pups back from >5 blocks
  assert.match(fetchSrc, /!pup\.getComponent\("minecraft:is_tamed"\)/);

  // Companion scripts must use shared handler helpers rather than only is_tamed
  assert.match(carrySrc, /canHandlePup/);
  assert.match(fetchSrc, /activeHandlerOf/);
  assert.match(domesticSrc, /isCaredPup/);
  assert.match(vestSrc, /canHandlePup/);
});

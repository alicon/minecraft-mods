const assert = require('node:assert/strict');
const { copyFile, mkdir, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

test('the campaign keeps its character after restore and can opt out of avatar chat', async t => {
  const { avatarDialogue } = await import('./expedition-avatar.mjs');
  const home = await mkdtemp(join(tmpdir(), 'mushroom-avatar-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const [first, resumed, other] = ['expedition-survival.a', 'expedition-survival.b', 'expedition-survival.c']
    .map(name => join(home, name));
  await Promise.all([first, resumed, other].map(dir => mkdir(dir)));
  const chat = [];
  const narrate = async (tag, line) => chat.push([tag, line]);
  const surveyor = await avatarDialogue(first, narrate, true, 'surveyor');
  const rambler = await avatarDialogue(other, narrate, true, 'rambler');
  const original = 'original-dog';
  const firstVoice = surveyor.context(1900, original).avatarVoice;
  assert.equal(firstVoice.mushroomNearby, true);
  assert.notEqual(rambler.context(1900).avatarVoice.personality, firstVoice.personality);
  await surveyor.speak(1900, 'Mushroom, mind that loose stone.', { originalMushroom: original });
  assert.deepEqual(surveyor.context(1901, original), {});
  await copyFile(join(first, 'avatar-personality.json'), join(resumed, 'avatar-personality.json'));
  const same = await avatarDialogue(resumed, narrate, true, 'rambler');
  const voice = same.context(1980).avatarVoice;
  assert.equal(voice.previousLine, chat[0][1]);
  assert.equal(voice.personality, firstVoice.personality);
  assert.equal(await same.speak(1980, 'Mushroom, welcome back.'), undefined);
  assert.equal(await same.speak(1980, 'The path held up.'), true);
  assert.equal(await avatarDialogue(resumed, narrate, false), undefined);
  assert.deepEqual(chat.map(([tag]) => tag), ['Avatar', 'Avatar']);
});

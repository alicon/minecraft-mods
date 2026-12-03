const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('model dialogue preserves the chosen character on resume and honors opt-out', async () => {
  const { createExpeditionAvatar } = await import('./expedition-avatar.mjs');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mushroom-avatar-'));
  try {
    const logs = [];
    const narration = async (kind, line) => logs.push({ kind, line });
    const ask = async () => ({ say: 'Mushroom, this little camp will do.', provider: 'fixture' });
    const avatar = await createExpeditionAvatar(directory, narration, { voice: 'naturalist', ask, enabled: true });
    const pose = { inWorld: true, dimension: 'minecraft:overworld', health: 18, food: 17 };
    const witness = async () => ({ entities: [{ uuid: 'original-dog', health: 10, distance: 3 }] });
    const pending = await avatar(witness, pose, { dog: 'original-dog', phase: 'camp' }, 'The new camp is ready.');
    await pending.settled;
    const resumed = await createExpeditionAvatar(directory, narration, { voice: 'surveyor', ask, enabled: true });
    assert.match(resumed.context(true).avatarVoice.personality, /quietly curious/);
    assert.deepEqual(logs, [{ kind: 'Avatar', line: 'Mushroom, this little camp will do.' }]);
    const state = JSON.parse(await readFile(path.join(directory, 'avatar-personality.json'), 'utf8'));
    assert.equal(state.originalMushroom, 'original-dog');
    assert.equal(await createExpeditionAvatar(directory, narration, { enabled: false }), undefined);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

test('a blocked companion prerequisite cites the latest matching native observation', async () => {
  const { companionPrerequisiteError } = await import('./expedition-invariants.mjs');
  const root = await mkdtemp(join(tmpdir(), 'expedition-invariant-'));
  try {
    const status = join(root, 'status');
    const file = join(root, 'mushroom-violations.jsonl');
    const rows = [
      { dog_uuid: 'original', id: 'M4-dimension', tick: 20 },
      { dog_uuid: 'replacement', id: 'M4-dimension', tick: 40 },
      { dog_uuid: 'original', id: 'M6-care', tick: 60 },
    ];
    await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n{');
    const error = await companionPrerequisiteError('original', 'blocked', ['M4-dimension'], status);
    assert.match(error.message, /M4-dimension.*tick 20/);
    assert.equal((await companionPrerequisiteError('other', 'blocked', ['M4-dimension'], status)).message, 'blocked');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

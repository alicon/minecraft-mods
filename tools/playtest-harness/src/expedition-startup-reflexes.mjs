import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// The native launcher holds these inputs until the restored world has been attested.
export async function enableRestoredReflexes(report, action) {
  const handoff = await readFile(join(report, 'restored-reflexes.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (handoff === null) return;
  const settings = JSON.parse(handoff);
  const reflexes = await action('set_reflexes', settings);
  for (const [name, enabled] of Object.entries(settings)) {
    assert.equal(reflexes?.[name], enabled, `The bridge did not restore the ${name} reflex`);
  }
}

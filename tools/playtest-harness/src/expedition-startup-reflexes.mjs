import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hold } from './expedition-home.mjs';

// The native launcher holds these inputs until the restored world has been attested.
export async function enableRestoredReflexes(report, action) {
  const handoff = await readFile(join(report, 'restored-reflexes.json'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (handoff === null) return;
  const settings = JSON.parse(handoff);
  // GFHB1M: automatic defense can only switch between weapons on the hotbar.
  if (settings.autoDefend) {
    const inventory = await action('get_inventory');
    const weapons = inventory.slots.filter(stack => /_(sword|axe)$/.test(stack.id));
    if (weapons.length && !weapons.some(stack => stack.slot < 9)) {
      const weapon = weapons.find(stack => stack.id.endsWith('_sword')) ?? weapons[0];
      await hold(action, weapon.id, { allowConsumed: true });
    }
  }
  const reflexes = await action('set_reflexes', settings);
  for (const [name, enabled] of Object.entries(settings)) {
    assert.equal(reflexes?.[name], enabled, `The bridge did not restore the ${name} reflex`);
  }
}

import assert from 'node:assert/strict';
import { campOutboundTrail, returnToCampAfterLoss } from './expedition-eye-route.mjs';
import {
  adoptAtNight, careReturnNeedsCover, findOwnedReplacement, leaveQuarry, shelterUnderRangedFire,
  sleepOnOverworldRoute, waitForDaylightRecovery,
} from './expedition-home.mjs';
import { enterShelter } from './expedition-shelter.mjs';

export async function replaceFallenMushroom(action, craft, checkpoint, trace, { report, confirmReplacement } = {}) {
  const fallen = checkpoint.dog;
  await action('stop', { closeScreen: true });
  let replacement = await findOwnedReplacement(action, fallen, confirmReplacement);
  if (replacement) return replacement;

  if (await sleepOnOverworldRoute(action, await action('observe'))) {
    replacement = await findOwnedReplacement(action, fallen, confirmReplacement);
    if (replacement) return replacement;
  }

  const player = await action('observe');
  assert.ok(player?.inWorld && !player.dead, 'Could not observe a living player for companion recovery');
  const { bed, door, entrance } = checkpoint.camp;
  if (careReturnNeedsCover(player, bed)) {
    await report?.('The bed is a long walk after dark. Find shelter and return in daylight.');
    if (!await shelterUnderRangedFire(action, player, { report, waitThroughNight: true })) {
      await waitForDaylightRecovery(action, bed, report);
      replacement = await findOwnedReplacement(action, fallen, confirmReplacement);
      if (replacement) return replacement;
    }
  }
  const entry = checkpoint.quarry?.[0];
  const departure = await action('observe');
  if (entry && departure.position.y < entry[1]) {
    const route = checkpoint.quarryLanding ? [...checkpoint.quarry, checkpoint.quarryLanding] : checkpoint.quarry;
    const position = departure.position;
    // A fight can lead the player onto a lower hillside even near the quarry entrance.
    if (route.some(([x, y, z]) => Math.hypot(position.x - x - 0.5, position.z - z - 0.5) <= 3
        && Math.abs(position.y - y) <= 3)) {
      await leaveQuarry(action, checkpoint.quarry);
    }
  }
  await returnToCampAfterLoss(action, bed, campOutboundTrail(trace, bed));
  if (door) {
    const inside = door.map((value, axis) => axis === 1 ? value : value + Math.sign(value - entrance[axis]));
    assert.ok(await enterShelter(action, { door, inside }), 'Could not enter the camp shelter after losing Mushroom');
  }
  const adopted = await adoptAtNight(action, checkpoint.camp, craft, { fallen, confirmReplacement });
  replacement = await findOwnedReplacement(action, fallen, confirmReplacement);
  assert.equal(replacement?.uuid, adopted, 'Could not verify the replacement Mushroom after waking');
  return replacement;
}

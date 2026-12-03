const observedIncrease = (before, after) =>
  Number.isFinite(before) && Number.isFinite(after) && after > before;

function atBed({ bed, dimension, position }) {
  if (bed?.dimension !== dimension || bed?.usable !== true || !position
      || !Array.isArray(bed.position) || bed.position.length !== 3 || !bed.position.every(Number.isFinite)) return false;
  const [x, y, z] = bed.position;
  return Math.hypot(position.x - x - 0.5, position.z - z - 0.5) <= 5
    && Math.abs(position.y - y) <= 3;
}

/**
 * Compare fresh game observations. Adapters attest a usable bed, live
 * companion identity, and chest contents through the client's own evidence.
 * Unknown values never earn credit and can be left absent by an adapter.
 */
export function verifyExpeditionTask(goal, before, after) {
  switch (goal) {
    case 'gather-food': {
      const sameDimension = typeof before.dimension === 'string' && before.dimension === after.dimension;
      const ate = sameDimension && observedIncrease(before.food, after.food);
      const acquired = sameDimension && observedIncrease(before.foodUnits, after.foodUnits);
      return {
        completed: ate || acquired,
        evidence: {
          foodBefore: before.food, foodNow: after.food,
          foodUnitsBefore: before.foodUnits, foodUnitsNow: after.foodUnits,
        },
      };
    }
    case 'return-home':
      return { completed: atBed(after), evidence: { position: after.position, bed: after.bed } };
    case 'regroup-camp': {
      const { camp, companion } = after;
      const bedMatches = Array.isArray(before.campBed) && before.campBed.length === 3
        && before.campBed.every((axis, index) => axis === after.bed?.position?.[index]);
      const usable = camp?.usable === true && ['shelter', 'workbench'].includes(camp.facility)
        && Array.isArray(camp.position) && camp.position.length === 3 && camp.position.every(Number.isFinite);
      const partyArrived = before.companionId && companion?.id === before.companionId
        && companion.dimension === after.dimension && companion.health > 0
        && Number.isFinite(companion.distance) && companion.distance <= 6;
      const completed = Boolean(before.dimension === after.dimension && bedMatches
        && !atBed({ ...before, bed: after.bed }) && atBed(after) && usable && partyArrived);
      return { completed, evidence: { position: after.position, bed: after.bed, camp, companion } };
    }
    case 'prepare-fallback': {
      const { reserve } = after;
      const completed = atBed(after) && reserve?.containerType === 'chest' && reserve?.atCamp === true
        && Number.isFinite(reserve.spareTools) && reserve.spareTools > 0
        && Number.isFinite(reserve.foodUnits) && reserve.foodUnits > 0;
      return { completed, evidence: { bed: after.bed, reserve } };
    }
    case 'reunite-mushroom': {
      const { companion } = after;
      const withinReach = before.companionId && companion?.id === before.companionId
        && companion.dimension === after.dimension && (!before.dimension || before.dimension === after.dimension)
        && companion.health > 0
        && Number.isFinite(companion.distance) && companion.distance <= 5;
      const reunited = Boolean(withinReach && (!before.companion || before.companion.distance > 5));
      const fed = Boolean(withinReach && before.companion?.id === companion.id
        && after.companionMealConfirmed === true);
      return { completed: reunited || fed, evidence: {
        companionId: before.companionId, companion, reunited, fed,
      } };
    }
    default:
      return { completed: false, evidence: {} };
  }
}

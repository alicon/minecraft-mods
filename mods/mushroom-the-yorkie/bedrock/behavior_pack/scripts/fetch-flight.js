import { blockAt } from "./home-blocks.js";

const BODY_EDGES = [-0.20, 0.20];
const BODY_HEIGHTS = [0.05, 0.42];
const AIR_STEP = 0.45;
const SIDE_STEPS = [Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2];

export function clearFetchAirPath(dimension, origin, destination) {
  const dx = destination.x - origin.x;
  const dy = destination.y - origin.y;
  const dz = destination.z - origin.z;
  const checks = Math.max(2, Math.ceil(Math.hypot(dx, dy, dz) / AIR_STEP));
  for (let check = 1; check <= checks; ++check) {
    const fraction = check / checks;
    const x = origin.x + dx * fraction;
    const y = origin.y + dy * fraction;
    const z = origin.z + dz * fraction;
    if (!BODY_EDGES.every((offsetX) => BODY_EDGES.every((offsetZ) => BODY_HEIGHTS.every((height) =>
      blockAt(dimension, { x: x + offsetX, y: y + height, z: z + offsetZ })?.isAir)))) return false;
  }
  return true;
}

export function steerFetchFlight(pup, destination, speedLimit) {
  const { location, dimension } = pup;
  const dx = destination.x - location.x;
  const dy = destination.y - location.y;
  const dz = destination.z - location.z;
  const distance = Math.hypot(dx, dy, dz);
  pup.clearVelocity();
  if (distance < 0.12) return;

  const speed = Math.min(speedLimit, distance * 0.4);
  const scale = speed / distance;
  const bearing = Math.atan2(dz, dx);
  const direct = { x: dx * scale, y: dy * scale, z: dz * scale };
  const choices = [direct];
  if (dy > 0.25) choices.push({ x: 0, y: speed, z: 0 });
  for (const turn of SIDE_STEPS) {
    choices.push({ x: Math.cos(bearing + turn) * speed, y: 0, z: Math.sin(bearing + turn) * speed });
  }
  for (const impulse of choices) {
    const next = { x: location.x + impulse.x, y: location.y + impulse.y, z: location.z + impulse.z };
    if (clearFetchAirPath(dimension, location, next)) {
      pup.applyImpulse(impulse);
      if (Math.hypot(impulse.x, impulse.z) > 0.08) {
        pup.setRotation({ x: 0, y: Math.atan2(-impulse.x, impulse.z) * 180 / Math.PI });
      }
      return;
    }
  }
}

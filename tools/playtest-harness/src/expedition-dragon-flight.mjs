export const partCenter = (dragon, part) => dragon.parts.find(box => box.name === part)?.center;

export function dragonSweepDodge(player, previous, current, fountain) {
  if (!current || current.dragon.perched) return null;
  const elapsed = current.tick - previous?.tick;
  const tracked = previous?.dragon.uuid === current.dragon.uuid && !previous?.dragon.perched
    && elapsed >= 2 && elapsed <= 24;
  const { x, y, z } = player.position;
  for (const part of current.dragon.parts) {
    if (!['head', 'body', 'wing'].includes(part.name)) continue;
    const [px, py, pz] = part.center;
    if (Math.hypot(px - x, pz - z) > 24) continue;
    let dx, dy, dz;
    if (tracked) {
      const prior = previous.dragon.parts.find(box => box.id === part.id);
      if (!prior) continue;
      [dx, dy, dz] = part.center.map((coordinate, axis) => (coordinate - prior.center[axis]) / elapsed);
    } else {
      // y5nYbd: after a long action the dragon can have turned completely.
      // Its body and head still show the lane of a low, head-on charge.
      const body = partCenter(current.dragon, 'body');
      if (part.name !== 'head' || !body) continue;
      [dx, dy, dz] = [px - body[0], 0, pz - body[2]];
    }
    const speed = Math.hypot(dx, dz);
    if (speed < 0.35 || (tracked && speed > 2.5)) continue;
    const along = ((x - px) * dx + (z - pz) * dz) / speed;
    const gap = Math.abs((x - px) * dz - (z - pz) * dx) / speed;
    if (along <= 0 || gap > 5.5) continue;
    const closest = along / speed;
    // KFOxos: step now if the sweep will enter the dodge window before the next observation.
    if (tracked && (closest < 1 || closest > 23 + elapsed)) continue;
    if (Math.abs(py + closest * dy - y - 1) > 6) continue;
    const [fx, , fz] = fountain;
    let stepX = -8 * dz / speed;
    let stepZ = 8 * dx / speed;
    // 5aflzo, DPvlQT: the walker takes only the stronger sideways leg.
    // Compare those steps to the fountain first. An inward diagonal can start outward.
    if (player.onGround && !player.inWater) {
      if (Math.abs(stepX) < Math.abs(stepZ)) stepX = 0;
      else stepZ = 0;
    }
    const options = [-1, 1].map(side => [x + side * stepX, y, z + side * stepZ]);
    options.sort((a, b) => Math.hypot(a[0] - fx, a[2] - fz) - Math.hypot(b[0] - fx, b[2] - fz));
    const target = options[0].map(Math.floor);
    return { target, part: part.name, ...(tracked ? { ticks: closest } : { distance: along }) };
  }
  return null;
}

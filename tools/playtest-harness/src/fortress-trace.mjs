// Keep only the bearing and side between surveys. Every leg, including the
// turn around a corner, must still be reachable in the current dry search.
export function fortressTrace() {
  let edge;
  return (previous, fortress) => (start, routes) => {
    if (!edge) {
      if (!fortress && !previous) return;
      const dx = fortress ? fortress[0] - start[0] : start[0] - previous[0];
      const dz = fortress ? fortress[2] - start[2] : start[2] - previous[2];
      if (!dx && !dz) return;
      const axis = Math.abs(dx) >= Math.abs(dz) ? 0 : 2;
      const sign = Math.sign(axis ? dz : dx);
      if (routes.some(route => route.length === 1 && route[0][axis] - start[axis] === sign)) return;
      edge = { axis, sign, origin: start, side: 0, remaining: 8 };
    }
    const { axis, sign, origin, side } = edge;
    const forward = tile => (tile[axis] - origin[axis]) * sign;
    const across = tile => tile[2 - axis] - start[2 - axis];
    // A one-block recess is not a way out. Give up on an unbroken
    // boundary before it consumes the entire scouting trip.
    if (forward(start) >= 3 || edge.remaining === 0) {
      edge = undefined;
      return;
    }
    edge.remaining--;
    let exit;
    let along;
    let reverse;
    let best = 0;
    let bestReverse = 0;
    for (const route of routes) {
      const end = route.at(-1);
      if (forward(end) >= 3) {
        if (!exit || forward(end) > forward(exit.at(-1))) exit = route;
        continue;
      }
      const lateral = side ? side * across(end) : Math.abs(across(end));
      const score = Math.abs(lateral) - 2 * Math.abs(forward(end)) - 0.25 * route.length;
      if (lateral < 0 && score > bestReverse) {
        bestReverse = score;
        reverse = route;
      } else if (lateral > 0 && score > best) {
        best = score;
        along = route;
      }
    }
    if (exit) return exit;
    // If the first side ends blind, try the other once without losing the bearing.
    if (!along && reverse && !edge.reversed) {
      edge.reversed = true;
      along = reverse;
    }
    if (along) edge.side = Math.sign(across(along.at(-1)));
    else edge = undefined;
    return along;
  };
}

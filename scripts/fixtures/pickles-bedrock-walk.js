import { system, world } from "@minecraft/server";

let start;
let reported = false;

system.runInterval(() => {
  if (reported) return;
  const player = world.getAllPlayers().find(candidate => candidate.name === "PicklesBot");
  if (!player) return;

  const { x, y, z } = player.location;
  if (!start) {
    start = { id: player.id, x, y, z };
    return;
  }
  if (player.id === start.id && Math.abs(x - start.x) < 0.25 && Math.abs(y - start.y) < 0.25
      && z - start.z >= 2) {
    reported = true;
    console.warn("PICKLES_FORWARD_WALK " + JSON.stringify({ player: player.name, start, end: { x, y, z } }));
  }
}, 1);

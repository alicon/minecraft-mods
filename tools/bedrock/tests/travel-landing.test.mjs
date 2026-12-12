import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

async function crossing(mode) {
  const location = { x: 208.5, y: 91, z: 208.5 };
  const dimension = { id: "minecraft:the_end" };
  const player = {
    moving: false,
    crossings: 0,
    teleport(pos, options) {
      assert.ok(options.checkForBlocks);
      if (options.dimension) {
        this.crossings++;
        this.dimension = options.dimension;
      }
      this.location = mode === "ordinary" ? location : pos;
      this.isOnGround = mode === "ordinary";
    },
    moveRelative(x, z, speed) {
      assert.equal(this.location.y, location.y);
      assert.ok(speed > 0 && speed < 0.1);
      this.moving = true;
    },
    stopMoving() { this.moving = false; },
  };
  const world = { afterEvents: { worldLoad: { subscribe() {} } } };
  const system = { waitTicks() { if (player.moving && mode === "stale") player.isOnGround = true; } };
  const context = createContext({ console: { warn() {} } });
  const url = new URL("../../../scripts/fixtures/mushroom-bedrock-expedition-travel.js", import.meta.url);
  const fixture = new SourceTextModule(await readFile(url, "utf8") + "\nexport { travel };", { context });
  await fixture.link(name => {
    const exports = name === "@minecraft/server-gametest" ? ["spawnSimulatedPlayer"]
      : ["BlockVolume", "Direction", "GameMode", "ItemStack", "system", "world"];
    return new SyntheticModule(exports, function () {
      for (const key of exports) this.setExport(key, ({ world, system })[key] ?? {});
    }, { context });
  });
  await fixture.evaluate();
  const arrival = fixture.namespace.travel(player, { dimension, location });
  if (mode === "airborne") await assert.rejects(arrival, /did not land/);
  else await arrival;
  assert.equal(player.crossings, 1);
  assert.equal(player.moving, false);
}

test("the travel test requires real footing after correcting a stale simulated landing (#1812)", async () => {
  await crossing("ordinary");
  await crossing("stale");
  await crossing("airborne");
});

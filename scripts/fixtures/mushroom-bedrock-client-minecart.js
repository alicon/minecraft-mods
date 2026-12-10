import { BlockVolume, GameMode, system, world } from "@minecraft/server";

const YORKIE = "mushroom_yorkie:mushroom_yorkie";
const SIT = "mushroom_yorkie:ordered_sit";
let scene;
let hud;

function display(marker, details) {
  hud = marker;
  console.warn(marker + " " + JSON.stringify(details));
  scene.player.sendMessage(marker + " " + JSON.stringify(details));
}

world.afterEvents.worldLoad.subscribe(() => {
  world.gameRules.doMobSpawning = false;
  world.gameRules.doDayLightCycle = false;
  world.setTimeOfDay(1000);
  console.warn("MUSHROOM_CLIENT_MINECART_WORLD_READY");
});

function aimAt(point) {
  const { player } = scene;
  const eye = player.getHeadLocation();
  const dx = point.x - eye.x;
  const dz = point.z - eye.z;
  player.setRotation({
    x: Math.atan2(eye.y - point.y, Math.hypot(dx, dz)) * 180 / Math.PI,
    y: Math.atan2(dz, dx) * 180 / Math.PI - 90,
  });
}

function mounted() {
  return scene.dog.getComponent("minecraft:riding")?.entityRidingOn?.id === scene.cart?.id;
}

function stageCart(sitting) {
  const { dimension, dog, player, point } = scene;
  if (scene.cart?.isValid) scene.cart.remove();
  dog.teleport(point(0.5, 2.5));
  player.teleport(point(-1.75, 2.5), { rotation: { x: 22, y: -90 } });
  scene.cart = dimension.spawnEntity("minecraft:minecart", point(0.5, 2.5));
  if (!scene.cart.getComponent("minecraft:rideable")?.addRider(dog)) {
    throw new Error("The cart refused the original dog");
  }
  scene.sitting = sitting;
  scene.stage = "mounting";
  scene.changedAt = system.currentTick;
}

function prepareStay() {
  const { cart, dog, player, point } = scene;
  cart.remove();
  scene.cart = undefined;
  // Give the order on bare ground so the track cannot claim the Use input.
  scene.orderSpot = point(0.5, 5.5);
  dog.teleport(scene.orderSpot);
  dog.clearVelocity();
  // Match the rendered crosshair and server ray at the dog's torso.
  player.teleport(point(-1.75, 5.5), { rotation: { x: 31, y: -90 } });
  scene.stage = "aim-stay";
}

function begin(player) {
  const { dimension, location } = player;
  const x = Math.floor(location.x);
  const z = Math.floor(location.z);
  const floor = 220;
  const points = (dx, dz, y) => ({ x: x + dx, y, z: z + dz });
  const point = (dx, dz) => points(dx, dz, floor + 1);
  dimension.fillBlocks(new BlockVolume(points(-6, -5, floor), points(7, 9, floor)), "minecraft:stone");
  for (let track = -2; track <= 3; track++) {
    dimension.getBlock(point(track, 2)).setType("minecraft:rail");
  }
  player.setGameMode(GameMode.Survival);
  player.teleport(point(-1.75, 2.5), { rotation: { x: 24, y: -90 } });
  const dog = dimension.spawnEntity(YORKIE, point(0.5, 2.5));
  scene = { player, dog, dimension, point, original: dog.id, stage: "taming", changedAt: system.currentTick };
  if (!dog.getComponent("minecraft:tameable")?.tame(player)) {
    throw new Error("Native tame refused the disposable dog");
  }
}

function inspectDismount() {
  const { dog, cart, player, sitting, original } = scene;
  const slot = player.getComponent("minecraft:inventory").container.getItem(player.selectedSlotIndex);
  const detail = {
    dog: dog.id,
    original,
    owned: dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id,
    health: dog.getComponent("minecraft:health").currentValue,
    sitting: dog.getProperty(SIT),
    mounted: mounted(),
    riders: cart.getComponent("minecraft:rideable")?.getRiders().length,
    grounded: dog.isOnGround,
    wet: dog.isInWater,
    emptyHand: !slot,
  };
  if (!detail.owned || detail.dog !== original || detail.health !== 20 || detail.sitting !== sitting
      || detail.mounted || detail.riders !== 0 || !detail.grounded || detail.wet || !detail.emptyHand) {
    scene.stage = "done";
    display("TEST ERROR", detail);
    return;
  }
  if (sitting) {
    scene.stage = "done";
    display("TEST CART PASS", detail);
  } else {
    display("TEST FOLLOW PASS", detail);
    scene.stage = "order";
    scene.changedAt = system.currentTick;
  }
}

system.runInterval(() => {
  const [player] = world.getAllPlayers();
  if (!player) return;
  try {
    if (hud) player.onScreenDisplay.setActionBar(hud);
    if (!scene) {
      begin(player);
      return;
    }
    const { dog, cart, sitting } = scene;
    const elapsed = system.currentTick - scene.changedAt;
    if (scene.stage === "taming" && elapsed >= 20) {
      player.getComponent("minecraft:inventory").container.clearAll();
      player.selectedSlotIndex = 0;
      if (dog.getProperty(SIT)) throw new Error("Mushroom did not begin in follow mode");
      stageCart(false);
    } else if (scene.stage === "mounting" && elapsed >= 45) {
      if (!mounted() || dog.getProperty(SIT) !== sitting || !cart.isValid) {
        throw new Error("Mushroom did not stay mounted with the expected order");
      }
      scene.stage = "exit";
      aimAt({ ...cart.location, y: cart.location.y + 0.32 });
      display(sitting ? "TEST CART EXIT" : "TEST CART FOLLOW", { dog: dog.id, sitting, mounted: true });
    } else if (scene.stage === "exit" && !mounted()) {
      scene.stage = "confirm";
      scene.changedAt = system.currentTick;
    } else if (scene.stage === "confirm" && elapsed >= 12) {
      inspectDismount();
    } else if (scene.stage === "order" && elapsed >= 35) {
      prepareStay();
    } else if (scene.stage === "aim-stay" || scene.stage === "set-stay") {
      if (dog.getProperty(SIT)) {
        stageCart(true);
      } else {
        const { orderSpot } = scene;
        // Keep the fixture's follow AI from walking under the stationary crosshair.
        if (Math.hypot(dog.location.x - orderSpot.x, dog.location.z - orderSpot.z) > 0.12) {
          dog.teleport(orderSpot);
          dog.clearVelocity();
        }
        if (scene.stage === "aim-stay"
            && player.getEntitiesFromViewDirection({ maxDistance: 3 }).some(({ entity }) => entity.id === dog.id)) {
          scene.stage = "set-stay";
          display("TEST SET STAY", { dog: dog.id });
        }
      }
    }
  } catch (error) {
    scene.stage = "done";
    display("TEST ERROR", { error: String(error) });
  }
}, 2);

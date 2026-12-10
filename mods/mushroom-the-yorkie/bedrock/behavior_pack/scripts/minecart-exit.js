import { InvalidEntityError, system, world } from "@minecraft/server";
import { dryCampFooting } from "./expedition-footing.js";
import { distanceSquared } from "./home-blocks.js";
import { YORKIE } from "./yorkie.js";

const MINECART = "minecraft:minecart";
const DISMOUNT_OFFSETS = [[-2, 0], [2, 0], [0, -2], [0, 2]];

function exitNear(dog, owner) {
  const { dimension, location } = dog;
  const from = { ...location, y: location.y + 0.2 };
  const center = { x: Math.floor(location.x) + 0.5, y: Math.floor(location.y), z: Math.floor(location.z) + 0.5 };
  for (const dy of [0, 1, -1]) {
    const spots = DISMOUNT_OFFSETS.map(([dx, dz]) => ({ x: center.x + dx, y: center.y + dy, z: center.z + dz }));
    spots.sort((a, b) => distanceSquared(a, owner.location) - distanceSquared(b, owner.location));
    for (const spot of spots) {
      if (!dryCampFooting(dimension, spot)) continue;
      const direction = { x: spot.x - from.x, y: spot.y + 0.2 - from.y, z: spot.z - from.z };
      const obstruction = dimension.getBlockFromRay(from, direction, {
        maxDistance: Math.hypot(direction.x, direction.y, direction.z), includeLiquidBlocks: true,
      });
      if (!obstruction) return spot;
    }
  }
  return undefined;
}

export async function dismountMinecartRider(player, dog, cart) {
  if (!player.isValid || !dog.isValid || !cart.isValid
    || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== player.id
    || dog.getComponent("minecraft:riding")?.entityRidingOn?.id !== cart.id) return false;
  const seat = cart.getComponent("minecraft:rideable");
  const spot = exitNear(dog, player);
  if (!seat || !spot) return false;
  // On retail Bedrock the native minecart can retain its rider after ejectRider.
  // Move the original rider clear of the cart and verify the dismount.
  seat.ejectRider(dog);
  if (!dog.tryTeleport(spot, { checkForBlocks: true, keepVelocity: false })) return false;
  await system.waitTicks(2);
  return dog.isValid && !dog.getComponent("minecraft:riding");
}

export function installMinecartExit() {
  world.beforeEvents.playerInteractWithEntity.subscribe((event) => {
    if (event.cancel || event.itemStack) return;
    const { player, target } = event;
    const cart = target.typeId === MINECART ? target : target.typeId === YORKIE
      ? target.getComponent("minecraft:riding")?.entityRidingOn : undefined;
    if (cart?.typeId !== MINECART) return;
    const dog = target.typeId === YORKIE ? target : cart.getComponent("minecraft:rideable")?.getRiders()
      .find((rider) => rider.typeId === YORKIE);
    if (dog?.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== player.id) return;

    // The empty-hand command helps him out without toggling his sit order.
    event.cancel = true;
    system.run(async () => {
      try {
        if (await dismountMinecartRider(player, dog, cart) && player.isValid) {
          player.onScreenDisplay.setActionBar({ translate: "mushroom.minecart.exited" });
        }
      } catch (error) {
        if (!(error instanceof InvalidEntityError)) throw error;
      }
    });
  });
}

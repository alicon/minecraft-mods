import { InvalidEntityError, system, world } from "@minecraft/server";
import { YORKIE } from "./yorkie.js";

const MINECART = "minecraft:minecart";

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
    system.run(() => {
      try {
        if (!player.isValid || !dog.isValid || !cart.isValid
          || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== player.id
          || dog.getComponent("minecraft:riding")?.entityRidingOn.id !== cart.id) return;
        const seat = cart.getComponent("minecraft:rideable");
        if (!seat) return;
        seat.ejectRider(dog);
        player.onScreenDisplay.setActionBar({ translate: "mushroom.minecart.exited" });
      } catch (error) {
        if (!(error instanceof InvalidEntityError)) throw error;
      }
    });
  });
}

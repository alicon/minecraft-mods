import { InvalidEntityError, system, world } from "@minecraft/server";
import { YORKIE } from "./yorkie.js";

export function installMinecartExit() {
  world.beforeEvents.playerInteractWithEntity.subscribe((event) => {
    const { player, target: dog } = event;
    if (event.cancel || event.itemStack || dog.typeId !== YORKIE
      || dog.getComponent("minecraft:is_tamed")?.tamedToPlayerId !== player.id) return;
    const cart = dog.getComponent("minecraft:riding")?.entityRidingOn;
    if (cart?.typeId !== "minecraft:minecart") return;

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

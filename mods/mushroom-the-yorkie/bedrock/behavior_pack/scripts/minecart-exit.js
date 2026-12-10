import { world } from "@minecraft/server";
import { YORKIE, storage } from "./yorkie.js";

export function installMinecartExit() {
  world.afterEvents.dataDrivenEntityTrigger.subscribe(({ entity: dog }) => {
    const cart = dog.getComponent("minecraft:riding")?.entityRidingOn;
    if (cart?.typeId !== "minecraft:minecart") return;
    const seat = cart.getComponent("minecraft:rideable");
    if (!seat) return;
    seat.ejectRider(dog);
    const owner = dog.getComponent("minecraft:is_tamed")?.tamedToPlayer;
    if (owner?.isValid) owner.onScreenDisplay.setActionBar({ translate: "mushroom.minecart.exited" });
  }, { entityTypes: [YORKIE], eventTypes: [storage("leave_minecart")] });
}

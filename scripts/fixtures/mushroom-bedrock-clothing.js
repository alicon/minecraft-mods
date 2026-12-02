import { BlockVolume, EquipmentSlot, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const swimTop = "mushroom_yorkie:hot_pink_swim_top";
const swimBottoms = "mushroom_yorkie:hot_pink_swim_bottoms";
const hoodie = "mushroom_yorkie:striped_winter_hoodie";
const tee = "mushroom_yorkie:mushroom_t_shirt";

function equip(player, item, slot) {
  const equipment = player.getComponent("minecraft:equippable");
  if (!equipment.setEquipment(slot, new ItemStack(item)) || equipment.getEquipment(slot)?.typeId !== item) {
    throw new Error(`${player.name} could not equip ${item} in ${slot}`);
  }
  if (equipment.totalArmor !== 0 || equipment.totalToughness !== 0) {
    throw new Error(`${item} gives armor protection`);
  }
}

world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const dimension = world.getDimension("overworld");
    const from = { x: 25, y: 230, z: 25 };
    const to = { x: 39, y: 234, z: 39 };
    await world.tickingAreaManager.createTickingArea("mushroom_clothing_test", { dimension, from, to });
    dimension.fillBlocks(new BlockVolume(from, { ...to, y: from.y }), "minecraft:grass_block");
    dimension.fillBlocks(new BlockVolume({ ...from, y: from.y + 1 }, to), "minecraft:air");

    const swimmer = spawnSimulatedPlayer({ dimension, x: 28.5, y: 231, z: 30.5 }, "ClothingSwimmer", GameMode.Survival);
    const guest = spawnSimulatedPlayer({ dimension, x: 30.5, y: 231, z: 30.5 }, "ClothingGuest", GameMode.Survival);
    await system.waitTicks(5);
    equip(swimmer, swimBottoms, EquipmentSlot.Legs);
    equip(swimmer, swimTop, EquipmentSlot.Chest);
    equip(guest, hoodie, EquipmentSlot.Chest);

    equip(guest, tee, EquipmentSlot.Chest);
    const guestEquipment = guest.getComponent("minecraft:equippable");
    const swimmerEquipment = swimmer.getComponent("minecraft:equippable");
    if (swimmerEquipment.getEquipment(EquipmentSlot.Chest)?.typeId !== swimTop
        || swimmerEquipment.getEquipment(EquipmentSlot.Legs)?.typeId !== swimBottoms
        || guestEquipment.getEquipment(EquipmentSlot.Legs)) {
      throw new Error("Changing one player's shirt changed another player or the wrong slot");
    }
    swimmer.disconnect();
    guest.disconnect();
    console.warn("MUSHROOM_CLOTHING_PASS");
  } catch (error) {
    console.error(`MUSHROOM_TEST_FAIL ${error.message ?? error}\n${error.stack ?? ""}`);
  }
});

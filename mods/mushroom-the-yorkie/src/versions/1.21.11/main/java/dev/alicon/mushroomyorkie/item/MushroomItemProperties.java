package dev.alicon.mushroomyorkie.item;

import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import net.minecraft.core.component.DataComponents;
import net.minecraft.resources.ResourceKey;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.equipment.EquipmentAsset;
import net.minecraft.world.item.equipment.EquipmentAssets;
import net.minecraft.world.item.equipment.Equippable;

final class MushroomItemProperties {
	private MushroomItemProperties() {
	}

	static Item.Properties withId(Item.Properties properties, ResourceKey<Item> key) {
		return properties.setId(key);
	}

	static <T extends Entity> Item.Properties spawnEgg(Item.Properties properties, EntityType<T> entityType) {
		return properties.spawnEgg(entityType);
	}

	static Item clothing(Item.Properties properties, EquipmentSlot slot, String name) {
		ResourceKey<EquipmentAsset> asset = ResourceKey.create(EquipmentAssets.ROOT_ID, MushroomTheYorkie.id(name));
		return new Item(properties.component(DataComponents.EQUIPPABLE, Equippable.builder(slot)
				.setAsset(asset)
				.setEquipSound(SoundEvents.ARMOR_EQUIP_LEATHER)
				.setAllowedEntities(EntityType.PLAYER)
				.setDispensable(false)
				.setDamageOnHurt(false)
				.build()));
	}
}

package dev.alicon.mushroomyorkie.item;

import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import net.minecraft.core.Holder;
import net.minecraft.resources.ResourceKey;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.ArmorItem;
import net.minecraft.world.item.ArmorMaterial;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.crafting.Ingredient;

import java.util.List;
import java.util.Map;

final class MushroomItemProperties {
	private MushroomItemProperties() {
	}

	static Item.Properties withId(Item.Properties properties, ResourceKey<Item> key) {
		return properties;
	}

	static <T extends Entity> Item.Properties spawnEgg(Item.Properties properties, EntityType<T> entityType) {
		return properties;
	}

	static Item clothing(Item.Properties properties, EquipmentSlot slot, String name) {
		ArmorItem.Type type = switch (slot) {
			case CHEST -> ArmorItem.Type.CHESTPLATE;
			case LEGS -> ArmorItem.Type.LEGGINGS;
			default -> throw new IllegalArgumentException("Unsupported clothing slot: " + slot);
		};
		ArmorMaterial fabric = new ArmorMaterial(Map.of(), 0, SoundEvents.ARMOR_EQUIP_LEATHER,
				() -> Ingredient.EMPTY, List.of(new ArmorMaterial.Layer(MushroomTheYorkie.id(name))), 0, 0);
		return new ArmorItem(Holder.direct(fabric), type, properties);
	}
}

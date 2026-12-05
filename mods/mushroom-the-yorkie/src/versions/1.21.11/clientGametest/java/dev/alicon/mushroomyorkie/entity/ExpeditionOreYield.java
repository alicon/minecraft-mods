package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.util.HashMap;
import java.util.Map;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.Items;

/** Ground pickups measure ore acquired during the run, including ore used in crafting. */
final class ExpeditionOreYield {
	private static final Map<String, Item> ORES = Map.of("diamond", Items.DIAMOND, "redstone", Items.REDSTONE,
			"iron", Items.RAW_IRON, "gold", Items.RAW_GOLD, "lapis", Items.LAPIS_LAZULI,
			"copper", Items.RAW_COPPER, "coal", Items.COAL);

	private ExpeditionOreYield() {}

	static Map<String, Integer> snapshot(ServerPlayer owner) {
		var values = new HashMap<String, Integer>();
		ORES.forEach((name, ore) -> values.put(name, owner.getStats().getValue(Stats.ITEM_PICKED_UP.get(ore))));
		return values;
	}

	static JsonObject collected(ServerPlayer owner, Map<String, Integer> before) {
		var counts = new JsonObject();
		snapshot(owner).forEach((name, count) -> counts.addProperty(name, Math.max(0, count - before.get(name))));
		return counts;
	}
}

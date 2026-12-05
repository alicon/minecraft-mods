package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.io.IOException;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;

enum ExpeditionBenchmarkStart {
	NETHER_ENTRY("nether-entry", "nether-powder", "nether", Level.NETHER),
	POST_BLAZE("post-blaze", "stronghold", "gather-eyes", Level.OVERWORLD),
	IRON_SMELT("iron-smelt", "prepared-smelt", "iron", Level.OVERWORLD);

	final String id;
	final String stage;
	final String phase;
	final ResourceKey<Level> dimension;

	ExpeditionBenchmarkStart(String id, String stage, String phase, ResourceKey<Level> dimension) {
		this.id = id;
		this.stage = stage;
		this.phase = phase;
		this.dimension = dimension;
	}

	static ExpeditionBenchmarkStart named(String id) throws IOException {
		for (var start : values()) {
			if (start.id.equals(id)) return start;
		}
		throw new IOException("Unknown assisted benchmark start");
	}

	static ExpeditionBenchmarkStart read(JsonObject manifest) throws IOException {
		if (!manifest.has("benchmark_start")) return null;
		if (!manifest.get("benchmark_start").isJsonPrimitive()) {
			throw new IOException("Expected the assisted benchmark start identifier");
		}
		var start = named(manifest.get("benchmark_start").getAsString());
		var campaign = manifest.getAsJsonObject("campaign");
		if (!new JsonPrimitive("assisted").equals(manifest.get("origin"))
				|| manifest.has("continuation") || manifest.has("provision") || !manifest.has("dogPosition")
				|| campaign == null || !new JsonPrimitive(start.stage).equals(campaign.get("stage"))
				|| !new JsonPrimitive(start.phase).equals(campaign.get("phase"))) {
			throw new IOException("Expected an assisted campaign manifest for " + start.id);
		}
		return start;
	}

	void verify(ServerPlayer owner, MushroomYorkieEntity dog) {
		if (this == IRON_SMELT) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.RAW_IRON) != 3 || inventory.countItem(Items.COAL) != 1
					|| inventory.countItem(Items.IRON_INGOT) != 0 || inventory.countItem(Items.WHITE_BED) != 1) {
				throw new AssertionError("The prepared furnace rung needs three raw iron, fuel, and a bed before smelting");
			}
			return;
		}
		if (!ExpeditionCampaignCheckpoint.readyForNether(owner, dog)
				|| owner.getInventory().countItem(Items.IRON_PICKAXE) == 0
				|| owner.getInventory().countItem(Items.SHIELD) == 0
				|| owner.getInventory().countItem(Items.WATER_BUCKET) == 0) {
			throw new AssertionError("Expected the owner and equipped original companion to reopen with expedition gear");
		}
		var stats = owner.getStats();
		var inventory = owner.getInventory();
		if (this == NETHER_ENTRY && (inventory.countItem(Items.BLAZE_ROD) != 0
				|| inventory.countItem(Items.BLAZE_POWDER) != 0
				|| stats.getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) != 0
				|| stats.getValue(Stats.ITEM_CRAFTED.get(Items.BLAZE_POWDER)) != 0)) {
			throw new AssertionError("Expected the Nether-entry start before earning blaze supplies");
		}
		if (this == POST_BLAZE && (inventory.countItem(Items.BLAZE_POWDER) < ExpeditionSurvivalVictory.STRONGHOLD_EYES
				|| inventory.countItem(Items.ENDER_PEARL) < ExpeditionSurvivalVictory.STRONGHOLD_EYES
				|| inventory.countItem(Items.ENDER_EYE) != 0
				|| stats.getValue(Stats.ITEM_CRAFTED.get(Items.ENDER_EYE)) != 0
				|| stats.getValue(Stats.ITEM_USED.get(Items.ENDER_EYE)) != 0)) {
			throw new AssertionError("Expected the post-blaze start with ingredients and no previously crafted or thrown Eyes");
		}
	}
}

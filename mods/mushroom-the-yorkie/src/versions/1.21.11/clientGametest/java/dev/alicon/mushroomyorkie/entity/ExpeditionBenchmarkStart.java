package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.util.List;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

enum ExpeditionBenchmarkStart {
	NETHER_ENTRY("nether-entry", "nether-powder", "nether", Level.NETHER),
	NETHER_RETURN("return-with-blaze-rod", "prepared-nether-portal", "nether", Level.NETHER),
	FORTRESS_SCOUT("locate-nether-fortress", "prepared-fortress", "nether", Level.NETHER),
	FORTRESS_HUNT("earn-blaze-rod", "prepared-fortress", "nether", Level.NETHER),
	POST_BLAZE("post-blaze", "stronghold", "gather-eyes", Level.OVERWORLD),
	ADOPT("adopt-mushroom", "prepared-adoption", "starter", Level.OVERWORLD),
	BED("craft-bed", "starter", new Recipe(Items.WHITE_BED, 1, true,
			List.of(new ItemStack(Items.WHITE_WOOL, 3), new ItemStack(Items.OAK_PLANKS, 3)))),
	WOOD("gather-wood", "prepared-starter-gather", "stone", Level.OVERWORLD),
	COBBLESTONE("mine-cobblestone", "prepared-starter-gather", "stone", Level.OVERWORLD),
	FIND_IRON("find-exposed-iron", "prepared-iron-vein", "iron", Level.OVERWORLD),
	MINE_IRON("mine-three-iron", "prepared-iron-vein", "iron", Level.OVERWORLD),
	RETURN_IRON("return-iron-to-camp", "prepared-iron-field", "iron", Level.OVERWORLD),
	FILL_BUCKET("fill-water-bucket", "prepared-iron-field", "iron", Level.OVERWORLD),
	IRON_SMELT("iron-smelt", "prepared-smelt", "iron", Level.OVERWORLD),
	PORTAL_LIGHT("light-nether-portal", "prepared-nether-portal", "portal-site", Level.OVERWORLD),
	PORTAL_CROSS("cross-nether-portal", "prepared-nether-portal", "portal-site", Level.OVERWORLD),
	PORTAL_SITE("find-dry-portal-site", "prepared-portal-bank", "iron", Level.OVERWORLD),
	PORTAL_CAST("cast-portal-frame", "prepared-portal-bank", "portal-site", Level.OVERWORLD),
	PORTAL_OBSIDIAN("gather-portal-obsidian", "prepared-portal-bank", "portal-site", Level.OVERWORLD),
	WOODEN_PICKAXE("craft-wooden-pickaxe", "stone", new Recipe(Items.WOODEN_PICKAXE, 1, true,
			List.of(new ItemStack(Items.OAK_PLANKS, 3), new ItemStack(Items.STICK, 2)))),
	STONE_PICKAXE("craft-stone-pickaxe", "stone", new Recipe(Items.STONE_PICKAXE, 1, true,
			List.of(new ItemStack(Items.COBBLESTONE, 3), new ItemStack(Items.STICK, 2)))),
	STONE_AXE("craft-stone-axe", "stone", new Recipe(Items.STONE_AXE, 1, true,
			List.of(new ItemStack(Items.COBBLESTONE, 3), new ItemStack(Items.STICK, 2)))),
	IRON_PICKAXE("craft-iron-pickaxe", "iron", new Recipe(Items.IRON_PICKAXE, 1, true,
			List.of(new ItemStack(Items.IRON_INGOT, 3), new ItemStack(Items.STICK, 2)))),
	BUCKET("craft-bucket", "iron", new Recipe(Items.BUCKET, 1, true,
			List.of(new ItemStack(Items.IRON_INGOT, 3)))),
	SHIELD("craft-shield", "iron", new Recipe(Items.SHIELD, 1, true,
			List.of(new ItemStack(Items.IRON_INGOT), new ItemStack(Items.OAK_PLANKS, 6)))),
	BLAZE_POWDER("craft-blaze-powder", "nether-returned", new Recipe(Items.BLAZE_POWDER,
			ExpeditionSurvivalVictory.STRONGHOLD_EYES, false,
			List.of(new ItemStack(Items.BLAZE_ROD, ExpeditionSurvivalVictory.STRONGHOLD_EYES / 2)))),
	ENDER_EYES("craft-ender-eyes", "gather-eyes", new Recipe(Items.ENDER_EYE,
			ExpeditionSurvivalVictory.STRONGHOLD_EYES, false,
			List.of(new ItemStack(Items.BLAZE_POWDER, ExpeditionSurvivalVictory.STRONGHOLD_EYES),
					new ItemStack(Items.ENDER_PEARL, 16),
					new ItemStack(Items.ENDER_PEARL, ExpeditionSurvivalVictory.STRONGHOLD_EYES - 16)))),
	END_ACTIVATE("activate-end-portal", "prepared-end-portal", "cross-end", Level.OVERWORLD),
	END_CROSS("enter-end-together", "prepared-end-portal", "cross-end", Level.OVERWORLD),
	STRONGHOLD_FIND("locate-stronghold", "prepared-stronghold", "follow-eyes", Level.OVERWORLD),
	STRONGHOLD_ROOM("reach-portal-room", "prepared-stronghold", "descend-stronghold", Level.OVERWORLD),
	END_OPEN_CRYSTALS("clear-open-crystals", "prepared-end-arena", "end-crystals", Level.END),
	END_CAGED_CRYSTALS("clear-caged-crystals", "prepared-end-arena", "end-crystals", Level.END),
	END_ALL_CRYSTALS("clear-end-crystals", "prepared-end-arena", "end-crystals", Level.END),
	END_DRAGON("defeat-ender-dragon", "prepared-end-arena", "end-dragon", Level.END),
	END_HOME("return-home-with-mushroom", "prepared-end-arena", "end-return", Level.END),
	END_SHELTER("shelter-mushroom-in-end", "prepared-end-camp", "end-camp", Level.END),
	END_SURFACE("reach-end-island-surface", "prepared-end-camp", "end-surface", Level.END),
	END_KIT("prepare-end-kit", "prepared-end-kit", "arm-for-end", Level.OVERWORLD);

	final String id;
	final String stage;
	final String phase;
	final ResourceKey<Level> dimension;
	final Recipe recipe;

	ExpeditionBenchmarkStart(String id, String stage, String phase, ResourceKey<Level> dimension) {
		this(id, stage, phase, dimension, null);
	}

	ExpeditionBenchmarkStart(String id, String phase, Recipe recipe) {
		this(id, "prepared-craft", phase, Level.OVERWORLD, recipe);
	}

	ExpeditionBenchmarkStart(String id, String stage, String phase, ResourceKey<Level> dimension, Recipe recipe) {
		this.id = id;
		this.stage = stage;
		this.phase = phase;
		this.dimension = dimension;
		this.recipe = recipe;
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
				|| manifest.has("continuation") || manifest.has("provision")
				|| !start.beforeAdoption() && !manifest.has("dogPosition")
				|| campaign == null || !new JsonPrimitive(start.stage).equals(campaign.get("stage"))
				|| !new JsonPrimitive(start.phase).equals(campaign.get("phase"))) {
			throw new IOException("Expected an assisted campaign manifest for " + start.id);
		}
		return start;
	}

	void verify(ServerPlayer owner, MushroomYorkieEntity dog) {
		if (endCampRung()) {
			if (dog.isOrderedToSit() != (this == END_SURFACE) || owner.getInventory().countItem(Items.WHITE_BED) != 1) {
				throw new AssertionError("Expected the End camp readiness and carried bed for the selected rung");
			}
			return;
		}
		if (endArenaRung()) {
			ExpeditionEndCrystalClientScenario.verifyPreparedArena(owner, dog, this);
			return;
		}
		if (strongholdRung()) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.ENDER_EYE) != 12 || inventory.countItem(Items.WHITE_BED) != 1
					|| owner.getStats().getValue(Stats.ITEM_USED.get(Items.ENDER_EYE)) != 0) {
				throw new AssertionError("Expected the starting Eyes and bed before the stronghold rung");
			}
			return;
		}
		if (endPortalRung()) {
			var center = owner.blockPosition().north(3);
			if (owner.level().getBlockState(center).is(Blocks.END_PORTAL) != (this == END_CROSS)
					|| owner.getInventory().countItem(Items.ENDER_EYE) != (this == END_ACTIVATE ? 2 : 0)
					|| owner.getInventory().countItem(Items.WHITE_BED) != 1) {
				throw new AssertionError("Expected the recorded End portal and inventory before its own rung");
			}
			return;
		}
		if (this == END_KIT) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.BOW) != 0 || inventory.countItem(Items.ARROW) != 84
					|| inventory.countItem(Items.WHITE_BED) != 1 || inventory.countItem(Items.WATER_BUCKET) != 2) {
				throw new AssertionError("The prepared combat kit starts before the bow and final arrows are made");
			}
			return;
		}
		if (portalBankRung()) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.WATER_BUCKET) != 1 || inventory.countItem(Items.WHITE_BED) != 1
					|| inventory.countItem(Items.OBSIDIAN) != 0 || dog.isOrderedToSit()) {
				throw new AssertionError("The prepared lava bank requires one water bucket, a bed, and no carried obsidian");
			}
			return;
		}
		if (beforeAdoption() && (dog != null || owner.getInventory().countItem(ModItems.FIELD_GUIDE) != 0)) {
			throw new AssertionError("The prepared starter must precede adoption");
		}
		if (this == ADOPT) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.WHITE_BED) != 1 || inventory.countItem(Items.MUTTON) != 5
					|| !owner.level().getBlockState(owner.blockPosition().south(2)).is(Blocks.RED_BED)) {
				throw new AssertionError("The prepared adoption needs a camp bed and food for Mushroom");
			}
			return;
		}
		if (starterGatherRung()) {
			var inventory = owner.getInventory();
			boolean stocked = this == WOOD ? inventory.countItem(Items.WOODEN_AXE) == 1
					&& inventory.countItem(Items.OAK_LOG) == 0 : inventory.countItem(Items.WOODEN_PICKAXE) == 1
					&& inventory.countItem(Items.COBBLESTONE) == 0;
			if (!stocked || inventory.countItem(Items.WHITE_BED) != 1) {
				throw new AssertionError("The gather rung needs its tool and a bed before collecting materials");
			}
			return;
		}
		if (portalRung()) {
			var opening = owner.blockPosition().north(3);
			for (int x = -1; x <= 2; x++) {
				for (int y = -1; y <= 3; y++) {
					var state = owner.level().getBlockState(opening.offset(x, y, 0));
					boolean border = x < 0 || x > 1 || y < 0 || y > 2;
					boolean correct = border ? state.is(Blocks.OBSIDIAN)
							: this == PORTAL_CROSS ? state.is(Blocks.NETHER_PORTAL) : state.isAir();
					if (!correct) throw new AssertionError("The prepared portal frame does not match " + id);
				}
			}
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.WHITE_BED) != 1 || dog.isOrderedToSit()
					|| inventory.countItem(Items.FLINT_AND_STEEL) != (this == PORTAL_LIGHT ? 1 : 0)
					|| !ExpeditionCampaignCheckpoint.readyForNether(owner, dog)) {
				throw new AssertionError("Expected portal supplies and the original following Mushroom");
			}
			return;
		}
		if (ironVeinRung()) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.STONE_PICKAXE) != 1 || inventory.countItem(Items.RAW_IRON) != 0
					|| inventory.countItem(Items.WHITE_BED) != 1
					|| owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.IRON_ORE)) != 0) {
				throw new AssertionError("The prepared vein rung starts before finding or mining iron");
			}
			return;
		}
		if (ironFieldRung()) {
			var inventory = owner.getInventory();
			if (inventory.countItem(Items.WHITE_BED) != 1
					|| (this == RETURN_IRON ? inventory.countItem(Items.RAW_IRON) != 3
						: inventory.countItem(Items.BUCKET) != 1 || inventory.countItem(Items.WATER_BUCKET) != 0)) {
				throw new AssertionError("The prepared field rung is missing its starting supplies");
			}
			return;
		}
		if (recipe != null) {
			var inventory = owner.getInventory();
			if (inventory.countItem(recipe.result()) != 0 || inventory.countItem(Items.WHITE_BED) != (this == BED ? 0 : 1)
					|| !retainsRecipePrerequisites(owner)
					|| crafted(owner) != 0 || recipe.ingredients().stream().map(ItemStack::getItem).distinct()
							.anyMatch(item -> inventory.countItem(item) != recipe.ingredients().stream()
									.filter(stack -> stack.is(item)).mapToInt(ItemStack::getCount).sum())) {
				throw new AssertionError("Expected exactly the ingredients, a bed, and no crafted result for " + id);
			}
			return;
		}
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
		if (this == NETHER_RETURN && (inventory.countItem(Items.BLAZE_ROD) != ExpeditionSurvivalVictory.STRONGHOLD_EYES / 2
				|| inventory.countItem(Items.WHITE_BED) != 1)) {
			throw new AssertionError("Expected the full supply of blaze rods and a bed before returning to the Overworld");
		}
		if ((this == NETHER_ENTRY || fortressRung()) && (inventory.countItem(Items.BLAZE_ROD) != 0
				|| inventory.countItem(Items.BLAZE_POWDER) != 0
				|| stats.getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) != 0
				|| stats.getValue(Stats.ITEM_CRAFTED.get(Items.BLAZE_POWDER)) != 0
				|| fortressRung() && inventory.countItem(Items.WHITE_BED) != 1)) {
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

	boolean portalRung() {
		return this == PORTAL_LIGHT || this == PORTAL_CROSS;
	}

	boolean endPortalRung() {
		return this == END_ACTIVATE || this == END_CROSS;
	}

	boolean endArenaRung() {
		return this == END_OPEN_CRYSTALS || this == END_CAGED_CRYSTALS || this == END_ALL_CRYSTALS
				|| this == END_DRAGON || this == END_HOME;
	}

	boolean endCampRung() {
		return this == END_SHELTER || this == END_SURFACE;
	}

	int stockUndergroundTorches(ServerPlayer owner) {
		if (!strongholdRung() && !endPortalRung() && !ironVeinRung()) return 0;
		var inventory = owner.getInventory();
		int present = inventory.countItem(Items.TORCH);
		int missing = Math.max(0, Items.TORCH.getDefaultMaxStackSize() - present);
		if (missing > 0) inventory.add(new ItemStack(Items.TORCH, missing));
		int packed = inventory.countItem(Items.TORCH);
		if (packed < present + missing) throw new AssertionError("The underground fixture needs room for its torch stack");
		return packed;
	}

	boolean strongholdRung() {
		return this == STRONGHOLD_FIND || this == STRONGHOLD_ROOM;
	}

	boolean portalBankRung() {
		return this == PORTAL_SITE || this == PORTAL_CAST || this == PORTAL_OBSIDIAN;
	}

	boolean fortressRung() {
		return this == FORTRESS_SCOUT || this == FORTRESS_HUNT;
	}

	boolean beforeAdoption() {
		return this == BED || this == ADOPT;
	}

	boolean starterGatherRung() {
		return this == WOOD || this == COBBLESTONE;
	}

	boolean ironVeinRung() {
		return this == FIND_IRON || this == MINE_IRON;
	}

	boolean ironFieldRung() {
		return this == RETURN_IRON || this == FILL_BUCKET;
	}

	boolean retainsRecipePrerequisites(ServerPlayer owner) {
		return this != STONE_PICKAXE || owner.getInventory().countItem(Items.FURNACE) > 0;
	}

	int crafted(ServerPlayer owner) {
		return owner.getStats().getValue(Stats.ITEM_CRAFTED.get(recipe.result()));
	}

	record Recipe(Item result, int count, boolean table, List<ItemStack> ingredients) {
		String resultId() {
			return BuiltInRegistries.ITEM.getKey(result).toString();
		}
	}
}

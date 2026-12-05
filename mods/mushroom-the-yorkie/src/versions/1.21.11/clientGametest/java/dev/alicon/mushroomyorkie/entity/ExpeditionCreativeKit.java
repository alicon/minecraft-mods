package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.registries.Registries;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.util.RandomSource;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.alchemy.PotionContents;
import net.minecraft.world.item.alchemy.Potions;
import net.minecraft.world.item.enchantment.Enchantments;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.entity.ChestBlockEntity;

/** Supplies only disposable creative-suite Survival starts. */
record ExpeditionCreativeKit(String id, String scenario, long roll, Path report) {
	private static final Set<String> PICKED_KITS = Set.of("explorer", "deep-miner", "adventurer", "random-loot", "pyro", "diver-shell", "diver-respiration");

	static ExpeditionCreativeKit read(String stage, Path report, boolean restoredOrLive) {
		String id = System.getenv("MUSHROOM_EXPEDITION_KIT_ID");
		if (id == null || id.isEmpty()) return new ExpeditionCreativeKit(null, stage, 0, report);
		String scenario = System.getenv("MUSHROOM_EXPEDITION_KIT_SCENARIO");
		if (restoredOrLive || !PICKED_KITS.contains(id) || scenario == null
				|| !scenario.matches("(?:creative|strip-mining)-[a-z0-9-]{1,55}")
				|| "pyro".equals(id) != "forest-fire".equals(stage)
				|| id.startsWith("diver-") != "deep-dive".equals(stage)
				|| !Set.of("stone", "cave-expedition", "strip-mining", "path-handoff", "forest-fire", "deep-dive").contains(stage)) {
			throw new IllegalArgumentException("A starter kit requires a fresh assisted creative scenario");
		}
		return new ExpeditionCreativeKit(id, scenario, Long.parseLong(System.getenv("MUSHROOM_EXPEDITION_KIT_ROLL")), report);
	}

	void optional(ServerPlayer owner) {
		if (id != null) supply(owner, null, List.of());
	}

	void supply(ServerPlayer owner, String defaultId, List<ItemStack> defaultLoadout) {
		List<ItemStack> loadout = id == null ? defaultLoadout : loadout(owner);
		boolean chestDelivery = "random-loot".equals(id);
		var receipt = new JsonObject();
		receipt.addProperty("kit_id", id == null ? defaultId : id);
		receipt.addProperty("scenario", scenario);
		receipt.addProperty("kit_roll", Long.toString(roll));
		receipt.addProperty("origin", "assisted");
		receipt.addProperty("delivery", chestDelivery ? "chest" : "inventory");
		if (chestDelivery) {
			BlockPos pos = placeChest(owner, loadout);
			var coordinates = new JsonArray();
			coordinates.add(pos.getX());
			coordinates.add(pos.getY());
			coordinates.add(pos.getZ());
			receipt.add("chest", coordinates);
		} else {
			for (ItemStack item : loadout) {
				if (!owner.getInventory().add(item.copy())) throw new IllegalStateException("Creative kit did not fit");
			}
			if (id != null && id.startsWith("diver-")) {
				var helmet = diveHelmet(owner);
				owner.setItemSlot(EquipmentSlot.HEAD, helmet);
				receipt.add("head_equipment", itemReceipt(helmet));
			}
			if ("deep-miner".equals(id)) {
				owner.setItemSlot(EquipmentSlot.HEAD, new ItemStack(Items.IRON_HELMET));
				owner.setItemSlot(EquipmentSlot.CHEST, new ItemStack(Items.IRON_CHESTPLATE));
				owner.setItemSlot(EquipmentSlot.LEGS, new ItemStack(Items.IRON_LEGGINGS));
				owner.setItemSlot(EquipmentSlot.FEET, new ItemStack(Items.IRON_BOOTS));
				var armor = new JsonArray();
				for (Item item : List.of(Items.IRON_HELMET, Items.IRON_CHESTPLATE, Items.IRON_LEGGINGS, Items.IRON_BOOTS)) {
					armor.add(BuiltInRegistries.ITEM.getKey(item).toString());
				}
				receipt.add("armor", armor);
			}
		}
		var items = new JsonArray();
		for (ItemStack stack : loadout) items.add(itemReceipt(stack));
		receipt.add("items", items);
		try {
			Files.writeString(report.resolve("creative-kit.json"), receipt.toString());
		} catch (IOException error) {
			throw new UncheckedIOException(error);
		}
		System.out.printf("Expedition creative kit ready: id=%s origin=assisted delivery=%s%n",
				receipt.get("kit_id").getAsString(), receipt.get("delivery").getAsString());
	}

	static List<ItemStack> pyroGear() {
		return List.of(new ItemStack(Items.FLINT_AND_STEEL), new ItemStack(Items.LAVA_BUCKET),
				new ItemStack(Items.FIRE_CHARGE, 8), new ItemStack(Items.WATER_BUCKET),
				new ItemStack(Items.IRON_AXE), new ItemStack(Items.COOKED_BEEF, 12));
	}

	private static JsonObject itemReceipt(ItemStack stack) {
		var item = new JsonObject();
		item.addProperty("id", BuiltInRegistries.ITEM.getKey(stack.getItem()).toString());
		item.addProperty("count", stack.getCount());
		if (!stack.getEnchantments().isEmpty()) {
			var enchantments = new JsonObject();
			for (var entry : stack.getEnchantments().entrySet()) {
				var key = entry.getKey().unwrapKey().orElseThrow();
				enchantments.addProperty(key.identifier().toString(), entry.getIntValue());
			}
			item.add("enchantments", enchantments);
		}
		return item;
	}

	private ItemStack diveHelmet(ServerPlayer owner) {
		if ("diver-shell".equals(id)) return new ItemStack(Items.TURTLE_HELMET);
		var helmet = new ItemStack(Items.IRON_HELMET);
		helmet.enchant(owner.level().registryAccess().lookupOrThrow(Registries.ENCHANTMENT)
				.getOrThrow(Enchantments.RESPIRATION), 3);
		return helmet;
	}

	static List<ItemStack> divingGear() {
		return List.of(new ItemStack(Items.OAK_DOOR, 4), new ItemStack(Items.OAK_SIGN, 2),
				new ItemStack(Items.OAK_FENCE_GATE, 2), new ItemStack(Items.OAK_TRAPDOOR, 2), new ItemStack(Items.LADDER, 4),
				PotionContents.createItemStack(Items.POTION, Potions.WATER_BREATHING),
				new ItemStack(Items.IRON_PICKAXE), new ItemStack(Items.COOKED_COD, 16),
				new ItemStack(Items.SEA_LANTERN, 8), new ItemStack(Items.KELP, 4));
	}

	private List<ItemStack> loadout(ServerPlayer owner) {
		if ("pyro".equals(id)) return pyroGear();
		if (id.startsWith("diver-")) return divingGear();
		// Every kit brings enough food, spare footing, and tools to attempt the
		// selected skill. The specialist gear and loot vary above that floor.
		var items = new ArrayList<>(List.of(
				new ItemStack(Items.IRON_SHOVEL), new ItemStack(Items.IRON_SWORD), new ItemStack(Items.SHIELD),
				new ItemStack(Items.WATER_BUCKET), new ItemStack(Items.COBBLESTONE, 16), new ItemStack(Items.STICK, 12),
				new ItemStack(Items.OAK_BOAT), new ItemStack(Items.COAL, 8)));
		items.add("deep-miner".equals(id) ? miningPick(owner) : new ItemStack(Items.IRON_PICKAXE));
		var random = RandomSource.create(roll ^ Long.rotateLeft(owner.level().getSeed(), 17) ^ scenario.hashCode());
		switch (id) {
			case "explorer" -> items.addAll(List.of(new ItemStack(Items.IRON_AXE), new ItemStack(Items.TORCH, 64),
					new ItemStack(Items.COOKED_BEEF, 64), new ItemStack(Items.RED_BED)));
			case "deep-miner" -> items.addAll(List.of(new ItemStack(Items.TORCH, 48), new ItemStack(Items.LADDER, 32),
					new ItemStack(Items.COOKED_BEEF, 24), new ItemStack(Items.COBBLED_DEEPSLATE, 48)));
			case "adventurer" -> items.addAll(List.of(new ItemStack(Items.BOW), new ItemStack(Items.ARROW, 32),
					new ItemStack(Items.GOLDEN_APPLE, 3), new ItemStack(Items.TORCH, 32), new ItemStack(Items.COOKED_BEEF, 32)));
			case "random-loot" -> {
				items.addAll(List.of(new ItemStack(Items.TORCH, 32 + 4 * random.nextInt(9)),
						new ItemStack(Items.COOKED_BEEF, 16 + 4 * random.nextInt(8))));
				var prizes = new ArrayList<>(List.of(Items.GOLDEN_APPLE, Items.SNOWBALL, Items.SPYGLASS, Items.HONEY_BOTTLE,
						Items.LEAD, Items.CAMPFIRE, Items.LADDER, Items.COMPASS, Items.SHIELD, Items.BOW,
						Items.ARROW, Items.IRON_AXE, Items.WHITE_BED, Items.SHEARS));
				for (int slot = 0; slot < 6; slot++) {
					Item prize = prizes.remove(random.nextInt(prizes.size()));
					items.add(new ItemStack(prize, Math.min(prize.getDefaultMaxStackSize(), 2 + random.nextInt(7))));
				}
			}
			default -> throw new IllegalArgumentException("Unknown creative kit " + id);
		}
		return items;
	}

	private ItemStack miningPick(ServerPlayer owner) {
		var pick = new ItemStack(Items.DIAMOND_PICKAXE);
		var enchantments = owner.level().registryAccess().lookupOrThrow(Registries.ENCHANTMENT);
		int variant = Math.floorMod(roll, 3);
		if (variant == 1) pick.enchant(enchantments.getOrThrow(Enchantments.EFFICIENCY), 3);
		if (variant == 2) pick.enchant(enchantments.getOrThrow(Enchantments.FORTUNE), 2);
		return pick;
	}

	private static BlockPos placeChest(ServerPlayer owner, List<ItemStack> loadout) {
		var level = owner.level();
		BlockPos feet = owner.blockPosition();
		for (var pos : BlockPos.spiralAround(feet, 3, Direction.EAST, Direction.SOUTH)) {
			if (pos.equals(feet) || !level.getBlockState(pos).isAir() || !level.getBlockState(pos.above()).isAir()
					|| !level.getBlockState(pos.below()).isFaceSturdy(level, pos.below(), Direction.UP)) continue;
			level.setBlockAndUpdate(pos, Blocks.CHEST.defaultBlockState());
			if (!(level.getBlockEntity(pos) instanceof ChestBlockEntity chest)) {
				throw new IllegalStateException("Creative kit chest was not created");
			}
			for (int slot = 0; slot < loadout.size(); slot++) chest.setItem(slot, loadout.get(slot).copy());
			chest.setChanged();
			return pos.immutable();
		}
		throw new IllegalStateException("No reachable dry space for the randomized starter chest");
	}
}

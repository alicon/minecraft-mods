package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.regex.Pattern;
import net.minecraft.core.component.DataComponents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.ItemTags;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;

/** Samples the Survival owner's state and records combat witnessed between samples. */
final class PlayerVitalMonitor {
	private static final int LOW_FOOD = 6;
	private static final int LOW_HEALTH = 10;
	private static final int STARVING_TICKS = 600;
	private static final Pattern CONTROLLER_TOKEN = Pattern.compile("[a-zA-Z0-9_-]{1,100}");

	private final Path report;
	private long starvingSince = -1;
	private String unarmedItem;

	PlayerVitalMonitor(Path report) {
		this.report = report;
	}

	void clear() {
		starvingSince = -1;
		unarmedItem = null;
	}

	void observeCombat(ServerPlayer owner) {
		var held = owner.getMainHandItem();
		if (owner.isAlive() && !owner.isCreative() && !owner.isSpectator() && !weapon(held)
				&& (owner.getInventory().contains(PlayerVitalMonitor::swordOrAxe) || swordOrAxe(owner.getOffhandItem()))) {
			unarmedItem = held.getItem().builtInRegistryHolder().key().identifier().toString();
		}
	}

	void sample(MinecraftServer server, ServerPlayer owner, long tick, MushroomViolationReport evidence) {
		if (!owner.isAlive() || owner.isCreative() || owner.isSpectator()) {
			clear();
			return;
		}
		int hunger = owner.getFoodData().getFoodLevel();
		boolean hasFood = owner.getInventory().contains(PlayerVitalMonitor::food) || food(owner.getOffhandItem());
		if (hunger > LOW_FOOD || hasFood) starvingSince = -1;
		else if (starvingSince < 0 || tick < starvingSince) starvingSince = tick;
		else if (tick - starvingSince > STARVING_TICKS) {
			evidence.recordPlayer(server, "P1-starving", "Low hunger and no edible food for more than 600 ticks", owner,
					Map.of("hunger", hunger, "ticks_without_food", tick - starvingSince));
		}
		if (unarmedItem != null) {
			evidence.recordPlayer(server, "P2-unarmed", "Fought with a non-weapon while carrying a sword or axe", owner,
					Map.of("held_item", unarmedItem));
			unarmedItem = null;
		}
		long clock = Math.floorMod(owner.level().getDayTime(), 24_000);
		if ((hunger <= LOW_FOOD || owner.getHealth() <= LOW_HEALTH) && clock >= 12_000
				&& owner.level().dimension() == Level.OVERWORLD && owner.level().canSeeSky(owner.blockPosition())
				&& !seekingShelter()) {
			evidence.recordPlayer(server, "P3-night-exposed", "Outside at night and weak or hungry with no active shelter goal", owner,
					Map.of("hunger", hunger, "health", owner.getHealth(), "day_tick", clock));
		}
	}

	private boolean seekingShelter() {
		try {
			String owner = Files.readString(report.resolve("controller-owner")).strip();
			return CONTROLLER_TOKEN.matcher(owner).matches()
					&& Files.isRegularFile(report.resolve("player-shelter-goal-" + owner));
		} catch (IOException unavailable) {
			return false;
		}
	}

	private static boolean food(ItemStack stack) {
		return !stack.isEmpty() && stack.has(DataComponents.FOOD);
	}

	private static boolean swordOrAxe(ItemStack stack) {
		return stack.is(ItemTags.SWORDS) || stack.is(ItemTags.AXES);
	}

	private static boolean weapon(ItemStack stack) {
		return swordOrAxe(stack) || stack.is(ItemTags.SPEARS) || stack.is(Items.MACE) || stack.is(Items.TRIDENT)
				|| stack.is(Items.BOW) || stack.is(Items.CROSSBOW);
	}
}

package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.ModItems;
import dev.alicon.mushroomyorkie.pet.DoggyDaycarePolicy;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/**
 * Handles Doggy Daycare care interactions (Bubble Baths, Treat Training, and visiting client pup
 * sit/stand & carry) in Java Edition with 1:1 rule parity with Bedrock.
 */
final class DoggyDaycareInteractions {
	private static final Map<UUID, DoggyDaycarePolicy.WorkerStats> WORKER_STATS = new ConcurrentHashMap<>();

	private DoggyDaycareInteractions() {}

	static boolean isBathItem(ItemStack stack) {
		return stack.is(Items.SPONGE) || stack.is(Items.WET_SPONGE)
				|| stack.is(Items.BRUSH) || stack.is(Items.WATER_BUCKET);
	}

	static DoggyDaycarePolicy.WorkerStats statsOf(UUID playerId) {
		return WORKER_STATS.getOrDefault(playerId, DoggyDaycarePolicy.WorkerStats.empty());
	}

	static InteractionResult handle(MushroomYorkieEntity yorkie, Player player, InteractionHand hand, ItemStack stack) {
		boolean eligible = yorkie.isTame() || yorkie.isDaycareClient();
		if (!eligible) {
			return null;
		}

		// Bubble Bath: works on both tamed Mushrooms and visiting daycare client pups (cancels water bucket spill!)
		if (isBathItem(stack)) {
			if (!yorkie.level().isClientSide() && yorkie.level() instanceof ServerLevel level) {
				handleBubbleBath(level, yorkie, player);
			}
			return InteractionResult.SUCCESS;
		}

		// Visiting daycare client pups: treats train without taming away from NPC owner; empty hand toggles sit/carry
		if (yorkie.isDaycareClient()) {
			if (stack.is(ModItems.YORKIE_TREAT)) {
				if (!yorkie.level().isClientSide() && yorkie.level() instanceof ServerLevel level) {
					handleTreatTraining(level, yorkie, player, stack);
				}
				return InteractionResult.SUCCESS;
			}
			if (stack.isEmpty()) {
				if (!yorkie.level().isClientSide()) {
					if (player.isSecondaryUseActive() && yorkie.isOrderedToSit()) {
						yorkie.carry.pickUp(yorkie, player);
					} else {
						yorkie.setMushroomOrderedToSit(!yorkie.isOrderedToSit());
						if (yorkie.isOrderedToSit()) {
							MushroomMovement.stopForStay(yorkie);
						}
						MushroomYorkieSounds.bark(yorkie);
						String pupName = yorkie.hasCustomName() ? yorkie.getCustomName().getString() : "Client pup";
						player.displayClientMessage(
								Component.literal(yorkie.isOrderedToSit() ? pupName + " sat down!" : pupName + " stood up!"),
								true
						);
					}
				}
				return InteractionResult.SUCCESS;
			}
			return null;
		}

		// Tamed Mushroom: crouch + Yorkie Treat runs Treat Training
		if (yorkie.isTame() && player.isShiftKeyDown() && stack.is(ModItems.YORKIE_TREAT)) {
			if (!yorkie.level().isClientSide() && yorkie.level() instanceof ServerLevel level) {
				handleTreatTraining(level, yorkie, player, stack);
			}
			return InteractionResult.SUCCESS;
		}

		return null;
	}

	private static void handleBubbleBath(ServerLevel level, MushroomYorkieEntity yorkie, Player player) {
		long day = level.getDayTime() / 24000L;
		var daily = yorkie.consumeDaycareCare(DoggyDaycarePolicy.CareTask.BATH, day);
		if (!daily.allowed()) {
			MushroomYorkieSounds.bark(yorkie);
			player.displayClientMessage(
					Component.literal("Already squeaky clean today! Try again tomorrow or care for another pup."),
					true
			);
			return;
		}

		yorkie.playSound(SoundEvents.GENERIC_SPLASH, 0.8F, 1.2F);
		yorkie.playSound(SoundEvents.WOLF_SHAKE, 0.85F, 1.3F);
		level.sendParticles(ParticleTypes.SPLASH, yorkie.getX(), yorkie.getY() + 0.4, yorkie.getZ(), 12, 0.35, 0.25, 0.35, 0.05);
		level.sendParticles(ParticleTypes.HEART, yorkie.getX(), yorkie.getY() + 0.6, yorkie.getZ(), 5, 0.3, 0.25, 0.3, 0.02);

		recordCare(player, DoggyDaycarePolicy.CareTask.BATH, day, "Bubble Bath!");
	}

	private static void handleTreatTraining(ServerLevel level, MushroomYorkieEntity yorkie, Player player, ItemStack stack) {
		long day = level.getDayTime() / 24000L;
		yorkie.heal(3.0F);
		MushroomYorkieSounds.bark(yorkie);
		yorkie.playSound(SoundEvents.EXPERIENCE_ORB_PICKUP, 0.5F, 1.35F);
		level.sendParticles(ParticleTypes.HEART, yorkie.getX(), yorkie.getY() + 0.6, yorkie.getZ(), 5, 0.3, 0.25, 0.3, 0.02);
		if (!player.getAbilities().instabuild) {
			stack.shrink(1);
		}

		var daily = yorkie.consumeDaycareCare(DoggyDaycarePolicy.CareTask.TRAIN, day);
		if (!daily.allowed()) {
			player.displayClientMessage(Component.literal("Already trained 3 tricks today! Practice more tomorrow."), true);
			return;
		}
		recordCare(player, DoggyDaycarePolicy.CareTask.TRAIN, day, "Trick Trained!");
	}

	private static void recordCare(Player player, DoggyDaycarePolicy.CareTask task, long day, String label) {
		var before = statsOf(player.getUUID());
		var decayed = DoggyDaycarePolicy.applyRankDecay(before, day);
		var beforeRank = DoggyDaycarePolicy.rankFor(decayed.stats().stars());
		var after = DoggyDaycarePolicy.applyCareTask(decayed.stats(), task, false, day);
		WORKER_STATS.put(player.getUUID(), after);
		var afterRank = DoggyDaycarePolicy.rankFor(after.stars());
		String msg = label + " +1 Paw Star (" + after.stars() + " total · " + afterRank.title() + ")";
		if (afterRank.level() > beforeRank.level()) {
			msg = "PROMOTED to " + afterRank.title() + "! (" + after.stars() + " Paw Stars)";
		}
		player.displayClientMessage(Component.literal(msg), true);
	}
}

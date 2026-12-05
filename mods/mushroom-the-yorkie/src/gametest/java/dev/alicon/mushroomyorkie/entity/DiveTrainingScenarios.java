package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.ModItems;
import java.util.function.UnaryOperator;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class DiveTrainingScenarios {
	private DiveTrainingScenarios() {
	}

	static void earnAndSave(GameTestHelper helper, UnaryOperator<MushroomYorkieEntity> roundTrip) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var guest = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 1, 4);
		owner.setPos(dog.position().add(1, 0, 0));
		guest.setPos(dog.position().add(0, 0, 1));
		dog.claimFor(owner);
		int normalAir = dog.getMaxAirSupply();
		long now = helper.getLevel().getGameTime();
		feed(dog, owner);
		helper.assertTrue(dog.getDiveTrainingPaws() == 0, "A treat without a swim awarded a paw");

		for (int lesson = 0; lesson < MushroomDiveTraining.MASTER; lesson++) {
			boolean diving = lesson >= MushroomDiveTraining.TRAINED;
			if (diving) {
				helper.assertTrue(!swim(dog.diveTraining, now, true, false), "Surface swimming counted as a dive");
			}
			helper.assertTrue(swim(dog.diveTraining, now, diving, diving), "Shared practice did not offer a reward");
			feed(dog, guest);
			helper.assertTrue(dog.getDiveTrainingPaws() == lesson, "A guest rewarded the owner's dog");
			feed(dog, owner);
			feed(dog, owner);
			helper.assertTrue(dog.getDiveTrainingPaws() == lesson + 1, "One swim must earn exactly one paw");
			for (int tick = 0; tick < 20; tick++) {
				dog.diveTraining.sample(now + 50 + tick, diving, Vec3.ZERO, Vec3.ZERO, false, false, false, true);
			}
			int expectedAir = normalAir + (diving || lesson == 2 ? MushroomDiveTraining.TRAINED_EXTRA_AIR : 0);
			helper.assertTrue(dog.getMaxAirSupply() == expectedAir, "The swim unlocked the wrong breath capacity");
		}
		var restored = roundTrip.apply(dog);
		helper.assertTrue(restored.getDiveTrainingPaws() == MushroomDiveTraining.MASTER
				&& restored.decreaseAirSupply(0) == restored.getMaxAirSupply(), "Master diving did not survive a save");
		helper.succeed();
	}

	private static boolean swim(MushroomDiveTraining training, long time, boolean trained, boolean submerged) {
		for (int tick = 0; tick < 40; tick++) {
			Vec3 distance = new Vec3(tick / 10.0, 0, 0);
			training.sample(time + tick, trained, distance, distance.add(0, 0, 1), true, true, submerged, false);
		}
		return training.sample(time + 40, trained, Vec3.ZERO, Vec3.ZERO, true, true, false, true);
	}

	static void airPocketAndMastery(GameTestHelper helper) {
		for (int x = 1; x <= 12; x++) {
			for (int z = 2; z <= 4; z++) {
				for (int y = 0; y <= 4; y++) {
					boolean wall = x == 1 || x == 12 || z == 2 || z == 4 || y == 0;
					boolean roof = y == 4 && x != 5;
					helper.setBlock(x, y, z, wall || roof ? Blocks.GLASS : y == 4 ? Blocks.AIR : Blocks.WATER);
				}
			}
		}
		var trained = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 2, 3);
		trained.setDiveTrainingPaws(MushroomDiveTraining.TRAINED);
		trained.setAirSupply(30);
		var master = helper.spawn(ModEntities.MUSHROOM_YORKIE, 9, 2, 3);
		master.setDiveTrainingPaws(MushroomDiveTraining.MASTER);
		master.setOrderedToSit(true);
		master.setAirSupply(0);
		float masterHealth = master.getHealth();
		helper.succeedWhen(() -> {
			helper.assertTrue(master.isUnderWater() && master.getHealth() == masterHealth
					&& master.getAirSupply() == master.getMaxAirSupply(), "Master diver lost air or health underwater");
			helper.assertTrue(!trained.isUnderWater() && trained.getAirSupply() >= 60,
					"Trained diver did not find air through the opening");
		});
	}

	private static void feed(MushroomYorkieEntity dog, ServerPlayer player) {
		player.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(ModItems.YORKIE_TREAT));
		player.interactOn(dog, InteractionHand.MAIN_HAND);
	}
}

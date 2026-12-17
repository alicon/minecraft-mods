package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** A surface swimmer should follow a Survival owner up a supported riverbank. */
final class HighBankSwimmingScenario {
	private HighBankSwimmingScenario() {
	}

	static void reachOwnerOnBank(GameTestHelper helper) {
		for (int x = 0; x < 16; x++) {
			for (int z = 0; z < 16; z++) {
				boolean bank = x >= 9 || x == 0 || z == 0 || z == 15;
				int height = x >= 11 ? Math.min(6, x - 7) : 3;
				helper.setBlock(x, 0, z, Blocks.STONE);
				for (int y = 1; y <= height; y++) {
					helper.setBlock(x, y, z, bank ? Blocks.STONE : Blocks.WATER);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(14.5D, 7.0D, 7.5D)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 4, 3, 7);
		long seed = GameTestSeeds.apply(dog, "surface-high-bank");
		dog.setPos(helper.absoluteVec(new Vec3(4.5D, 3.6D, 7.5D)));
		dog.claimFor(owner);
		Runnable cleanup = () -> {
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			owner.discard();
		};
		try {
			helper.assertTrue(helper.getLevel().getFluidState(dog.blockPosition()).is(FluidTags.WATER),
					"The original Mushroom must begin in open water");
			// Witness a sustained arrival before ordinary wandering can take him down a step.
			new BoatBankRecoveryProbe(helper, dog, owner, false, false, seed, cleanup, tick -> {
				helper.assertTrue(dog.isAlive() && dog.isOwnedBy(owner), "Mushroom lost his Survival owner");
				helper.assertTrue(tick <= 300, "Mushroom did not settle on the high bank within 300 ticks");
			}).start();
		} catch (RuntimeException | Error failure) {
			cleanup.run();
			throw failure;
		}
	}

	/** Recreate the last paw on the pier from a native open-water arrival, before the next stroke. */
	static void finishOnPier(GameTestHelper helper) {
		for (int x = 10; x <= 14; x++) {
			helper.setBlock(x, 9, 8, Blocks.STONE);
			helper.setBlock(x, 9, 9, Blocks.WATER);
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 11, 10, 8);
		try {
			owner.setPos(helper.absoluteVec(new Vec3(12.5D, 10, 8.5D)));
			owner.setOnGround(true);
			dog.claimFor(owner);
			dog.setPos(helper.absoluteVec(new Vec3(11.94D, 10, 9.04D)));
			dog.setOnGround(true);
			var goal = new MushroomNearBankGoal(dog);
			helper.assertTrue(goal.canUse(), "Mushroom should steady himself over the water");
			goal.tick();
			var landing = helper.absoluteVec(new Vec3(11.5D, 10, 8.5D));
			var step = dog.getDeltaMovement();
			helper.assertTrue(step.z < 0 && step.x < 0 && dog.position().add(step).distanceToSqr(landing) < dog.distanceToSqr(landing),
					"Finish onto the open pier beside the owner without pushing into them: " + step);
			helper.succeed();
		} finally {
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			owner.discard();
		}
	}

	static void reachOwnerByPier(GameTestHelper helper) {
		for (int x = 0; x < 16; x++) {
			for (int z = 0; z < 16; z++) {
				boolean bank = x >= 15 || x == 0 || z == 0 || z == 15;
				helper.setBlock(x, 1, z, Blocks.STONE);
				for (int y = 2; y <= 9; y++) {
					boolean pier = y == 9 && x >= 11 && z == 8;
					helper.setBlock(x, y, z, bank || pier ? Blocks.STONE : Blocks.WATER);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(11.5D, 10.0D, 8.5D)));
		owner.setOnGround(true);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 1, 9, 7);
		long seed = GameTestSeeds.apply(dog, "surface-deep-water-pier");
		dog.setPos(helper.absoluteVec(new Vec3(1.65D, 9.6D, 7.35D)));
		dog.claimFor(owner);
		Runnable cleanup = () -> {
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			owner.discard();
		};
		try {
			helper.assertTrue(helper.getLevel().getFluidState(dog.blockPosition()).is(FluidTags.WATER),
					"The original Mushroom must begin in the water beyond the narrow pier");
			new BoatBankRecoveryProbe(helper, dog, owner, false, false, seed, cleanup)
					// Make room on the one-block pier once the dog has reached dry ground.
					.afterFirstRecovery(() -> owner.setPos(helper.absoluteVec(new Vec3(12.5D, 10.0D, 8.5D))))
					.start();
		} catch (RuntimeException | Error failure) {
			cleanup.run();
			throw failure;
		}
	}

	static void reachOwnerAcrossOpenWater(GameTestHelper helper) {
		for (int x = 0; x < 16; x++) {
			for (int z = 0; z < 16; z++) {
				boolean bank = x == 0 || x == 15 || z == 0 || z >= 12;
				int floor = bank ? 5 : Math.max(1, z - 7);
				for (int y = 1; y <= 5; y++) {
					helper.setBlock(x, y, z, y <= floor ? Blocks.STONE : Blocks.WATER);
				}
			}
		}
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(7.5D, 6.0D, 13.5D)));
		owner.setOnGround(true);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 7, 5, 3);
		long seed = GameTestSeeds.apply(dog, "surface-wide-flat-bank");
		dog.setPos(helper.absoluteVec(new Vec3(7.25D, 5.6D, 3.5D)));
		dog.claimFor(owner);
		Runnable cleanup = () -> {
			dog.discard();
			helper.getLevel().getServer().getPlayerList().remove(owner);
			owner.discard();
		};
		try {
			helper.assertTrue(helper.getLevel().getFluidState(dog.blockPosition()).is(FluidTags.WATER),
					"Mushroom must begin in open water");
			new BoatBankRecoveryProbe(helper, dog, owner, false, false, seed, cleanup).start();
		} catch (RuntimeException | Error failure) {
			cleanup.run();
			throw failure;
		}
	}
}

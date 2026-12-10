package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LiquidBlock;
import net.minecraft.world.phys.Vec3;

/** Native recovery from a falling water column beside a reachable ledge. */
final class WaterfallEscapeScenario {
	private WaterfallEscapeScenario() {
	}

	static void leaveFallingWater(GameTestHelper helper) {
		for (int x = 2; x <= 5; x++) {
			for (int z = 1; z <= 5; z++) {
				helper.setBlock(x, 2, z, Blocks.STONE);
			}
		}
		for (int y = 1; y <= 8; y++) {
			helper.setBlock(7, y, 3, Blocks.STONE);
		}
		var falling = Blocks.WATER.defaultBlockState().setValue(LiquidBlock.LEVEL, 8);
		for (int y = 1; y < 8; y++) {
			helper.setBlock(6, y, 3, falling);
		}
		helper.setBlock(5, 8, 3, Blocks.STONE);
		helper.setBlock(6, 8, 2, Blocks.STONE);
		helper.setBlock(6, 8, 4, Blocks.STONE);
		helper.setBlock(6, 8, 3, Blocks.WATER);
		for (int z = 2; z <= 4; z++) {
			helper.setBlock(8, 8, z, Blocks.STONE);
		}

		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		owner.setPos(helper.absoluteVec(new Vec3(8.5D, 9.0D, 3.5D)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 6, 4, 3);
		dog.claimFor(owner);
		dog.setPos(helper.absoluteVec(new Vec3(6.5D, 4.1D, 3.5D)));
		GameTestSeeds.apply(dog, "quarry-waterfall");
		Runnable cleanup = () -> {
			dog.discard();
			if (helper.getLevel().getServer().getPlayerList().getPlayer(owner.getUUID()) == owner) {
				helper.getLevel().getServer().getPlayerList().remove(owner);
			}
			owner.discard();
		};
		var original = dog.getUUID();
		helper.startSequence()
				.thenExecuteAfter(3, () -> {
					try {
						helper.assertTrue(helper.getLevel().getBlockState(helper.absolutePos(new BlockPos(6, 9, 3))).isAir(),
								"The water column needs headroom inside the test arena");
						helper.assertTrue(dog.isUnderWater() && dog.isInWater(),
								"Waterfall recovery must start with submerged eyes and feet");
					} catch (RuntimeException | Error failure) {
						cleanup.run();
						throw failure;
					}
				})
				.thenWaitUntil(() -> helper.assertTrue(dog.isAlive() && dog.getUUID().equals(original)
						&& !dog.isInWater() && dog.onGround()
						&& dog.isOwnedBy(owner) && dog.getHealth() == dog.getMaxHealth(),
						"The original swimmer did not reach dry footing in the waterfall: "
								+ dog.position().subtract(helper.absoluteVec(Vec3.ZERO))
								+ ", wet=" + dog.isInWater() + ", underwater=" + dog.isUnderWater()
								+ ", grounded=" + dog.onGround() + ", air=" + dog.getAirSupply()
								+ ", clearAbove=" + MushroomClearAscent.canReach(dog, dog.position(), 1.0D)
								+ ", escape=" + dog.waterEscape))
				.thenExecuteAfter(15, () -> {
					try {
						helper.assertTrue(dog.isAlive() && dog.getUUID().equals(original)
								&& !dog.isInWater() && dog.isOwnedBy(owner) && dog.getHealth() == dog.getMaxHealth(),
								"The original swimmer did not stay dry after leaving the waterfall: "
										+ dog.position().subtract(helper.absoluteVec(Vec3.ZERO))
										+ ", wet=" + dog.isInWater() + ", grounded=" + dog.onGround()
										+ ", health=" + dog.getHealth());
					} finally {
						cleanup.run();
					}
				})
				.thenSucceed();
	}
}

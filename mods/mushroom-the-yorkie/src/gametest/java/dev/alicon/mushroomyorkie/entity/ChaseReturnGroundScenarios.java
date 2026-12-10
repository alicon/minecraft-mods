package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ChaseReturnGroundScenarios {
	private ChaseReturnGroundScenarios() {
	}

	static void returnsGraduallyWithoutJump(GameTestHelper helper, boolean creativeOwner) {
		for (int x = 1; x <= 19; x++) {
			for (int z = 1; z <= 5; z++) {
				helper.setBlock(x, 0, z, Blocks.GRASS_BLOCK);
				for (int y = 1; y <= 3; y++) {
					helper.setBlock(x, y, z, Blocks.AIR);
				}
			}
		}
		var level = helper.getLevel();
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		if (creativeOwner) {
			owner.setGameMode(GameType.CREATIVE);
			owner.getAbilities().flying = false;
			owner.onUpdateAbilities();
		}
		owner.setPos(helper.absoluteVec(new Vec3(2.5, 1, 3.5)));
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 18, 1, 3);
		dog.claimFor(owner);
		helper.assertTrue(dog.distanceToSqr(owner) > 200.0D, "Fixture must start past vanilla 12-block teleport range");

		final Vec3[] lastPos = { dog.position() };
		final double[] maxStep = { 0.0D };
		final boolean[] lifted = { false };

		helper.startSequence()
				.thenWaitUntil(() -> {
					Vec3 now = dog.position();
					double step = now.distanceTo(lastPos[0]);
					maxStep[0] = Math.max(maxStep[0], step);
					lastPos[0] = now;
					if (dog.isNoGravity()) {
						lifted[0] = true;
					}
					helper.assertTrue(step < 2.0D,
							"Mushroom teleported instead of walking back gradually: step=" + step + ", pos=" + now);
					helper.assertTrue(dog.distanceToSqr(owner) <= 9.0D,
							"Mushroom did not walk back to grounded owner: pos=" + now + ", owner=" + owner.position());
				})
				.thenExecute(() -> {
					helper.assertTrue(maxStep[0] < 2.0D && !lifted[0],
							"Expected gradual grounded return, got maxStep=" + maxStep[0] + ", lifted=" + lifted[0]);
					dog.discard();
					level.getServer().getPlayerList().remove(owner);
					helper.succeed();
				});
	}
}

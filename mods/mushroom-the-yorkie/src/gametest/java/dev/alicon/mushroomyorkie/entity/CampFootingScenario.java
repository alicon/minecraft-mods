package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.entity.MoverType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class CampFootingScenario {
	private CampFootingScenario() {
	}

	static void staysWithinReachOfOwner(GameTestHelper helper) {
		helper.setBlock(2, 5, 3, Blocks.STONE);
		helper.setBlock(3, 2, 3, Blocks.STONE);
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 6, 3);
		dog.claimFor(owner);
		var brink = helper.absoluteVec(new Vec3(2.83, 6, 3.5));
		var side = helper.absoluteVec(new Vec3(3.45, 6, 3.5));
		var step = side.subtract(brink).add(0, -0.08, 0);
		owner.setPos(helper.absoluteVec(new Vec3(1.5, 6, 3.5)));
		dog.setPos(brink);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01,
				"Mushroom left his owner on a ledge he cannot climb back up");

		// t2YEqG: the owner crosses camp to collect food while Mushroom walks the opposite way.
		owner.setPos(helper.absoluteVec(new Vec3(1.5, 6, 9.5)));
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(brink).horizontalDistanceSqr() < 0.01,
				"Mushroom walked off the opposite side of camp as his owner moved away");

		helper.setBlock(3, 4, 3, Blocks.STONE);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(side).horizontalDistanceSqr() < 0.01,
				"A healthy Mushroom refused an ordinary step down");

		helper.setBlock(3, 4, 3, Blocks.AIR);
		owner.setPos(helper.absoluteVec(new Vec3(4.5, 3, 3.5)));
		dog.setPos(brink);
		dog.setOnGround(true);
		dog.move(MoverType.SELF, step);
		helper.assertTrue(dog.position().subtract(side).horizontalDistanceSqr() < 0.01,
				"Mushroom refused to descend safely toward his owner");
		dog.discard();
		helper.getLevel().getServer().getPlayerList().remove(owner);
		helper.succeed();
	}
}

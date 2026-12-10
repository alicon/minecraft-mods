package dev.alicon.mushroomyorkie.gametest;

import dev.alicon.mushroomyorkie.entity.ExpeditionFixtureFooting;
import dev.alicon.mushroomyorkie.entity.ModEntities;
import dev.alicon.mushroomyorkie.entity.SquirrelEntity;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;

/** Headless Minecraft GameTest functions for Mushroom behavior that needs a world. */
public final class MushroomYorkieGameTests {
	/** Verifies the custom Yorkie entity can spawn in a headless Minecraft test world. */
	@GameTest
	public void mushroomYorkieSpawns(GameTestHelper helper) {
		helper.spawn(ModEntities.MUSHROOM_YORKIE, 2, 2, 2);
		helper.assertEntityPresent(ModEntities.MUSHROOM_YORKIE);
		helper.succeed();
	}

	/** Replays the one-block rise east of the player in expedition-survival.OmFsC0. */
	@GameTest(maxTicks = 120)
	public void expeditionCompanionStartsClearOfGrassStep(GameTestHelper helper) {
		var landing = new BlockPos(3, 2, 3);
		// The player's Y was 95, and the grass at X+1 filled the dog's proposed feet block at Y=95.
		helper.setBlock(landing.below(), Blocks.GRASS_BLOCK);
		helper.setBlock(landing.east().below(), Blocks.DIRT);
		helper.setBlock(landing.east(), Blocks.GRASS_BLOCK);
		helper.setBlock(landing.west().below(), Blocks.GRASS_BLOCK);
		var dog = helper.spawn(ModEntities.MUSHROOM_YORKIE, 3, 2, 3);
		dog.setNoAi(true);
		float health = dog.getHealth();
		ExpeditionFixtureFooting.placeBeside(dog, helper.absolutePos(landing));
		helper.assertTrue(!dog.isInWall(), "The assisted start placed Mushroom inside the grass step");
		helper.runAfterDelay(100, () -> {
			helper.assertTrue(dog.isAlive() && dog.getHealth() == health && !dog.isInWall(),
					"Mushroom took damage or entered a block at " + dog.position() + " (health " + dog.getHealth() + ")");
			helper.succeed();
		});
	}

	/** Verifies a squirrel approaches a trunk and climbs to its selected safe height. */
	@GameTest(maxTicks = 200)
	public void squirrelClimbsTree(GameTestHelper helper) {
		for (int x = 1; x <= 6; x++) {
			for (int z = 1; z <= 6; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
			}
		}
		for (int y = 1; y <= 5; y++) {
			helper.setBlock(4, y, 4, Blocks.OAK_LOG);
		}

		SquirrelEntity squirrel = helper.spawn(ModEntities.SQUIRREL, 1, 1, 4);
		double startingY = squirrel.getY();
		helper.succeedWhen(() -> helper.assertTrue(
				squirrel.hasFoundTree() && squirrel.getY() >= startingY + 3.8D,
				"Squirrel did not climb the test trunk: position=" + squirrel.position()
						+ ", movement=" + squirrel.getDeltaMovement()
						+ ", foundTree=" + squirrel.hasFoundTree()
						+ ", noGravity=" + squirrel.isNoGravity()
						+ ", horizontalCollision=" + squirrel.horizontalCollision
						+ ", navigationDone=" + squirrel.getNavigation().isDone()
		));
	}

	/** A low leaf canopy must not leave squirrels climbing forever toward blocked trunk height. */
	@GameTest(maxTicks = 240)
	public void squirrelClimbsBelowCanopy(GameTestHelper helper) {
		for (int x = 1; x <= 6; x++) {
			for (int z = 1; z <= 6; z++) {
				helper.setBlock(x, 0, z, Blocks.STONE);
				if (x >= 2 && z >= 2) {
					helper.setBlock(x, 4, z, Blocks.OAK_LEAVES);
				}
			}
		}
		for (int y = 1; y <= 5; y++) {
			helper.setBlock(4, y, 4, Blocks.OAK_LOG);
		}
		SquirrelEntity squirrel = helper.spawn(ModEntities.SQUIRREL, 1, 1, 4);
		double startingY = squirrel.getY();
		helper.succeedWhen(() -> helper.assertTrue(
				squirrel.hasFoundTree() && squirrel.getY() >= startingY + 1.8D,
				"Squirrel never settled beneath canopy: " + squirrel.position()
		));
	}
}

package dev.alicon.mushroomyorkie.entity;

import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;

/** Shared covered room with a native skylight precondition. */
final class RoomGameTestFixture {
	private RoomGameTestFixture() {
	}

	// Lighting is asynchronous. Wait for the actual roof before running the behavior checks once.
	static void whenCovered(GameTestHelper helper, MushroomYorkieEntity yorkie, Runnable check) {
		helper.startSequence().thenWaitUntil(() -> helper.assertTrue(
				!helper.getLevel().canSeeSky(yorkie.blockPosition()), "Room never blocked skylight over Mushroom"))
				.thenExecute(check);
	}

	static void build(GameTestHelper helper, int floorWidth, int floorDepth, boolean doorway) {
		for (int x = 0; x <= floorWidth; x++) {
			for (int z = 0; z <= floorDepth; z++) {
				helper.setBlock(x, 1, z, Blocks.STONE);
				if (x <= 4 && z <= 4) {
					helper.setBlock(x, 5, z, Blocks.STONE);
					if (x == 0 || x == 4 || z == 0 || z == 4) {
						for (int y = 2; y <= 4; y++) {
							helper.setBlock(x, y, z, Blocks.STONE);
						}
					}
				}
			}
		}
		if (doorway) {
			helper.setBlock(4, 2, 2, Blocks.AIR);
			helper.setBlock(4, 3, 2, Blocks.AIR);
		}
	}
}

package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Positions the companion when staging an assisted expedition start. */
public final class ExpeditionFixtureFooting {
	private ExpeditionFixtureFooting() {
	}

	/** Places the dog on dry, clear footing within one step of the player. */
	public static void placeBeside(MushroomYorkieEntity dog, BlockPos landing) {
		var level = dog.level();
		// expedition-survival.OmFsC0: check the dog's own footing before placing him on a slope.
		for (int height : new int[] {0, 1, -1}) {
			for (var feet : BlockPos.spiralAround(landing.above(height), 1, Direction.EAST, Direction.SOUTH)) {
				if (feet.getX() == landing.getX() && feet.getZ() == landing.getZ()) continue;
				level.getChunk(feet);
				if (hasDryFooting(level, feet)) {
					dog.setPos(Vec3.atBottomCenterOf(feet));
					return;
				}
			}
		}
		throw new AssertionError("No dry, clear companion footing beside the assisted start at " + landing);
	}

	static boolean hasDryFooting(Level level, BlockPos feet) {
		var floor = feet.below();
		var head = feet.above();
		var ground = level.getBlockState(floor);
		var feetState = level.getBlockState(feet);
		return ground.isFaceSturdy(level, floor, Direction.UP) && ground.getFluidState().isEmpty() && !ground.is(Blocks.MAGMA_BLOCK)
				&& feetState.getCollisionShape(level, feet).isEmpty() && !feetState.is(Blocks.FIRE) && !feetState.is(Blocks.SOUL_FIRE)
				&& level.getBlockState(head).getCollisionShape(level, head).isEmpty()
				&& level.getFluidState(feet).isEmpty() && level.getFluidState(head).isEmpty();
	}
}

package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomStructureScentConfig;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.pathfinder.Path;
import net.minecraft.world.level.pathfinder.PathType;
import net.minecraft.world.phys.Vec3;

final class StructureScentTerrain {
	private static final int[] NETHER_HEIGHT_OFFSETS = {0, 1, -1, 2, -2};

	private StructureScentTerrain() {
	}

	static boolean trailBlocked(
			ServerLevel level,
			MushroomYorkieEntity yorkie,
			Player owner,
			StructureScent scent,
			MushroomStructureScentConfig config
	) {
		if (level.getFluidState(yorkie.blockPosition()).is(FluidTags.WATER)
				|| owner.level().getFluidState(owner.blockPosition()).is(FluidTags.WATER)) {
			return true;
		}

		if (Level.NETHER.equals(level.dimension())) {
			return false; // Movement reports failed paths on its bounded retry cadence.
		}
		Vec3 lead = StructureScentPolicy.leadPoint(owner.position(), scent.pos(), config.leadAheadBlocks());
		BlockPos groundLead = groundPos(level, yorkie, lead);
		if (Math.abs(groundLead.getY() - yorkie.blockPosition().getY()) > config.maxTrailRiseBlocks()) {
			return true;
		}

		return crossesWater(level, yorkie, yorkie.position(), Vec3.atBottomCenterOf(groundLead));
	}

	static BlockPos groundPos(ServerLevel level, MushroomYorkieEntity yorkie, Vec3 pos) {
		BlockPos column = BlockPos.containing(pos.x, yorkie.getY(), pos.z);
		return level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, column);
	}

	static Path netherPath(ServerLevel level, MushroomYorkieEntity yorkie, Vec3 target) {
		BlockPos column = BlockPos.containing(target.x, yorkie.getY(), target.z);
		for (int height : NETHER_HEIGHT_OFFSETS) {
			BlockPos feet = column.offset(0, height, 0);
			BlockPos floor = feet.below();
			if (!level.getFluidState(feet).isEmpty() || !level.getFluidState(floor).isEmpty()
					|| !level.getBlockState(floor).isFaceSturdy(level, floor, Direction.UP)) {
				continue;
			}
			Path path = yorkie.getNavigation().createPath(feet, 0);
			if (path != null && path.canReach() && safeNetherNodes(path)) {
				return path;
			}
		}
		return null;
	}

	private static boolean safeNetherNodes(Path path) {
		for (int index = 0; index < path.getNodeCount(); index++) {
			PathType type = path.getNode(index).type;
			if (type == PathType.LAVA || type == PathType.DANGER_FIRE || type == PathType.DAMAGE_FIRE
					|| type == PathType.DAMAGE_OTHER || type == PathType.DANGER_OTHER
					|| type == PathType.DAMAGE_CAUTIOUS) {
				return false;
			}
		}
		return true;
	}

	private static boolean crossesWater(ServerLevel level, MushroomYorkieEntity yorkie, Vec3 start, Vec3 end) {
		Vec3 delta = end.subtract(start);
		int steps = Math.max(2, Math.min(12, (int) (delta.horizontalDistance() / 4.0D)));
		for (int index = 1; index <= steps; index++) {
			Vec3 sample = start.add(delta.scale(index / (double) steps));
			BlockPos ground = groundPos(level, yorkie, sample);
			if (level.getFluidState(ground).is(FluidTags.WATER) || level.getFluidState(ground.below()).is(FluidTags.WATER)) {
				return true;
			}
		}
		return false;
	}
}

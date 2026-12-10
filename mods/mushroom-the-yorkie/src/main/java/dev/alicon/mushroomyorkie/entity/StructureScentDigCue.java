package dev.alicon.mushroomyorkie.entity;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

/** Detects a mineable wall sealing a scented structure and drives Mushroom's excited dig cue. */
final class StructureScentDigCue {
	private static final int SEARCH_RADIUS = 6;
	private static final int MAX_PATHS = 12;
	private static final int SCRATCH_INTERVAL_TICKS = 14;
	private static final double STAND_REACH_SQR = 2.25D;

	record DigSpot(BlockPos standPos, BlockPos wallPos) {
	}

	private StructureScentDigCue() {
	}

	static DigSpot findDigSpot(ServerLevel level, MushroomYorkieEntity yorkie, StructureScent scent) {
		BlockPos origin = yorkie.blockPosition();
		BlockPos target = scent.pos();
		List<BlockPos> candidates = new ArrayList<>();
		for (BlockPos pos : BlockPos.betweenClosed(origin.offset(-SEARCH_RADIUS, -1, -SEARCH_RADIUS),
				origin.offset(SEARCH_RADIUS, 1, SEARCH_RADIUS))) {
			if (MushroomExpeditionFooting.standable(level, yorkie, pos)) {
				candidates.add(pos.immutable());
			}
		}
		candidates.sort(Comparator.comparingDouble(pos -> pos.distSqr(target)));
		int tried = 0;
		for (BlockPos stand : candidates) {
			BlockPos wall = firstSolidWallToward(level, stand, target);
			if (wall == null) {
				continue;
			}
			if (stand.equals(origin)) {
				return new DigSpot(stand, wall);
			}
			if (tried++ >= MAX_PATHS) {
				break;
			}
			var path = yorkie.getNavigation().createPath(stand, 0);
			if (path != null && path.canReach() && StructureScentTerrain.safeGroundPath(path)) {
				return new DigSpot(stand, wall);
			}
		}
		return null;
	}

	static boolean isCleared(ServerLevel level, BlockPos wallPos) {
		BlockState state = level.getBlockState(wallPos);
		return state.isAir() || state.getCollisionShape(level, wallPos).isEmpty();
	}

	static int tick(ServerLevel level, MushroomYorkieEntity yorkie, DigSpot digSpot, int ticks) {
		Vec3 standCenter = Vec3.atBottomCenterOf(digSpot.standPos());
		if (yorkie.distanceToSqr(standCenter) > STAND_REACH_SQR) {
			if (yorkie.getNavigation().isDone()) {
				yorkie.getNavigation().moveTo(standCenter.x, standCenter.y, standCenter.z, 1.2D);
			}
			return ticks;
		}
		yorkie.getNavigation().stop();
		Vec3 wallCenter = Vec3.atCenterOf(digSpot.wallPos());
		yorkie.getLookControl().setLookAt(wallCenter.x, wallCenter.y, wallCenter.z, 30.0F, 30.0F);
		if (ticks % SCRATCH_INTERVAL_TICKS == 0) {
			if (yorkie.onGround()) {
				Vec3 delta = yorkie.getDeltaMovement();
				yorkie.setDeltaMovement(delta.x, Math.max(delta.y, 0.14D), delta.z);
			}
			MushroomYorkieSounds.bark(yorkie);
			Vec3 paw = yorkie.position().lerp(wallCenter, 0.65D);
			level.sendParticles(ParticleTypes.HAPPY_VILLAGER, paw.x, paw.y + 0.15D, paw.z, 2, 0.15D, 0.12D, 0.15D, 0.0D);
			level.sendParticles(ParticleTypes.POOF, paw.x, paw.y + 0.1D, paw.z, 2, 0.1D, 0.08D, 0.1D, 0.01D);
		}
		return ticks + 1;
	}

	private static BlockPos firstSolidWallToward(ServerLevel level, BlockPos stand, BlockPos target) {
		int dx = target.getX() - stand.getX();
		int dz = target.getZ() - stand.getZ();
		if (dx == 0 && dz == 0) {
			return null;
		}
		int stepX = Math.abs(dx) >= Math.abs(dz) ? Integer.signum(dx) : 0;
		int stepZ = Math.abs(dz) > Math.abs(dx) ? Integer.signum(dz) : 0;
		BlockPos aheadFeet = stand.offset(stepX, 0, stepZ);
		if (isMineableWall(level, aheadFeet)) {
			return aheadFeet;
		}
		BlockPos aheadHead = aheadFeet.above();
		if (isMineableWall(level, aheadHead)) {
			return aheadHead;
		}
		if (dx != 0 && dz != 0) {
			BlockPos secondary = stand.offset(stepX == 0 ? Integer.signum(dx) : 0, 0, stepZ == 0 ? Integer.signum(dz) : 0);
			if (isMineableWall(level, secondary)) {
				return secondary;
			}
		}
		return null;
	}

	private static boolean isMineableWall(ServerLevel level, BlockPos pos) {
		BlockState state = level.getBlockState(pos);
		return !state.isAir()
				&& state.getFluidState().isEmpty()
				&& !state.getCollisionShape(level, pos).isEmpty()
				&& state.getDestroySpeed(level, pos) >= 0.0F;
	}
}

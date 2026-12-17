package dev.alicon.mushroomyorkie.entity;

import java.util.OptionalDouble;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.FallingBlock;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** Checks whether Mushroom can safely walk across terrain or land after dimension travel. */
public final class MushroomExpeditionFooting {
	static final double SAFE_DROP = 3.0D;
	private static final double COLLISION_EPSILON = 1.0E-4D;

	private MushroomExpeditionFooting() {
	}

	/** Finds dry footing near the owner in the destination, or returns null if the dog should stay behind. */
	public static Vec3 findOwnerTravelLanding(ServerLevel destination, MushroomYorkieEntity dog, BlockPos owner) {
		for (BlockPos pos : BlockPos.withinManhattan(owner, 3, 1, 3)) {
			if (!pos.equals(owner) && destination.hasChunkAt(pos)
					&& destination.getWorldBorder().isWithinBounds(pos)
					&& !destination.getBlockState(pos).is(Blocks.NETHER_PORTAL)
					&& travelStandable(destination, dog, pos)) {
				return Vec3.atBottomCenterOf(pos);
			}
		}
		// A narrow portal room may leave only the owner's tile. Portal cooldown
		// gives the dog time to walk clear if that tile is itself a portal.
		return destination.getWorldBorder().isWithinBounds(owner) && travelStandable(destination, dog, owner)
				? Vec3.atBottomCenterOf(owner) : null;
	}

	static boolean travelStandable(ServerLevel level, MushroomYorkieEntity dog, BlockPos pos) {
		if (!standable(level, dog, pos)) {
			return false;
		}
		// Portal generation can wake floating gravel immediately after the dog arrives.
		var support = pos.below();
		while (!level.isOutsideBuildHeight(support) && level.getBlockState(support).getBlock() instanceof FallingBlock) {
			support = support.below();
		}
		return !level.isOutsideBuildHeight(support)
				&& supportsPaws(level, support);
	}

	// Leaves can carry entities even though they cannot support attached blocks.
	private static boolean supportsPaws(ServerLevel level, BlockPos floor) {
		return Block.isFaceFull(level.getBlockState(floor).getCollisionShape(level, floor), Direction.UP);
	}

	static boolean standable(ServerLevel level, MushroomYorkieEntity dog, BlockPos pos) {
		if (!level.hasChunkAt(pos)) {
			return false;
		}
		var floor = pos.below();
		var floorState = level.getBlockState(floor);
		var feet = level.getBlockState(pos);
		return supportsPaws(level, floor) && !floorState.is(Blocks.MAGMA_BLOCK)
				&& !floorState.is(Blocks.CAMPFIRE) && !floorState.is(Blocks.SOUL_CAMPFIRE)
				&& feet.getFluidState().isEmpty() && !feet.is(BlockTags.FIRE) && !feet.is(Blocks.POWDER_SNOW)
				&& level.noCollision(dog, dog.getBoundingBox().move(Vec3.atBottomCenterOf(pos).subtract(dog.position())));
	}

	static boolean unsafeStep(ServerLevel level, BlockPos from, BlockPos to) {
		if (!level.hasChunkAt(to)) {
			return true;
		}
		if (dangerousBlock(level, to) || dangerousBlock(level, to.below())
				|| from.getY() - to.getY() > 3 || !hasSafeLanding(level, to)) {
			return true;
		}
		int dx = to.getX() - from.getX();
		int dz = to.getZ() - from.getZ();
		if (dx == 0 && dz == 0) {
			return false;
		}
		int sideX = Math.abs(dx) >= Math.abs(dz) ? 0 : 1;
		int sideZ = sideX == 0 ? 1 : 0;
		return exposedSide(level, to.offset(sideX, 0, sideZ)) && exposedSide(level, to.offset(-sideX, 0, -sideZ));
	}

	static boolean hasSafeLanding(ServerLevel level, BlockPos column) {
		if (!level.hasChunkAt(column)) {
			return false;
		}
		// The surface of the supporting block is one block above its position.
		for (int depth = 0; depth <= 4; depth++) {
			BlockPos pos = column.below(depth);
			var state = level.getBlockState(pos);
			if (dangerousBlock(level, pos)) {
				return false;
			}
			if (state.getFluidState().is(FluidTags.WATER) || !state.getCollisionShape(level, pos).isEmpty()) {
				return true;
			}
		}
		return false;
	}

	// JUibPu, UdEdAv: the center can stay on dry stone while a paw touches lava beside it.
	static boolean entersLava(ServerLevel level, MushroomYorkieEntity dog, Vec3 movement, double landingY) {
		var body = dog.getBoundingBox().deflate(COLLISION_EPSILON);
		// dfEg8L: check the full paw width down to the landing, including the lip of a lower bank.
		var stride = body.move(movement.x, 0, movement.z).expandTowards(0, Math.min(0, landingY - dog.getY()), 0);
		// Allow Mushroom to escape even if one step cannot get him clear.
		return touchesLava(level, stride) && !touchesLava(level, body);
	}

	private static boolean touchesLava(ServerLevel level, AABB body) {
		var min = BlockPos.containing(body.minX, body.minY, body.minZ);
		var max = BlockPos.containing(body.maxX, body.maxY, body.maxZ);
		for (var pos : BlockPos.betweenClosed(min, max)) {
			if (!level.hasChunkAt(pos)) {
				continue;
			}
			var fluid = level.getFluidState(pos);
			if (fluid.is(FluidTags.LAVA) && pos.getY() + fluid.getHeight(level, pos) > body.minY) {
				return true;
			}
		}
		return false;
	}

	static OptionalDouble strideLandingY(ServerLevel level, double x, double footY, double z, double fallDistance,
			double allowedDrop) {
		BlockPos column = BlockPos.containing(x, footY, z);
		if (!level.hasChunkAt(column)) {
			return OptionalDouble.empty();
		}
		double minimumTop = footY - Math.max(0.0D, allowedDrop - fallDistance) - COLLISION_EPSILON;
		double localX = x - column.getX();
		double localZ = z - column.getZ();
		// A thin layer of snow or a partial block can be in the right cell and still be too low.
		for (BlockPos pos = column; pos.getY() + 2 >= minimumTop; pos = pos.below()) {
			var state = level.getBlockState(pos);
			if (dangerousBlock(level, pos)) {
				return OptionalDouble.empty();
			}
			if (state.getFluidState().is(FluidTags.WATER) && pos.getY() + 1 >= minimumTop) {
				return OptionalDouble.of(pos.getY() + 1);
			}
			for (var box : state.getCollisionShape(level, pos).toAabbs()) {
				if (localX >= box.minX && localX <= box.maxX && localZ >= box.minZ && localZ <= box.maxZ
						&& pos.getY() + box.minY <= footY + COLLISION_EPSILON && pos.getY() + box.maxY >= minimumTop) {
					return OptionalDouble.of(pos.getY() + box.maxY);
				}
			}
		}
		return OptionalDouble.empty();
	}

	private static boolean exposedSide(ServerLevel level, BlockPos side) {
		if (!level.hasChunkAt(side)) {
			return true;
		}
		for (int drop = 0; drop <= 3; drop++) {
			BlockPos pos = side.below(drop);
			var state = level.getBlockState(pos);
			if (dangerousBlock(level, pos)) {
				return true;
			}
			if (!state.getCollisionShape(level, pos).isEmpty()) {
				return false;
			}
		}
		return true;
	}

	private static boolean dangerousBlock(ServerLevel level, BlockPos pos) {
		var state = level.getBlockState(pos);
		return state.getFluidState().is(FluidTags.LAVA) || state.is(BlockTags.FIRE)
				|| state.is(Blocks.MAGMA_BLOCK) || state.is(Blocks.POWDER_SNOW)
				|| state.is(Blocks.CAMPFIRE) || state.is(Blocks.SOUL_CAMPFIRE);
	}
}

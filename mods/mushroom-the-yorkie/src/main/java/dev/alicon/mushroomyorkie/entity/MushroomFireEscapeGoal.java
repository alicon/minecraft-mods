package dev.alicon.mushroomyorkie.entity;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.pathfinder.Path;
import net.minecraft.world.phys.Vec3;

final class MushroomFireEscapeGoal extends Goal {
	private static final int HAZARD_SCAN_RADIUS = 12;
	private static final int SEARCH_RADIUS = 10;
	private static final int MAX_PATHS = 16;
	private static final int REPLAN_TICKS = 8;
	private static final int MIN_SAFE_HOLD_TICKS = 24;
	private static final double FIRE_MARGIN = 1.6D;
	private static final double TRIGGER_DISTANCE = 3.8D;
	// Leave a five-block gap even if the next block catches fire while we wait.
	private static final double SAFE_CLEARANCE = 6.0D;
	private static final double OWNER_SAFE_CLEARANCE = 4.1D;
	private static final double FIRE_MARGIN_SQR = FIRE_MARGIN * FIRE_MARGIN;
	private static final double ESCAPE_SPEED = 1.45D;
	private static final double EXTINGUISH_SPEED = 1.6D;

	private final MushroomYorkieEntity dog;
	private BlockPos destination;
	private boolean headingToWater;
	private int replanTicks;
	private int safeHoldTicks;

	MushroomFireEscapeGoal(MushroomYorkieEntity dog) {
		this.dog = dog;
		this.setFlags(EnumSet.of(Flag.MOVE));
	}

	@Override
	public boolean canUse() {
		if (!(this.dog.level() instanceof ServerLevel level) || !canEscape(this.dog)) {
			return false;
		}
		if (this.dog.isOnFire()) {
			return true;
		}
		List<BlockPos> fires = scanHazards(level, this.dog.blockPosition(), false);
		if (fires.isEmpty()) {
			return false;
		}
		double distance = nearestHorizontalDistance(this.dog.position(), fires);
		if (distance <= FIRE_MARGIN) {
			return true;
		}
		return distance <= TRIGGER_DISTANCE
				&& this.dog.getOwner() instanceof Player owner && owner.level() == level && owner.isAlive()
				&& nearestHorizontalDistance(owner.position(), fires) < OWNER_SAFE_CLEARANCE;
	}

	@Override
	public boolean canContinueToUse() {
		if (!(this.dog.level() instanceof ServerLevel level) || !canEscape(this.dog)) {
			return false;
		}
		if (this.dog.isOnFire()) {
			return true;
		}
		List<BlockPos> hazards = scanHazards(level, this.dog.blockPosition(), true);
		if (hazards.isEmpty()) {
			return false;
		}
		if (!this.onClearTile(hazards) || this.safeHoldTicks < MIN_SAFE_HOLD_TICKS) {
			return true;
		}
		return this.dog.getOwner() instanceof Player owner && owner.level() == level && owner.isAlive()
				&& nearestHorizontalDistance(owner.position(), hazards) < OWNER_SAFE_CLEARANCE;
	}

	@Override
	public void start() {
		this.dog.setSleeping(false);
		this.dog.structureScentGoal.rejoinBeforeLeading();
		this.destination = null;
		this.headingToWater = false;
		this.replanTicks = 0;
		this.safeHoldTicks = 0;
		MushroomYorkieSounds.bark(this.dog);
	}

	@Override
	public void stop() {
		this.destination = null;
		this.headingToWater = false;
		this.safeHoldTicks = 0;
		this.dog.getNavigation().stop();
	}

	@Override
	public void tick() {
		if (!(this.dog.level() instanceof ServerLevel level)) {
			return;
		}
		List<BlockPos> hazards = scanHazards(level, this.dog.blockPosition(), true);
		boolean burning = this.dog.isOnFire();
		double currentClearance = nearestHorizontalDistance(this.dog.position(), hazards);
		if (!burning && this.onClearTile(hazards)
				&& MushroomExpeditionFooting.standable(level, this.dog, this.dog.blockPosition())) {
			this.safeHoldTicks++;
			this.destination = this.dog.blockPosition();
			this.headingToWater = false;
			this.dog.getNavigation().stop();
			return;
		}
		this.safeHoldTicks = 0;
		if (this.destination != null && this.destinationStillValid(level, this.destination, hazards, burning)
				&& !this.dog.getNavigation().isDone() && --this.replanTicks > 0) {
			return;
		}
		this.replanTicks = REPLAN_TICKS;
		this.destination = null;
		this.headingToWater = false;
		this.dog.getNavigation().stop();
		if (burning && this.tryReachWater(level, hazards)) {
			this.headingToWater = true;
			return;
		}
		// expedition-survival.QeSXaX: without reachable water, smother flames once clear on dry footing.
		if (burning && currentClearance >= FIRE_MARGIN && this.dog.onGround()
				&& MushroomExpeditionFooting.standable(level, this.dog, this.dog.blockPosition())) {
			this.dog.clearFire();
			return;
		}
		this.tryReachOpenGround(level, hazards, currentClearance);
	}

	// Navigation finishes on the selected tile, often a fraction short of its center.
	private boolean onClearTile(List<BlockPos> hazards) {
		return nearestHorizontalDistance(Vec3.atBottomCenterOf(this.dog.blockPosition()), hazards) >= SAFE_CLEARANCE;
	}

	private boolean destinationStillValid(ServerLevel level, BlockPos pos, List<BlockPos> hazards, boolean burning) {
		if (this.headingToWater) {
			return burning && isSafeWaterTile(level, pos, hazards);
		}
		return MushroomExpeditionFooting.standable(level, this.dog, pos)
				&& nearestHorizontalDistance(Vec3.atBottomCenterOf(pos), hazards) >= SAFE_CLEARANCE;
	}

	private boolean tryReachWater(ServerLevel level, List<BlockPos> hazards) {
		BlockPos center = this.dog.blockPosition();
		List<BlockPos> waterTiles = new ArrayList<>();
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-SEARCH_RADIUS, -2, -SEARCH_RADIUS),
				center.offset(SEARCH_RADIUS, 2, SEARCH_RADIUS))) {
			if (isSafeWaterTile(level, pos, hazards)) {
				waterTiles.add(pos.immutable());
			}
		}
		waterTiles.sort(Comparator.comparingDouble(pos -> this.dog.distanceToSqr(Vec3.atBottomCenterOf(pos))));
		for (int i = 0; i < Math.min(MAX_PATHS, waterTiles.size()); i++) {
			BlockPos candidate = waterTiles.get(i);
			Path path = this.dog.getNavigation().createPath(candidate, 0);
			if (path != null && this.safeFireRoute(level, path, hazards, true)
					&& (path.canReach() || path.getEndNode() != null && path.getEndNode().asBlockPos().closerThan(candidate, 2.0D))
					&& this.dog.getNavigation().moveTo(path, EXTINGUISH_SPEED)) {
				this.destination = candidate;
				return true;
			}
		}
		return false;
	}

	private void tryReachOpenGround(ServerLevel level, List<BlockPos> hazards, double currentClearance) {
		BlockPos center = this.dog.blockPosition();
		List<BlockPos> safeTiles = new ArrayList<>();
		List<BlockPos> fallbackTiles = new ArrayList<>();
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-SEARCH_RADIUS, -2, -SEARCH_RADIUS),
				center.offset(SEARCH_RADIUS, 2, SEARCH_RADIUS))) {
			if (!MushroomExpeditionFooting.standable(level, this.dog, pos)) {
				continue;
			}
			double clearance = nearestHorizontalDistance(Vec3.atBottomCenterOf(pos), hazards);
			if (clearance >= SAFE_CLEARANCE) {
				safeTiles.add(pos.immutable());
			} else if (clearance > currentClearance + 0.5D) {
				fallbackTiles.add(pos.immutable());
			}
		}
		safeTiles.sort(Comparator.comparingDouble(pos -> {
			Vec3 point = Vec3.atBottomCenterOf(pos);
			double skyPenalty = level.canSeeSky(pos) ? 0.0D : 6.0D;
			return this.dog.distanceToSqr(point) + skyPenalty;
		}));
		if (this.moveToBest(level, safeTiles, hazards)) {
			return;
		}
		fallbackTiles.sort(Comparator.comparingDouble(pos -> -nearestHorizontalDistance(Vec3.atBottomCenterOf(pos), hazards)));
		this.moveToBest(level, fallbackTiles, hazards);
	}

	private boolean moveToBest(ServerLevel level, List<BlockPos> candidates, List<BlockPos> hazards) {
		for (int i = 0; i < Math.min(MAX_PATHS, candidates.size()); i++) {
			BlockPos candidate = candidates.get(i);
			Path path = this.dog.getNavigation().createPath(candidate, 0);
			if (path != null && path.canReach() && this.safeFireRoute(level, path, hazards, false)
					&& this.dog.getNavigation().moveTo(path, ESCAPE_SPEED)) {
				this.destination = candidate;
				return true;
			}
		}
		return false;
	}

	private boolean safeFireRoute(ServerLevel level, Path path, List<BlockPos> hazards, boolean allowWater) {
		BlockPos previous = this.dog.blockPosition();
		double startClearanceSqr = nearestHorizontalDistanceSqr(this.dog.position(), hazards);
		for (int i = 0; i < path.getNodeCount(); i++) {
			BlockPos step = path.getNode(i).asBlockPos();
			if (previous.equals(step)) {
				continue;
			}
			if (!allowWater && MushroomExpeditionFooting.unsafeStep(level, previous, step)) {
				return false;
			}
			if (isBurningBlock(level, step) || isBurningBlock(level, step.above()) || isBurningBlock(level, step.below())) {
				return false;
			}
			double stepClearanceSqr = nearestHorizontalDistanceSqr(Vec3.atBottomCenterOf(step), hazards);
			if (stepClearanceSqr < FIRE_MARGIN_SQR && stepClearanceSqr < startClearanceSqr) {
				return false;
			}
			previous = step;
		}
		return true;
	}

	private static boolean canEscape(MushroomYorkieEntity dog) {
		return dog.isTame() && !dog.isOrderedToSit() && !dog.isPassenger() && !dog.isLeashed();
	}

	private static boolean isSafeWaterTile(ServerLevel level, BlockPos pos, List<BlockPos> hazards) {
		if (!level.hasChunkAt(pos)) {
			return false;
		}
		var state = level.getBlockState(pos);
		var above = level.getBlockState(pos.above());
		return state.getFluidState().is(FluidTags.WATER)
				&& above.getCollisionShape(level, pos.above()).isEmpty()
				&& !above.is(BlockTags.FIRE)
				&& nearestHorizontalDistanceSqr(Vec3.atBottomCenterOf(pos), hazards) >= FIRE_MARGIN_SQR;
	}

	private static boolean isBurningBlock(ServerLevel level, BlockPos pos) {
		var state = level.getBlockState(pos);
		return state.is(BlockTags.FIRE) || state.getFluidState().is(FluidTags.LAVA);
	}

	private static List<BlockPos> scanHazards(ServerLevel level, BlockPos center, boolean includeAllLava) {
		List<BlockPos> found = new ArrayList<>();
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-HAZARD_SCAN_RADIUS, -2, -HAZARD_SCAN_RADIUS),
				center.offset(HAZARD_SCAN_RADIUS, 3, HAZARD_SCAN_RADIUS))) {
			if (!level.hasChunkAt(pos)) {
				continue;
			}
			var state = level.getBlockState(pos);
			// FCBgFZ: a flow at paw height can reach a stationary dog before the next step.
			// Flee it like spreading fire. Account for every lava tile when choosing a refuge.
			var fluid = state.getFluidState();
			boolean flowingAtFeet = pos.getY() == center.getY() && !fluid.isSource();
			if (state.is(BlockTags.FIRE) || fluid.is(FluidTags.LAVA) && (includeAllLava || flowingAtFeet)) {
				found.add(pos.immutable());
			}
		}
		return found;
	}

	private static double nearestHorizontalDistance(Vec3 point, List<BlockPos> hazards) {
		double minSqr = nearestHorizontalDistanceSqr(point, hazards);
		return Double.isInfinite(minSqr) ? Double.POSITIVE_INFINITY : Math.sqrt(minSqr);
	}

	private static double nearestHorizontalDistanceSqr(Vec3 point, List<BlockPos> hazards) {
		double minSqr = Double.POSITIVE_INFINITY;
		for (BlockPos hazard : hazards) {
			if (Math.abs(hazard.getY() - point.y) > 2.5D) {
				continue;
			}
			double dx = hazard.getX() + 0.5D - point.x;
			double dz = hazard.getZ() + 0.5D - point.z;
			minSqr = Math.min(minSqr, dx * dx + dz * dz);
		}
		return minSqr;
	}
}

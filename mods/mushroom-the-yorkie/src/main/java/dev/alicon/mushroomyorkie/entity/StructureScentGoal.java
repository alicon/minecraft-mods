package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomStructureScentConfig;
import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import java.util.EnumSet;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;

final class StructureScentGoal extends Goal {
	private static final int REGROUP_TICKS = 20;
	private static final int CELEBRATE_TICKS = 80;
	private static final int NEARBY_SEARCH_INTERVAL_TICKS = 40;
	private static final int ROOM_PATH_FAILURE_LIMIT = 5;
	private static final double SEARCH_OWNER_DISTANCE_SQR = 16 * 16;
	private static final double CLOSE_LEAD_RETURN_DISTANCE_SQR = 8 * 8;

	private final MushroomYorkieEntity yorkie;
	private final StructureScentNotifier notifier;
	private final StructureScentMovement movement;
	private final StructureScentTrailConfidence trailConfidence;
	private MushroomStructureScentConfig config;
	private StructureScent scent;
	private StructureScent forcedScent;
	private StructureScentDigCue.DigSpot digSpot;
	private int digCueTicks;
	private long nextSearchGameTime;
	private long nextRoomSearchGameTime;
	private BlockPos completedPortalRoom;
	private int failedRoomPaths;
	private int nextCircleBackTick;
	private int circleBackTicks;
	private int celebrateTicks;
	private boolean completed;
	private boolean rejoiningOwner;
	private long togetherSince;
	private double closestOwnerDistanceToScent;
	private boolean waitingOnCloseLead;
	private boolean deferSearchUntilOwnerIsClose;

	StructureScentGoal(MushroomYorkieEntity yorkie) {
		this.yorkie = yorkie;
		this.notifier = new StructureScentNotifier(yorkie);
		this.movement = new StructureScentMovement(yorkie);
		this.trailConfidence = new StructureScentTrailConfidence();
		this.setFlags(EnumSet.of(Flag.MOVE, Flag.LOOK));
	}

	void trackForTest(StructureScent scent) {
		this.forcedScent = scent;
		this.completedPortalRoom = null;
	}

	@Override
	public boolean canUse() {
		if (!(this.yorkie.level() instanceof ServerLevel level)) {
			return false;
		}

		this.config = MushroomTheYorkie.structureScentConfig();
		if (this.forcedScent != null) {
			this.scent = this.forcedScent;
			this.forcedScent = null;
			return this.yorkie.getOwner() instanceof Player owner
					&& this.canSniff(level, owner)
					&& !this.hasArrived(level, owner);
		}
		if (!(this.yorkie.getOwner() instanceof Player owner)
				|| !this.canSniff(level, owner)
				|| this.yorkie.distanceToSqr(owner) > SEARCH_OWNER_DISTANCE_SQR) return false;

		boolean ownerBehind = StructureScentPolicy.shouldWaitOnCloseLead(this.yorkie.distanceToSqr(owner), false);
		if (this.deferSearchUntilOwnerIsClose && ownerBehind) return false;
		this.deferSearchUntilOwnerIsClose = false;

		long time = level.getGameTime();
		if (time >= this.nextRoomSearchGameTime && this.config.targets().contains("stronghold_portal_room")) {
			this.nextRoomSearchGameTime = time + NEARBY_SEARCH_INTERVAL_TICKS;
			this.scent = StructureScentLocator.findPortalRoom(level, this.yorkie.blockPosition())
					.filter(room -> !room.pos().equals(this.completedPortalRoom))
					.orElse(null);
			if (this.scent != null && !this.hasArrived(level, owner)) return true;
		}
		if (time < this.nextSearchGameTime) return false;
		this.nextSearchGameTime = time + this.config.cooldownTicks();
		this.scent = StructureScentLocator.findNearest(level, this.yorkie.blockPosition(), this.config).orElse(null);
		if (this.scent == null || this.hasArrived(level, owner)) return false;
		if (this.scent.target().keepsOwnerClose() && ownerBehind) {
			// Let ordinary following bring Mushroom back before announcing the scent.
			this.deferSearchUntilOwnerIsClose = true;
			this.nextSearchGameTime = time + NEARBY_SEARCH_INTERVAL_TICKS;
			return false;
		}
		return true;
	}

	@Override
	public boolean canContinueToUse() {
		return !this.completed
				&& this.scent != null
				&& this.yorkie.level() instanceof ServerLevel level
				&& this.yorkie.getOwner() instanceof Player owner
				&& this.canSniff(level, owner);
	}

	void rejoinBeforeLeading() {
		this.rejoiningOwner = true;
		this.togetherSince = -1;
	}

	private boolean canSniff(ServerLevel level, Player owner) {
		// NITMW6: crossing paths during an escape is not a reunion. Stay together for a second.
		if (MushroomYorkieStateQueries.isWetForSitting(this.yorkie)) {
			this.rejoinBeforeLeading();
			return false;
		}
		if (this.rejoiningOwner) {
			if (this.yorkie.distanceTo(owner) > MushroomTrailFollowingGoal.FOLLOW_DISTANCE) {
				this.togetherSince = -1;
				return false;
			}
			long now = level.getGameTime();
			if (this.togetherSince < 0) this.togetherSince = now;
			if (now - this.togetherSince < REGROUP_TICKS) return false;
			this.rejoiningOwner = false;
		}
		return StructureScentEligibility.canSniff(level, this.yorkie, this.config);
	}

	@Override
	public boolean requiresUpdateEveryTick() {
		return true;
	}

	@Override
	public void start() {
		this.movement.reset();
		this.notifier.reset();
		this.nextCircleBackTick = this.config.circleBackIntervalTicks();
		this.circleBackTicks = 0;
		this.celebrateTicks = 0;
		this.failedRoomPaths = 0;
		this.digSpot = null;
		this.digCueTicks = 0;
		this.trailConfidence.reset();
		this.completed = false;
		this.closestOwnerDistanceToScent = Double.POSITIVE_INFINITY;
		this.waitingOnCloseLead = false;
		this.yorkie.structureScent.update("leading", this.scent, null);
		this.message("message.mushroom_yorkie.scent_start", true);
		this.debugState("start", "message.mushroom_yorkie.scent_debug_start", true);
		MushroomYorkieSounds.bark(this.yorkie);
	}

	@Override
	public void stop() {
		this.yorkie.getNavigation().stop();
		this.yorkie.structureScent.clear();
		this.digSpot = null;
		this.digCueTicks = 0;
		this.scent = null;
		this.completed = false;
	}

	@Override
	public void tick() {
		if (this.scent == null || !(this.yorkie.level() instanceof ServerLevel level) || !(this.yorkie.getOwner() instanceof Player owner)) {
			this.completed = true;
			return;
		}

		// Ki4PEO: if the player walks back down the trail, follow them instead of leading away.
		double distance = Math.hypot(owner.getX() - this.scent.pos().getX() - 0.5D,
				owner.getZ() - this.scent.pos().getZ() - 0.5D);
		this.closestOwnerDistanceToScent = Math.min(this.closestOwnerDistanceToScent, distance);
		boolean turnedBack = distance - this.closestOwnerDistanceToScent >= this.config.circleBackDistanceBlocks();
		double ownerDistanceSqr = this.yorkie.distanceToSqr(owner);
		boolean ownerLeft = (turnedBack || this.digSpot != null || this.scent.target().keepsOwnerClose())
				&& ownerDistanceSqr >= CLOSE_LEAD_RETURN_DISTANCE_SQR;
		if (ownerLeft || ownerDistanceSqr >= MushroomTrailFollowingGoal.SURVIVAL_WALK_RETURN_RANGE_SQR) {
			this.deferSearchUntilOwnerIsClose |= ownerLeft;
			this.debugState("rejoining", "message.mushroom_yorkie.scent_debug_rejoining", true);
			this.message("message.mushroom_yorkie.scent_rejoining", true);
			this.completed = true;
			return;
		}

		if (this.celebrateTicks > 0) {
			this.yorkie.structureScent.update("celebrating", this.scent, null);
			this.debugState("celebrating", "message.mushroom_yorkie.scent_debug_celebrating", false);
			this.celebrateTicks = StructureScentCelebration.tick(level, this.yorkie, this.celebrateTicks);
			if (this.celebrateTicks <= 0) {
				this.completed = true;
			}
			return;
		}

		if (this.hasArrived(level, owner)) {
			if (this.scent.target().isPortalRoom()) this.completedPortalRoom = this.scent.pos();
			this.digSpot = null;
			this.yorkie.structureScent.update("celebrating", this.scent, null);
			this.message("message.mushroom_yorkie.scent_arrived", true);
			this.yorkie.getNavigation().stop();
			this.celebrateTicks = CELEBRATE_TICKS;
			return;
		}

		if (this.digSpot != null) {
			if (StructureScentDigCue.isCleared(level, this.digSpot.wallPos())) {
				this.digSpot = null;
				this.digCueTicks = 0;
				this.failedRoomPaths = 0;
				this.movement.reset();
				this.yorkie.structureScent.update("leading", this.scent, null);
			} else {
				this.yorkie.structureScent.update("dig_cue", this.scent, this.digSpot.wallPos());
				this.debugState("dig_wall", "message.mushroom_yorkie.scent_debug_dig_wall", false);
				this.message("message.mushroom_yorkie.scent_dig_wall", false);
				if (this.scent.target().keepsOwnerClose() && this.shouldWaitForOwner(owner)) {
					this.movement.waitForOwner(owner, this.config);
				} else {
					this.digCueTicks = StructureScentDigCue.tick(level, this.yorkie, this.digSpot, this.digCueTicks);
				}
				return;
			}
		}

		if (this.tickTrailConfidence(level, owner)) {
			this.debugState("recovering", "message.mushroom_yorkie.scent_debug_recovering", false);
			this.movement.tickRecovery(owner, this.config);
			return;
		}

		if (this.shouldWaitForOwner(owner)) {
			this.debugState("waiting", "message.mushroom_yorkie.scent_debug_waiting", false);
			this.waitForOwner(owner);
			return;
		}

		if (this.scent.room() != null && this.scent.room().isInside(this.yorkie.blockPosition())
				&& StructureScentPolicy.withinDistance(this.yorkie.position(), this.scent.pos(), 2)) {
			this.waitForOwner(owner);
			return;
		}

		if (this.shouldCircleBack(owner)) {
			this.circleBackTicks = this.config.circleBackTicks();
			this.nextCircleBackTick = this.config.circleBackIntervalTicks();
		}

		if (this.circleBackTicks > 0) {
			this.debugState("circling_back", "message.mushroom_yorkie.scent_debug_circling_back", false);
			this.circleBackTicks = this.movement.circleBackToOwner(level, owner, this.scent, this.config, this.circleBackTicks);
			return;
		}

		this.yorkie.structureScent.update("leading", this.scent, null);
		this.debugState("leading", "message.mushroom_yorkie.scent_debug_leading", false);
		this.leadOwner(level, owner);
	}

	private boolean hasArrived(ServerLevel level, Player owner) {
		return StructureScentArrival.hasArrived(level, this.yorkie, owner, this.scent, this.config);
	}

	private boolean shouldWaitForOwner(Player owner) {
		double ownerDistanceSqr = this.yorkie.distanceToSqr(owner);
		if (!this.scent.target().keepsOwnerClose()) {
			return StructureScentPolicy.shouldWaitForOwner(ownerDistanceSqr, this.config.leadAheadBlocks());
		}
		boolean wasWaiting = this.waitingOnCloseLead;
		this.waitingOnCloseLead = StructureScentPolicy.shouldWaitOnCloseLead(ownerDistanceSqr, wasWaiting);
		if (wasWaiting && !this.waitingOnCloseLead) {
			// The old path was stopped when the owner fell behind. Replan as soon as they catch up.
			this.movement.reset();
		}
		return this.waitingOnCloseLead;
	}

	private boolean tickTrailConfidence(ServerLevel level, Player owner) {
		boolean blocked = this.config.canLoseTrail() && !this.scent.target().isPortalRoom()
				&& StructureScentTerrain.trailBlocked(level, this.yorkie, owner, this.scent, this.config);
		StructureScentTrailUpdate update = this.trailConfidence.tick(blocked, this.config.recoveryTicks());

		if (update.startedRecovery()) {
			this.message("message.mushroom_yorkie.scent_lost", false);
		}

		if (update.recovered()) {
			this.message("message.mushroom_yorkie.scent_recovered", false);
			return false;
		}

		if (!update.recovering()) {
			return false;
		}

		if (update.gaveUp()) {
			this.debugState("giving_up", "message.mushroom_yorkie.scent_debug_giving_up", true);
			this.completed = true;
		}
		return true;
	}

	private void waitForOwner(Player owner) {
		this.message("message.mushroom_yorkie.scent_waiting", false);
		this.movement.waitForOwner(owner, this.config);
	}

	private void leadOwner(ServerLevel level, Player owner) {
		this.message("message.mushroom_yorkie.scent_follow", false);
		var path = this.movement.leadOwner(level, owner, this.scent, this.config);
		if (path == StructureScentMovement.LeadPath.STARTED) this.failedRoomPaths = 0;
		if (path == StructureScentMovement.LeadPath.BLOCKED) {
			StructureScentDigCue.DigSpot sealed = StructureScentDigCue.findDigSpot(level, this.yorkie, this.scent);
			if (sealed != null) {
				this.digSpot = sealed;
				this.digCueTicks = 0;
				this.failedRoomPaths = 0;
				this.yorkie.structureScent.update("dig_cue", this.scent, sealed.wallPos());
				this.debugState("dig_wall", "message.mushroom_yorkie.scent_debug_dig_wall", true);
				this.message("message.mushroom_yorkie.scent_dig_wall", true);
				this.digCueTicks = StructureScentDigCue.tick(level, this.yorkie, sealed, this.digCueTicks);
				return;
			}
			if (this.config.canLoseTrail()) this.trailConfidence.addBlockedTicks(10);
			if (this.scent.target().isPortalRoom() && ++this.failedRoomPaths >= ROOM_PATH_FAILURE_LIMIT) {
				this.message("message.mushroom_yorkie.scent_lost", true);
				this.nextRoomSearchGameTime = level.getGameTime() + 200;
				this.completed = true;
			}
		}
	}

	private boolean shouldCircleBack(Player owner) {
		if (this.circleBackTicks > 0 || this.nextCircleBackTick-- > 0) {
			return false;
		}

		double closeEnough = this.config.circleBackDistanceBlocks() + 2.0D;
		return this.yorkie.distanceToSqr(owner) > closeEnough * closeEnough;
	}

	private void message(String key, boolean immediate) {
		this.notifier.message(this.config, this.scent, key, immediate);
	}

	private void debugState(String state, String key, boolean immediate) {
		this.notifier.debugState(
				this.config,
				this.scent,
				state,
				key,
				immediate,
				this.trailConfidence.blockedTicks(),
				this.trailConfidence.recoveryTicks(),
				this.circleBackTicks
		);
	}
}

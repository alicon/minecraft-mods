package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.GlobalPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.world.entity.ai.goal.FollowOwnerGoal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

final class MushroomTrailFollowingGoal extends FollowOwnerGoal {
	static final float FOLLOW_DISTANCE = 2.0F;
	private static final double NEARBY_OWNER_SHELF_MARGIN = 0.75D;
	// FollowOwnerGoal teleports at 12 blocks (TamableAnimal.TELEPORT_WHEN_DISTANCE_IS_SQ).
	private static final double TELEPORT_DISTANCE_SQR = 144.0D;
	static final double SURVIVAL_WALK_RETURN_RANGE_SQR = 24.0D * 24.0D;
	private static final double CREATIVE_WALK_RETURN_RANGE_SQR = 32.0D * 32.0D;
	private final MushroomYorkieEntity dog;
	private BlockPos blockedStep;
	private Vec3 ownerAtWarning;

	MushroomTrailFollowingGoal(MushroomYorkieEntity dog) {
		super(dog, 1.25D, FOLLOW_DISTANCE, 1.0F);
		this.dog = dog;
	}

	@Override
	public boolean canContinueToUse() {
		return this.blockedStep != null && this.dog.getOwner() != null
				&& this.dog.distanceToSqr(this.dog.getOwner()) < TELEPORT_DISTANCE_SQR && this.canCheckFooting() && !this.dog.isOrderedToSit()
				&& this.dog.getOwner().position().distanceToSqr(this.ownerAtWarning) <= 4
				|| super.canContinueToUse();
	}

	@Override
	public void stop() {
		super.stop();
		this.blockedStep = null;
		this.ownerAtWarning = null;
	}

	@Override
	public void tick() {
		if (!this.canCheckFooting()) {
			super.tick();
			return;
		}
		ServerLevel level = (ServerLevel) this.dog.level();
		Player owner = (Player) this.dog.getOwner();
		if (this.dog.distanceToSqr(owner) >= TELEPORT_DISTANCE_SQR) {
			// Out of walking range: like any tamed dog, rejoin the owner by vanilla teleport instead of
			// waiting at a risky step for an owner who has stopped somewhere else.
			this.blockedStep = null;
			this.ownerAtWarning = null;
			super.tick();
			return;
		}
		if (this.blockedStep != null && owner.position().distanceToSqr(this.ownerAtWarning) <= 4
				&& warnAtStep(this.dog, level, owner, this.blockedStep)) {
			pauseWalking(this.dog);
			return;
		}
		this.blockedStep = null;
		super.tick();
		var path = this.dog.getNavigation().getPath();
		if (path == null || path.isDone()) {
			return;
		}
		for (int i = path.getNextNodeIndex(); i < path.getNodeCount(); i++) {
			BlockPos step = path.getNode(i).asBlockPos();
			if (!step.closerThan(this.dog.blockPosition(), 3)) {
				break;
			}
			if (warnAtStep(this.dog, level, owner, step)) {
				this.blockedStep = step;
				this.ownerAtWarning = owner.position();
				pauseWalking(this.dog);
				break;
			}
		}
	}

	private boolean canCheckFooting() {
		return this.dog.onGround() && this.dog.level() instanceof ServerLevel && this.survivalOwner() != null;
	}

	private Player survivalOwner() {
		return !this.dog.isInWater() && this.dog.getOwner() instanceof Player owner
				&& owner.level() == this.dog.level() && !owner.isCreative() && !owner.isSpectator() ? owner : null;
	}

	Vec3 guardStride(Vec3 movement) {
		if (this.dog.isPassenger() || movement.horizontalDistanceSqr() == 0
				|| !(this.dog.level() instanceof ServerLevel level)) {
			return movement;
		}
		Player owner = this.survivalOwner();
		boolean recentlyHit = this.isInHurtMotion();
		if (owner == null || this.dog.isOrderedToSit() && !recentlyHit) {
			return movement;
		}
		double x = this.dog.getX();
		double footY = this.dog.getY();
		double z = this.dog.getZ();
		double fallDistance = this.dog.onGround() ? 0.0D : this.dog.fallDistance;
		double allowedDrop = MushroomExpeditionFooting.SAFE_DROP;
		// HQOMaV: let a hit move Mushroom across safe footing, but brake before a dangerous drop.
		boolean injured = this.dog.getHealth() <= 8.0F;
		if (!recentlyHit && (injured || this.dog.onGround()) && this.dog.distanceToSqr(owner) < TELEPORT_DISTANCE_SQR) {
			// Stay within a climbable step of a nearby owner unless following them downhill.
			double step = injured ? NEARBY_OWNER_SHELF_MARGIN : 1.0D;
			boolean movingAway = (x - owner.getX()) * movement.x + (z - owner.getZ()) * movement.z > 0;
			allowedDrop = movingAway ? step
					: Math.clamp(footY - owner.getY() + step, step, MushroomExpeditionFooting.SAFE_DROP);
		}
		var landing = MushroomExpeditionFooting.strideLandingY(level, x + movement.x, footY, z + movement.z,
				fallDistance, allowedDrop);
		if ((landing.isPresent() || MushroomExpeditionFooting.strideLandingY(level, x, footY, z, fallDistance,
				MushroomExpeditionFooting.SAFE_DROP).isEmpty())
				&& !MushroomExpeditionFooting.entersLava(level, this.dog, movement, landing.orElse(footY))) {
			return movement;
		}
		if (!recentlyHit) {
			BlockPos ahead = BlockPos.containing(x + movement.x, footY, z + movement.z);
			this.blockedStep = ahead;
			this.ownerAtWarning = owner.position();
			warn(this.dog, level, owner, ahead);
		}
		pauseWalking(this.dog);
		return new Vec3(0, movement.y, 0);
	}

	private boolean isInHurtMotion() {
		if (this.dog.hurtTime == 0) {
			return false;
		}
		// Starvation sets hurtTime without knocking the dog back.
		var source = this.dog.getLastDamageSource();
		return source == null || !source.is(DamageTypes.STARVE);
	}

	private static void pauseWalking(MushroomYorkieEntity dog) {
		dog.getNavigation().stop();
		dog.getMoveControl().setWantedPosition(dog.getX(), dog.getY(), dog.getZ(), 0);
		dog.setSpeed(0);
		dog.setDeltaMovement(0, dog.getDeltaMovement().y, 0);
	}

	static void warnOnLead(MushroomYorkieEntity dog, ServerLevel level) {
		if (!dog.onGround() || dog.isInWater() || !(dog.getLeashHolder() instanceof Player handler)
				|| handler.isCreative() || handler.isSpectator() || dog.distanceToSqr(handler) < 4) {
			return;
		}
		double dx = handler.getX() - dog.getX();
		double dz = handler.getZ() - dog.getZ();
		BlockPos step = Math.abs(dx) >= Math.abs(dz)
				? dog.blockPosition().offset(dx > 0 ? 1 : -1, 0, 0)
				: dog.blockPosition().offset(0, 0, dz > 0 ? 1 : -1);
		if (warnAtStep(dog, level, handler, step)) {
			pauseWalking(dog);
		}
	}

	static boolean shouldTryTeleportToOwner(MushroomYorkieEntity dog) {
		var owner = dog.getOwner();
		if (owner == null || owner.level() != dog.level()) {
			return false;
		}
		double distanceSqr = dog.distanceToSqr(owner);
		if (distanceSqr < TELEPORT_DISTANCE_SQR) {
			return false;
		}
		if (MushroomYorkieStateQueries.ownerIsCreative(dog)) {
			// Grounded or flying Creative owners recover smoothly via ground walking or routed flight.
			return distanceSqr >= CREATIVE_WALK_RETURN_RANGE_SQR;
		}
		if (distanceSqr < SURVIVAL_WALK_RETURN_RANGE_SQR && dog.level() instanceof ServerLevel level
				&& (dog.trailFollowingGoal == null || dog.trailFollowingGoal.blockedStep == null)) {
			if (!dog.onGround() && !dog.isInWater() && dog.fallDistance < 3.0F) {
				return false;
			}
			var active = dog.getNavigation().getPath();
			if (active != null && !active.isDone() && hasSafeGroundPath(level, dog, active)) {
				return false;
			}
			var path = dog.getNavigation().createPath(owner, 1);
			if (path != null && path.canReach() && hasSafeGroundPath(level, dog, path)) {
				return false;
			}
		}
		return true;
	}

	private static boolean hasSafeGroundPath(ServerLevel level, MushroomYorkieEntity dog,
			net.minecraft.world.level.pathfinder.Path path) {
		BlockPos previous = dog.blockPosition();
		for (int i = path.getNextNodeIndex(); i < path.getNodeCount(); i++) {
			BlockPos step = path.getNode(i).asBlockPos();
			if (!previous.equals(step) && MushroomExpeditionFooting.unsafeStep(level, previous, step)) {
				return false;
			}
			previous = step;
		}
		return true;
	}

	private static boolean warnAtStep(MushroomYorkieEntity dog, ServerLevel level, Player handler, BlockPos step) {
		BlockPos here = dog.blockPosition();
		if (!step.closerThan(here, 3) || !MushroomExpeditionFooting.unsafeStep(level, here, step)) {
			dog.lastWarnedTrailStep = null;
			return false;
		}
		warn(dog, level, handler, step);
		return true;
	}

	private static void warn(MushroomYorkieEntity dog, ServerLevel level, Player handler, BlockPos step) {
		var warning = GlobalPos.of(level.dimension(), step);
		if (!warning.equals(dog.lastWarnedTrailStep)) {
			dog.lastWarnedTrailStep = warning;
			MushroomYorkieSounds.bark(dog);
			MushroomCampInteractions.notice(handler, "trail_unsafe");
		}
	}
}

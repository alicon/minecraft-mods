package dev.alicon.mushroomyorkie.entity;

import java.util.EnumSet;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

/** Finishes a short swim onto solid ground when normal following stops within its arrival distance. */
final class MushroomNearBankGoal extends Goal {
	private static final double MAX_REACH_SQUARED = 2.0D * 2.0D;
	private static final double STROKE_PER_TICK = 0.13D;
	private final MushroomYorkieEntity dog;
	private Vec3 landing;

	MushroomNearBankGoal(MushroomYorkieEntity dog) {
		this.dog = dog;
		this.setFlags(EnumSet.of(Flag.MOVE));
	}

	@Override
	public boolean canUse() {
		if (!(this.dog.level() instanceof ServerLevel level)
				|| !(this.dog.getOwner() instanceof Player owner) || owner.level() != level
				|| !owner.isAlive() || owner.getAbilities().flying || owner.isSpectator() || this.dog.isNoGravity()
				|| this.dog.isOrderedToSit() || this.dog.isMushroomSleeping() || this.dog.isPassenger()
				|| this.dog.getLeashHolder() != null || this.dog.waterEscape.active()) {
			return false;
		}
		// At a narrow lip one edge of the collision box can be dry while the feet are still over water.
		var below = this.dog.blockPosition().below();
		if (!this.dog.isInWater() && !level.getFluidState(below).is(FluidTags.WATER)) {
			return false;
		}
		// Dry footing beside a walking owner matters in Creative too. Leave active flight to its controller.
		var target = Vec3.atBottomCenterOf(owner.blockPosition());
		var offset = target.subtract(this.dog.position());
		if (offset.y < -0.75D || offset.y > 1.0D || offset.horizontalDistanceSqr() > MAX_REACH_SQUARED
				|| !MushroomExpeditionFooting.standable(level, this.dog, owner.blockPosition())) {
			return false;
		}
		// Finish stepping onto the bank already under one paw. Aiming through a nearby owner
		// can push the dog straight back over the water on every stroke.
		if (this.dog.onGround() && !this.dog.isInWater()) {
			var bounds = this.dog.getBoundingBox();
			int y = this.dog.blockPosition().getY();
			for (var pos : BlockPos.betweenClosed(BlockPos.containing(bounds.minX, y, bounds.minZ),
					BlockPos.containing(bounds.maxX, y, bounds.maxZ))) {
				var center = Vec3.atBottomCenterOf(pos);
				if (this.dog.distanceToSqr(center) < this.dog.distanceToSqr(target)
						&& MushroomExpeditionFooting.standable(level, this.dog, pos)) {
					target = center;
				}
			}
		}
		this.landing = target;
		return true;
	}

	@Override
	public boolean canContinueToUse() {
		return this.canUse();
	}

	@Override
	public boolean requiresUpdateEveryTick() {
		return true;
	}

	@Override
	public void tick() {
		var feet = this.dog.position();
		var toward = this.landing.subtract(feet);
		var horizontal = toward.multiply(1, 0, 1).normalize().scale(STROKE_PER_TICK);
		var rise = this.dog.getDeltaMovement().y;
		if (toward.y > 0 && MushroomClearAscent.canReach(this.dog, feet, toward.y)) {
			rise = Math.max(rise, STROKE_PER_TICK);
		}
		this.dog.setDeltaMovement(horizontal.x, rise, horizontal.z);
	}
}

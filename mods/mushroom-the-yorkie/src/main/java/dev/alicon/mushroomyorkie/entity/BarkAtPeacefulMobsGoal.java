package dev.alicon.mushroomyorkie.entity;

import java.util.EnumSet;
import java.util.List;
import java.util.UUID;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.animal.Animal;
import net.minecraft.world.phys.AABB;

final class BarkAtPeacefulMobsGoal extends Goal {
	private static final double CHASE_OWNER_RANGE_SQR = 8.0D * 8.0D;

	private final MushroomYorkieEntity yorkie;
	private Animal target;
	private UUID lastPursuedOwnerMount;
	private int nextSearchTick;
	private int squirrelChaseTicks;

	BarkAtPeacefulMobsGoal(MushroomYorkieEntity yorkie) {
		this.yorkie = yorkie;
		this.setFlags(EnumSet.of(Flag.MOVE, Flag.LOOK));
	}

	@Override
	public boolean canUse() {
		LivingEntity owner = this.yorkie.getOwner();
		if (!(this.yorkie.level() instanceof ServerLevel level) || !this.canChase(level, owner)) {
			return false;
		}

		this.target = this.findTarget(level, owner);
		if (this.target instanceof SquirrelEntity) {
			return true;
		}

		return this.target != null
				&& !this.yorkie.peacefulMobBarkingMuted(level)
				&& !MushroomFoodPolicy.isHoldingPeacefulMobRecallItem(owner);
	}

	@Override
	public boolean canContinueToUse() {
		LivingEntity owner = this.yorkie.getOwner();
		if (!(this.yorkie.level() instanceof ServerLevel level)
				|| !this.canChase(level, owner)
				|| this.target == null || this.target == owner.getVehicle()
				|| this.recognizeOwnerLedAnimal(this.target, owner)
				|| !(this.target instanceof SquirrelEntity) && this.yorkie.peacefulMobBarkingMuted(level)) {
			return false;
		}

		if (this.target instanceof SquirrelEntity squirrel && this.shouldGiveUpSquirrel(squirrel)) {
			this.yorkie.peacefulMobMemory.remember(squirrel);
			MushroomOwnerNotice.send(this.yorkie, "message.mushroom_yorkie.notice_squirrel_done", MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
			return false;
		}

		return this.target.isAlive() && this.yorkie.distanceToSqr(this.target) < 196.0D;
	}

	boolean isChasing(Animal animal) {
		return this.target == animal;
	}

	boolean pursuedOwnersMount(Animal animal) {
		return animal.getUUID().equals(this.lastPursuedOwnerMount);
	}

	@Override
	public boolean requiresUpdateEveryTick() {
		return true;
	}

	@Override
	public void start() {
		this.squirrelChaseTicks = 0;
		String message = this.target instanceof SquirrelEntity
				? "message.mushroom_yorkie.notice_squirrel"
				: "message.mushroom_yorkie.notice_peaceful_mob";
		MushroomOwnerNotice.send(this.yorkie, message, MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
		MushroomBehaviorDebugger.debug(this.yorkie, "peaceful_mob_start", "peaceful mob: found " + this.targetName(), true);
	}

	@Override
	public void stop() {
		if (this.target == null) return;
		LivingEntity owner = this.yorkie.getOwner();
		if (owner != null && this.yorkie.distanceToSqr(owner) > CHASE_OWNER_RANGE_SQR) {
			MushroomOwnerNotice.send(this.yorkie, "message.mushroom_yorkie.notice_peaceful_return", MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
			MushroomBehaviorDebugger.debug(this.yorkie, "peaceful_mob_owner_far", "peaceful mob: returning because owner walked away", false);
		}
		MushroomBehaviorDebugger.debug(this.yorkie, "peaceful_mob_stop", "peaceful mob: stopped barking", true);
		this.target = null;
		this.yorkie.leaveItTraining.chasing(null);
		this.yorkie.getNavigation().stop();
	}

	@Override
	public void tick() {
		if (this.target == null) {
			return;
		}
		LivingEntity owner = this.yorkie.getOwner();
		// Minecraft can tick this running goal before it rechecks canContinueToUse.
		if (owner != null && this.target == owner.getVehicle()) {
			this.stop();
			return;
		}
		if (this.target instanceof SquirrelEntity squirrel) {
			this.squirrelChaseTicks++;
			this.yorkie.leaveItTraining.chasing(squirrel);
		}

		if (owner == null) {
			return;
		}
		if (this.recognizeOwnerLedAnimal(this.target, owner)) {
			this.stop();
			return;
		}

		if (!(this.target instanceof SquirrelEntity) && MushroomFoodPolicy.isHoldingPeacefulMobRecallItem(owner)) {
			if (MushroomFoodPolicy.isHoldingPeacefulMobCalmingItem(owner)) {
				this.yorkie.mutePeacefulMobBarking((ServerLevel) this.yorkie.level());
				MushroomOwnerNotice.send(this.yorkie, "message.mushroom_yorkie.notice_peaceful_calmed", MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
			} else {
				MushroomOwnerNotice.send(this.yorkie, "message.mushroom_yorkie.notice_peaceful_return", MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
			}
			this.yorkie.getNavigation().moveTo(owner, 1.25D);
			MushroomBehaviorDebugger.debug(this.yorkie, "peaceful_mob_recall", "peaceful mob: returning because owner has a recall item", false);
			return;
		}

		this.pursue(this.target, owner);
	}

	private void pursue(Animal animal, LivingEntity owner) {
		this.yorkie.getLookControl().setLookAt(animal, 10.0F, this.yorkie.getMaxHeadXRot());
		this.yorkie.getNavigation().moveTo(animal, 1.15D);
		// The drill observes pursuit commands, including a single bad tick between its samples.
		if (animal == owner.getVehicle()) this.lastPursuedOwnerMount = animal.getUUID();
		MushroomBehaviorDebugger.debug(this.yorkie, "peaceful_mob_bark", "peaceful mob: barking at " + this.targetName(), false);
		if (this.yorkie.tickCount % MushroomYorkieEntity.BARK_INTERVAL_TICKS == 0) {
			MushroomYorkieSounds.bark(this.yorkie);
		}
	}

	private boolean canChase(ServerLevel level, LivingEntity owner) {
		return owner != null && this.yorkie.distanceToSqr(owner) <= CHASE_OWNER_RANGE_SQR
				&& this.yorkie.isTame()
				&& !this.yorkie.leaveItTraining.suppressesBarking()
				&& !this.yorkie.isOrderedToSit()
				&& !this.yorkie.isMushroomSleeping()
				&& !this.yorkie.isNoGravity()
				&& !MushroomNightBehavior.shouldAskToGoOutside(this.yorkie, level)
				&& !MushroomBehaviorProfiles.keepsCreativeBuilderFocus(this.yorkie, level);
	}

	private Animal findTarget(ServerLevel level, LivingEntity owner) {
		// Do not restart the same chase while following the owner away from the animal.
		if (this.nextSearchTick-- > 0 && this.target != null && this.isNearbyTarget(this.target, owner)
				&& !this.recognizeOwnerLedAnimal(this.target, owner)) {
			return this.target;
		}

		this.nextSearchTick = 40;
		AABB area = this.yorkie.getBoundingBox().inflate(MushroomYorkieEntity.PEACEFUL_MOB_SEARCH_RADIUS, 4.0D, MushroomYorkieEntity.PEACEFUL_MOB_SEARCH_RADIUS);
		List<Animal> animals = level.getEntitiesOfClass(
				Animal.class,
				area,
				animal -> this.isNearbyTarget(animal, owner)
						&& !this.yorkie.peacefulMobMemory.remembers(animal)
		);
		Animal closest = null;
		Animal closestSquirrel = null;
		double closestDistance = Double.MAX_VALUE;
		double closestSquirrelDistance = Double.MAX_VALUE;
		for (Animal animal : animals) {
			if (this.recognizeOwnerLedAnimal(animal, owner)) continue;
			double distance = this.yorkie.distanceToSqr(animal);
			if (animal instanceof SquirrelEntity && distance < closestSquirrelDistance) {
				closestSquirrel = animal;
				closestSquirrelDistance = distance;
			}
			if (distance < closestDistance) {
				closest = animal;
				closestDistance = distance;
			}
		}

		return closestSquirrel == null ? closest : closestSquirrel;
	}

	private boolean isNearbyTarget(Animal animal, LivingEntity owner) {
		return animal != this.yorkie && animal != owner.getVehicle() && animal.isAlive()
				&& animal.distanceToSqr(owner) <= CHASE_OWNER_RANGE_SQR;
	}

	private boolean recognizeOwnerLedAnimal(Animal animal, LivingEntity owner) {
		if (animal instanceof SquirrelEntity || animal.getLeashHolder() != owner) return false;
		if (!this.yorkie.peacefulMobMemory.remembers(animal)) {
			this.yorkie.peacefulMobMemory.remember(animal);
			MushroomOwnerNotice.send(this.yorkie, "message.mushroom_yorkie.notice_peaceful_calmed",
					MushroomOwnerNotice.MEDIUM_COOLDOWN_TICKS);
		}
		return true;
	}

	private boolean shouldGiveUpSquirrel(SquirrelEntity squirrel) {
		LivingEntity owner = this.yorkie.getOwner();
		double ownerDistance = owner == null ? 0.0D : squirrel.distanceToSqr(owner);
		if (!SquirrelChasePolicy.shouldGiveUp(this.squirrelChaseTicks, squirrel.hasFoundTree(), ownerDistance)) {
			return false;
		}

		if (this.squirrelChaseTicks >= SquirrelChasePolicy.MAX_CHASE_TICKS) {
			MushroomBehaviorDebugger.debug(this.yorkie, "squirrel_timeout", "squirrel: gave up after 30 seconds", true);
			return true;
		}

		MushroomBehaviorDebugger.debug(this.yorkie, "squirrel_far", "squirrel: gave up because it ran too far without a tree", true);
		return true;
	}

	private String targetName() {
		return this.target == null ? "nothing" : this.target.getName().getString();
	}
}

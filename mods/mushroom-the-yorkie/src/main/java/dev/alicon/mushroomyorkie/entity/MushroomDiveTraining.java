package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

/** A treat rewards one completed shared swim. Only earned lessons survive a save. */
final class MushroomDiveTraining {
	static final String SAVE_KEY = "DivePaws";
	static final int TRAINED = 3;
	static final int MASTER = 6;
	static final int TRAINED_EXTRA_AIR = 300;
	private static final int PRACTICE_TICKS = 40;
	private static final int SHORE_TICKS = 20;
	private static final int REWARD_TICKS = 200;
	private static final double TOGETHER_SQUARED = 4.0 * 4.0;
	private static final double TRAVEL_SQUARED = 3.0 * 3.0;

	private Vec3 dogStart;
	private Vec3 ownerStart;
	private int togetherTicks;
	private int submergedTicks;
	private int dryTicks;
	private boolean dogTravelled;
	private boolean ownerTravelled;
	private boolean offered;
	private long rewardUntil;

	static int bounded(int paws) {
		return Math.max(0, Math.min(MASTER, paws));
	}

	static String tier(int paws) {
		if (paws >= MASTER) return "master";
		if (paws >= TRAINED) return "trained";
		return "untrained";
	}

	void tick(ServerLevel level, MushroomYorkieEntity dog) {
		if (dog.getDiveTrainingPaws() >= MASTER) return;
		if (!(dog.getOwner() instanceof Player owner) || !owner.isAlive() || owner.isSpectator()
				|| dog.isPassenger() || owner.isPassenger() || dog.distanceToSqr(owner) > TOGETHER_SQUARED) {
			reset();
			return;
		}
		if (sample(level.getGameTime(), dog.getDiveTrainingPaws() >= TRAINED, dog.position(), owner.position(),
				dog.isInWater(), owner.isInWater(), dog.isUnderWater() && owner.isUnderWater(), !dog.isUnderWater())) {
			MushroomCampInteractions.notice(owner, "dive_reward");
		}
	}

	boolean sample(long time, boolean trained, Vec3 dog, Vec3 owner, boolean dogInWater,
			boolean ownerInWater, boolean bothSubmerged, boolean dogCanBreathe) {
		if (dogInWater && ownerInWater) {
			dryTicks = 0;
			if (dogStart == null) {
				dogStart = dog;
				ownerStart = owner;
			}
			togetherTicks++;
			if (bothSubmerged) submergedTicks++;
			dogTravelled |= dog.distanceToSqr(dogStart) >= TRAVEL_SQUARED;
			ownerTravelled |= owner.distanceToSqr(ownerStart) >= TRAVEL_SQUARED;
		}
		boolean completed = togetherTicks >= PRACTICE_TICKS && dogTravelled && ownerTravelled
				&& (!trained || submergedTicks >= PRACTICE_TICKS);
		boolean newReward = completed && dogCanBreathe && !offered;
		if (newReward) {
			offered = true;
			rewardUntil = time + REWARD_TICKS;
		}
		if (!dogInWater && !ownerInWater && dryTicks < SHORE_TICKS && ++dryTicks == SHORE_TICKS) {
			clearSwim();
		}
		return newReward;
	}

	boolean reward(ServerLevel level, MushroomYorkieEntity dog, Player owner) {
		if (!dog.isOwnedBy(owner) || owner.isSpectator() || dog.isUnderWater()
				|| dog.distanceToSqr(owner) > TOGETHER_SQUARED || dog.getDiveTrainingPaws() >= MASTER
				|| !takeReward(level.getGameTime())) {
			return false;
		}
		int paws = dog.getDiveTrainingPaws() + 1;
		dog.setDiveTrainingPaws(paws);
		MushroomCampInteractions.notice(owner, paws == MASTER ? "dive_master"
				: paws == TRAINED ? "dive_trained" : "dive_paw");
		level.sendParticles(ParticleTypes.HAPPY_VILLAGER, dog.getX(), dog.getY() + 0.65,
				dog.getZ(), 5, 0.2, 0.15, 0.2, 0);
		return true;
	}

	boolean takeReward(long time) {
		if (time >= rewardUntil) return false;
		rewardUntil = 0;
		return true;
	}

	void reset() {
		clearSwim();
		dryTicks = 0;
		rewardUntil = 0;
	}

	private void clearSwim() {
		dogStart = null;
		ownerStart = null;
		togetherTicks = 0;
		submergedTicks = 0;
		dogTravelled = false;
		ownerTravelled = false;
		offered = false;
	}
}

package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

final class MushroomDiveSwim {
	private static final int RECHECK_TICKS = 10;
	private static final int AIR_RESERVE = 50;
	private static final int MAX_RISE = 48;
	private static final double FOLLOW_SPEED = 0.18;
	private static final double ASCENT_SPEED = 0.24;
	private static final int[][] POCKET_OFFSETS = {{0, 0}, {1, 0}, {-1, 0}, {0, 1}, {0, -1},
			{2, 0}, {-2, 0}, {0, 2}, {0, -2}};
	private boolean diving;
	private boolean recoveringAir;
	private Vec3 airTarget;
	private int nextAirCheck;

	boolean diving() {
		return diving;
	}

	boolean tick(MushroomYorkieEntity dog, ServerLevel level) {
		diving = false;
		if (!dog.isInWater() || dog.isPassenger() || dog.isOrderedToSit() || dog.isHoldingExpeditionShelter()
				|| dog.fetchFlight.flying() || MushroomYorkieStateQueries.ownerIsCreativeFlying(dog)) {
			recoveringAir = false;
			airTarget = null;
			nextAirCheck = 0;
			return false;
		}

		if (dog.getDiveTrainingPaws() < MushroomDiveTraining.MASTER && dog.isUnderWater()) {
			if (dog.tickCount >= nextAirCheck) {
				airTarget = findAir(dog, level);
				nextAirCheck = dog.tickCount + RECHECK_TICKS;
			}
			double route = airTarget == null ? 10 : dog.position().distanceTo(airTarget);
			recoveringAir |= dog.getAirSupply() <= AIR_RESERVE + Math.ceil(route / 0.14);
		}
		if (recoveringAir) {
			if (dog.getAirSupply() >= dog.getMaxAirSupply() && !dog.isUnderWater()) {
				recoveringAir = false;
			} else if (!dog.isUnderWater()) {
				// Ordinary floating holds the nose above the surface as air refills.
				MushroomMovement.stop(dog);
				return true;
			} else {
				Vec3 target = airTarget == null ? dog.position().add(0, 1, 0) : airTarget;
				// If the clear rise is obstructed, the ordinary water escape can
				// take over and search for a passage around the obstruction.
				var across = new Vec3(target.x, dog.getY(), target.z);
				var difference = across.subtract(dog.position());
				return steer(dog, level, difference.horizontalDistanceSqr() > 0.04 ? across : target, ASCENT_SPEED);
			}
		}

		if (dog.getDiveTrainingPaws() < MushroomDiveTraining.TRAINED || dog.getLeashHolder() != null
				|| !(dog.getOwner() instanceof Player owner) || !owner.isAlive() || owner.isSpectator()
				|| !owner.isUnderWater() || owner.isPassenger() || dog.distanceToSqr(owner) > 16 * 16) return false;
		var target = owner.position().add(0, 0.45, 0);
		diving = steer(dog, level, target, FOLLOW_SPEED);
		if (diving && dog.isUnderWater() && dog.tickCount % 12 == 0) {
			level.sendParticles(ParticleTypes.BUBBLE, dog.getX(), dog.getEyeY(), dog.getZ(), 2, 0.12, 0.08, 0.12, 0.02);
		}
		return diving;
	}

	private static boolean steer(MushroomYorkieEntity dog, ServerLevel level, Vec3 target, double speed) {
		var delta = target.subtract(dog.position());
		var movement = delta.lengthSqr() <= speed * speed ? delta : delta.normalize().scale(speed);
		if (level.getFluidState(BlockPos.containing(target)).is(FluidTags.LAVA)
				|| level.getFluidState(BlockPos.containing(dog.position().add(movement))).is(FluidTags.LAVA)
				|| !level.noCollision(dog, dog.getBoundingBox().deflate(0.0001).expandTowards(movement))) return false;
		MushroomMovement.stop(dog);
		dog.setDeltaMovement(movement);
		return true;
	}

	private static Vec3 findAir(MushroomYorkieEntity dog, ServerLevel level) {
		Vec3 start = dog.position();
		double eyeOffset = dog.getEyeY() - dog.getY();
		Vec3 closest = null;
		double best = Double.POSITIVE_INFINITY;
		for (int[] offset : POCKET_OFFSETS) {
			Vec3 column = start.add(offset[0], 0, offset[1]);
			if (!level.hasChunkAt(BlockPos.containing(column))) continue;
			for (int rise = 0; rise <= MAX_RISE; rise++) {
				Vec3 feet = column.add(0, rise, 0);
				if (feet.distanceToSqr(start) >= best) break;
				var fluid = level.getFluidState(BlockPos.containing(feet.add(0, eyeOffset, 0)));
				if (!fluid.isEmpty()) continue;
				if (!MushroomClearAscent.canReach(dog, dog.getBoundingBox().deflate(0.0001), column, rise)) break;
				if (level.getFluidState(BlockPos.containing(feet)).is(FluidTags.LAVA)) break;
				closest = feet;
				best = feet.distanceToSqr(start);
				break;
			}
		}
		return closest;
	}
}

package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** The same sitting Yorkie travels in the owner's arms. The hold lasts only while they are together. */
final class MushroomCarry {
	private BlockPos lastGround;
	private boolean ready;

	boolean active() {
		return lastGround != null;
	}

	void pickUp(MushroomYorkieEntity dog, Player owner) {
		if (!(dog.level() instanceof ServerLevel level) || owner.isSpectator() || owner.distanceToSqr(dog) > 9.0D) return;
		if (dog.isLeashed()) {
			owner.displayClientMessage(Component.translatable("message.mushroom_yorkie.carry_lead"), true);
			return;
		}
		lastGround = dog.blockPosition();
		ready = false;
		if (tick(dog, level)) {
			owner.displayClientMessage(Component.translatable("message.mushroom_yorkie.carry"), true);
		}
	}

	boolean tick(MushroomYorkieEntity dog, ServerLevel level) {
		if (!active()) return false;
		if (!dog.isOrderedToSit() || dog.isPassenger() || dog.isLeashed()) {
			lastGround = null;
			return false;
		}
		if (!(dog.getOwner() instanceof Player owner) || !owner.isAlive() || owner.isSpectator()
				|| owner.level() != level || owner.distanceToSqr(dog) > 9.0D) {
			returnToGround(level, dog);
			return false;
		}

		BlockPos feet = owner.blockPosition();
		boolean grounded = owner.onGround() && !owner.isInWater();
		if (grounded && safe(level, dog, feet)) lastGround = feet;
		if (!owner.isShiftKeyDown()) ready = true;
		if (ready && owner.isShiftKeyDown()) {
			ready = false;
			if (grounded) {
				for (Direction side : Direction.Plane.HORIZONTAL) {
					BlockPos spot = feet.relative(side);
					if (safe(level, dog, spot)) {
						move(dog, Vec3.atBottomCenterOf(spot));
						lastGround = null;
						owner.displayClientMessage(Component.translatable("message.mushroom_yorkie.carry_down"), true);
						return false;
					}
				}
			}
			owner.displayClientMessage(Component.translatable("message.mushroom_yorkie.carry_wait"), true);
		}

		double yaw = Math.toRadians(owner.getYRot());
		Vec3 chest = owner.position().add(0, owner.isShiftKeyDown() ? 0.65D : 0.93D, 0);
		Vec3 arms = chest.add(0.32D * Math.cos(yaw) - 0.46D * Math.sin(yaw), 0,
				0.32D * Math.sin(yaw) + 0.46D * Math.cos(yaw));
		if (!fits(level, dog, arms)) {
			if (!fits(level, dog, chest)) {
				returnToGround(level, dog);
				return false;
			}
			arms = chest;
		}
		move(dog, arms);
		MushroomSittingPose.faceYaw(dog, owner.getYRot());
		return true;
	}

	private static boolean fits(ServerLevel level, MushroomYorkieEntity dog, Vec3 at) {
		return level.noCollision(dog, dog.getBoundingBox().move(at.subtract(dog.position())));
	}

	private static boolean safe(ServerLevel level, MushroomYorkieEntity dog, BlockPos pos) {
		return level.getWorldBorder().isWithinBounds(pos) && MushroomExpeditionFooting.travelStandable(level, dog, pos)
				&& !level.getBlockState(pos).is(Blocks.NETHER_PORTAL) && !level.getBlockState(pos).is(Blocks.END_PORTAL);
	}

	private void returnToGround(ServerLevel level, MushroomYorkieEntity dog) {
		if (safe(level, dog, lastGround)) move(dog, Vec3.atBottomCenterOf(lastGround));
		lastGround = null;
	}

	private static void move(MushroomYorkieEntity dog, Vec3 at) {
		dog.setPos(at);
		dog.resetFallDistance();
		MushroomMovement.stop(dog);
	}
}

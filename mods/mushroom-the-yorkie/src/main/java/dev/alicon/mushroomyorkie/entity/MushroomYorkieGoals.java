package dev.alicon.mushroomyorkie.entity;

import net.minecraft.world.entity.ai.goal.FloatGoal;
import net.minecraft.world.entity.ai.goal.LookAtPlayerGoal;
import net.minecraft.world.entity.ai.goal.RandomLookAroundGoal;
import net.minecraft.world.entity.ai.goal.RandomStrollGoal;
import net.minecraft.world.entity.ai.goal.SitWhenOrderedToGoal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

final class MushroomYorkieGoals {
	private MushroomYorkieGoals() {
	}

	static void register(MushroomYorkieEntity yorkie) {
		yorkie.addYorkieGoal(0, new FloatGoal(yorkie) {
			@Override
			public boolean canUse() {
				return !yorkie.diveSwim.diving() && super.canUse();
			}
		});
		yorkie.addYorkieGoal(0, new MushroomFireEscapeGoal(yorkie));
		yorkie.addYorkieGoal(0, new MushroomCampRetreatGoal(yorkie));
		// A critical meal can wake a sleeping pet; routine bowl care keeps its lower priority.
		yorkie.addYorkieGoal(1, new DomesticCareGoal(yorkie, true));
		yorkie.addYorkieGoal(2, new SleepAtNightGoal(yorkie));
		yorkie.addYorkieGoal(3, new NightStirGoal(yorkie));
		yorkie.addYorkieGoal(4, new IndoorPottyWarningGoal(yorkie));
		yorkie.addYorkieGoal(5, new DomesticCareGoal(yorkie));
		yorkie.addYorkieGoal(6, new FetchBallGoal(yorkie));
		yorkie.structureScentGoal = new StructureScentGoal(yorkie);
		yorkie.addYorkieGoal(7, yorkie.structureScentGoal);
		yorkie.addYorkieGoal(8, new BarkAtPeacefulMobsGoal(yorkie));
		yorkie.addYorkieGoal(9, new HesitantHostileMobGoal(yorkie));
		yorkie.addYorkieGoal(10, new MushroomTrainingWaitGoal(yorkie));
		yorkie.addYorkieGoal(10, new UntamedStayNearPlayerGoal(yorkie));
		yorkie.addYorkieGoal(11, new SitWhenOrderedToGoal(yorkie));
		yorkie.addYorkieGoal(12, new MushroomNearBankGoal(yorkie));
		yorkie.trailFollowingGoal = new MushroomTrailFollowingGoal(yorkie);
		yorkie.addYorkieGoal(12, yorkie.trailFollowingGoal);
		yorkie.addYorkieGoal(13, new CreativeProfileGoal(yorkie));
		yorkie.addYorkieGoal(14, new DaytimeBumShuffleGoal(yorkie));
		yorkie.addYorkieGoal(15, new RandomStrollGoal(yorkie, 0.9D, 80) {
			@Override
			protected Vec3 getPosition() {
				Vec3 target = super.getPosition();
				var owner = yorkie.getOwner();
				// An idle stroll should not send a companion far enough to trigger a return trip.
				if (target != null && owner != null && !owner.isSpectator()
						&& !target.closerThan(owner.position(), MushroomTrailFollowingGoal.FOLLOW_DISTANCE)) {
					return null;
				}
				return target;
			}
		});
		yorkie.addYorkieGoal(16, new LookAtPlayerGoal(yorkie, Player.class, 8.0F));
		yorkie.addYorkieGoal(17, new RandomLookAroundGoal(yorkie));
	}
}

package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.AreaEffectCloud;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.entity.monster.Creeper;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.monster.Monster;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.pathfinder.Path;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

final class MushroomCampRetreatGoal extends Goal {
	private static final int CAMP_RANGE = 24;
	private static final int SEARCH_RANGE = 5;
	private static final int MAX_FALLBACK_PATHS = 8;
	private static final int REPLAN_TICKS = 12;
	private static final double HOSTILE_CLEARANCE_SQR = 25;
	private static final double HOSTILE_DESTINATION_CLEARANCE_SQR = 36;
	private static final double VISIBLE_THREAT_RANGE = 8;
	private static final double VISIBLE_THREAT_RANGE_SQR = VISIBLE_THREAT_RANGE * VISIBLE_THREAT_RANGE;

	private final MushroomYorkieEntity dog;
	private BlockPos destination;
	private LivingEntity retreatAttacker;
	private boolean headingToCamp;
	private int replanTicks;

	MushroomCampRetreatGoal(MushroomYorkieEntity dog) {
		this.dog = dog;
		// Floating still supplies the jump input while the retreat chooses a route to shore.
		this.setFlags(EnumSet.of(Flag.MOVE));
	}

	@Override
	public boolean canUse() {
		if (!(this.dog.level() instanceof ServerLevel level) || !this.dog.isTame() || this.dog.isOrderedToSit()
				|| this.dog.isPassenger() || this.dog.isLeashed()
				|| MushroomYorkieStateQueries.ownerIsCreative(this.dog)) {
			return false;
		}
		var camp = this.dog.expeditionCamp;
		boolean onMagma = this.dog.onGround() && level.getBlockState(this.dog.getOnPos()).is(Blocks.MAGMA_BLOCK);
		var attacker = this.hostileAttacker(level);
		boolean attackerNearby = attacker != null && this.dog.distanceToSqr(attacker) < HOSTILE_CLEARANCE_SQR;
		boolean woundedThreat = MushroomYorkieStateQueries.badlyHurt(this.dog) && attacker != null
				&& this.dog.distanceToSqr(attacker) <= VISIBLE_THREAT_RANGE_SQR;
		boolean danger = onMagma || (this.dog.hurtTime > 0 && (camp.anchor() != null || attackerNearby))
				|| woundedThreat || isPrimedCreeper(attacker) && this.dog.distanceToSqr(attacker) <= VISIBLE_THREAT_RANGE_SQR
				|| inBreath(this.breathAt(level), this.dog.position());
		if (!camp.holding()) {
			return danger;
		}
		BlockPos mat = this.campIn(level);
		if (!danger && !attackerNearby && this.dog.getOwner() instanceof Player owner && owner.isAlive() && this.dog.distanceToSqr(owner) <= 4
				&& (mat == null || this.at(mat))) {
			camp.setHolding(false);
			return false;
		}
		return true;
	}

	@Override
	public boolean canContinueToUse() {
		return this.dog.expeditionCamp.holding() && this.canUse();
	}

	@Override
	public void start() {
		if (!this.dog.expeditionCamp.holding()) {
			this.dog.expeditionCamp.setHolding(true);
			MushroomYorkieSounds.bark(this.dog);
			if (this.dog.getOwner() instanceof Player owner) {
				MushroomCampInteractions.notice(owner, "camp_retreat");
			}
		}
		this.dog.setSleeping(false);
		this.replanTicks = 0;
	}

	@Override
	public void stop() {
		this.destination = null;
		this.retreatAttacker = null;
		this.dog.getNavigation().stop();
	}

	@Override
	public void tick() {
		if (!(this.dog.level() instanceof ServerLevel level)) {
			return;
		}
		var breath = this.breathAt(level);
		var attacker = this.hostileAttacker(level);
		BlockPos camp = this.campIn(level);
		if (this.destination != null && (!this.headingToCamp || this.destination.equals(camp))
				&& this.isSafe(level, this.destination, breath, attacker)) {
			if (this.at(this.destination)) {
				this.dog.getNavigation().stop();
			}
			if (--this.replanTicks > 0) {
				return;
			}
		}
		this.replanTicks = REPLAN_TICKS;
		this.destination = null;
		this.dog.getNavigation().stop();
		if (camp != null && this.tryReach(level, camp, breath, attacker)) {
			this.headingToCamp = true;
			return;
		}
		this.headingToCamp = false;
		this.holdAtSafeFooting(level, breath, attacker);
	}

	private void holdAtSafeFooting(ServerLevel level, List<AreaEffectCloud> breath, LivingEntity attacker) {
		BlockPos center = this.dog.blockPosition();
		if (this.isSafe(level, center, breath, attacker)) {
			this.destination = center;
			return;
		}
		List<BlockPos> alternatives = new ArrayList<>();
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-SEARCH_RANGE, -1, -SEARCH_RANGE),
				center.offset(SEARCH_RANGE, 1, SEARCH_RANGE))) {
			if (this.isSafe(level, pos, breath, attacker)) {
				alternatives.add(pos.immutable());
			}
		}
		alternatives.sort(Comparator.comparingDouble(pos -> this.dog.distanceToSqr(Vec3.atBottomCenterOf(pos))));
		for (int i = 0; i < Math.min(MAX_FALLBACK_PATHS, alternatives.size()); i++) {
			if (this.tryReach(level, alternatives.get(i), breath, attacker)) {
				return;
			}
		}
	}

	private boolean tryReach(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath, LivingEntity attacker) {
		if (!this.isSafe(level, pos, breath, attacker)) {
			return false;
		}
		if (!this.at(pos)) {
			Path path = this.dog.getNavigation().createPath(pos, 0);
			double speed = isPrimedCreeper(attacker) ? 1.75D : 1.25D;
			if (path == null || !path.canReach() || !this.safeRoute(level, path, attacker)
					|| !this.dog.getNavigation().moveTo(path, speed)) {
				return false;
			}
		}
		this.destination = pos;
		return true;
	}

	private boolean safeRoute(ServerLevel level, Path path, LivingEntity attacker) {
		BlockPos previous = this.dog.blockPosition();
		// An already cornered dog can walk out of danger without approaching the attacker again.
		double minimumClearance = attacker == null ? 0
				: Math.min(HOSTILE_CLEARANCE_SQR, attacker.distanceToSqr(Vec3.atBottomCenterOf(previous)));
		for (int node = 0; node < path.getNodeCount(); node++) {
			BlockPos step = path.getNode(node).asBlockPos();
			if (!previous.equals(step) && (MushroomExpeditionFooting.unsafeStep(level, previous, step)
					|| attacker != null && attacker.distanceToSqr(Vec3.atBottomCenterOf(step)) < minimumClearance)) {
				return false;
			}
			previous = step;
		}
		return true;
	}

	private BlockPos campIn(ServerLevel level) {
		var mark = this.dog.expeditionCamp.anchor();
		if (mark == null || !mark.dimension().equals(level.dimension())
				|| !mark.pos().closerThan(this.dog.blockPosition(), CAMP_RANGE)
				|| !level.hasChunkAt(mark.pos()) || !level.getBlockState(mark.pos()).is(ModBlocks.CAMP_MAT)) {
			return null;
		}
		return mark.pos();
	}

	private boolean at(BlockPos pos) {
		return this.dog.distanceToSqr(Vec3.atBottomCenterOf(pos)) <= 0.64;
	}

	private LivingEntity hostileAttacker(ServerLevel level) {
		var attacker = this.dog.getLastHurtByMob();
		if (attacker instanceof Enemy && attacker.isAlive() && attacker.level() == level) {
			this.retreatAttacker = attacker;
		} else if (!this.dog.expeditionCamp.holding()) {
			this.retreatAttacker = null;
		}
		if (this.retreatAttacker != null && (!this.retreatAttacker.isAlive() || this.retreatAttacker.level() != level)) {
			this.retreatAttacker = null;
		}
		AABB range = this.dog.getBoundingBox().inflate(VISIBLE_THREAT_RANGE, 3, VISIBLE_THREAT_RANGE);
		var primedCreeper = level.getEntitiesOfClass(Creeper.class, range, creeper -> isPrimedCreeper(creeper)
				&& this.dog.distanceToSqr(creeper) <= VISIBLE_THREAT_RANGE_SQR
				&& this.dog.getSensing().hasLineOfSight(creeper)).stream()
				.min(Comparator.comparingDouble(creeper -> this.dog.distanceToSqr(creeper))).orElse(null);
		if (primedCreeper != null) {
			this.retreatAttacker = primedCreeper;
			return primedCreeper;
		}
		if (MushroomYorkieStateQueries.badlyHurt(this.dog)) {
			var nearbyThreat = level.getEntitiesOfClass(Monster.class, range, monster ->
					this.dog.distanceToSqr(monster) <= VISIBLE_THREAT_RANGE_SQR
					&& MushroomYorkieStateQueries.isHostileThreat(this.dog, monster)
					&& this.dog.getSensing().hasLineOfSight(monster)).stream()
					.min(Comparator.comparingDouble(monster -> this.dog.distanceToSqr(monster))).orElse(null);
			if (nearbyThreat != null && (this.retreatAttacker == null
					|| this.dog.distanceToSqr(nearbyThreat) < this.dog.distanceToSqr(this.retreatAttacker))) {
				this.retreatAttacker = nearbyThreat;
			}
		}
		return this.retreatAttacker;
	}

	private static boolean isPrimedCreeper(LivingEntity entity) {
		return entity instanceof Creeper creeper && creeper.isAlive() && (creeper.isIgnited() || creeper.getSwellDir() > 0);
	}

	private boolean isSafe(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath, LivingEntity attacker) {
		var footing = Vec3.atBottomCenterOf(pos);
		return MushroomExpeditionFooting.standable(level, this.dog, pos) && !inBreath(breath, footing)
				&& (attacker == null || attacker.distanceToSqr(footing) >= HOSTILE_DESTINATION_CLEARANCE_SQR);
	}

	private List<AreaEffectCloud> breathAt(ServerLevel level) {
		if (!level.dimension().equals(Level.END)) {
			return List.of();
		}
		AABB area = this.dog.getBoundingBox().inflate(CAMP_RANGE + 6);
		return level.getEntitiesOfClass(AreaEffectCloud.class, area,
				cloud -> cloud.getOwner() instanceof EnderDragon);
	}

	private static boolean inBreath(List<AreaEffectCloud> clouds, Vec3 position) {
		for (AreaEffectCloud cloud : clouds) {
			double radius = cloud.getRadius() + 0.75;
			double dx = position.x - cloud.getX();
			double dz = position.z - cloud.getZ();
			if (Math.abs(position.y - cloud.getY()) < 2 && dx * dx + dz * dz <= radius * radius) {
				return true;
			}
		}
		return false;
	}
}

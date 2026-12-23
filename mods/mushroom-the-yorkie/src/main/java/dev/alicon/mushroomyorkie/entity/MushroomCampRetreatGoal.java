package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.AreaEffectCloud;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.entity.monster.Creeper;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.monster.Monster;
import net.minecraft.world.entity.monster.RangedAttackMob;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.pathfinder.Path;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

final class MushroomCampRetreatGoal extends Goal {
	private static final int CAMP_RANGE = 24;
	private static final int SEARCH_RANGE = 5;
	private static final int MAX_FALLBACK_PATHS = 12;
	private static final int REPLAN_TICKS = 12;
	private static final double HOSTILE_CLEARANCE_SQR = 25;
	private static final double HOSTILE_DESTINATION_CLEARANCE_SQR = 36;
	private static final double VISIBLE_THREAT_RANGE = 8;
	private static final double VISIBLE_THREAT_RANGE_SQR = VISIBLE_THREAT_RANGE * VISIBLE_THREAT_RANGE;
	private static final double VISIBLE_CREEPER_WARNING_SQR = 49;
	private static final double BANK_STROKE_PER_TICK = 0.15;

	private final MushroomYorkieEntity dog;
	private BlockPos destination;
	private LivingEntity retreatAttacker;
	private List<Monster> visibleThreats = List.of();
	private boolean headingToCamp;
	private boolean headingAway;
	private boolean crossingBank;
	private int replanTicks;

	MushroomCampRetreatGoal(MushroomYorkieEntity dog) {
		this.dog = dog;
		// Floating still supplies the jump input while the retreat chooses a route to shore.
		this.setFlags(EnumSet.of(Flag.MOVE));
	}

	@Override
	public boolean canUse() {
		if (!(this.dog.level() instanceof ServerLevel level) || !canRetreat(this.dog)) {
			return false;
		}
		var camp = this.dog.expeditionCamp;
		boolean onMagma = this.dog.onGround() && level.getBlockState(this.dog.getOnPos()).is(Blocks.MAGMA_BLOCK);
		var breath = this.breathAt(level);
		boolean unsafeGround = onMagma || inBreath(breath, this.dog.position());
		// WrHPmN: a stay order still lets Mushroom step clear when his seat becomes dangerous.
		if (this.dog.isOrderedToSit()) {
			if (camp.holding()) {
				BlockPos mat = markedMat(level, this.dog);
				if (mat == null || this.at(level, mat) && this.dog.hurtTime == 0) {
					camp.setHolding(false);
				} else if (this.dog.onGround() && !this.at(level, mat)
						&& this.isSafe(level, mat, breath, this.hostileAttacker(level))) {
					return true;
				}
			}
			return unsafeGround;
		}
		var attacker = this.hostileAttacker(level);
		boolean attackerNearby = attacker != null && this.dog.distanceToSqr(attacker) < HOSTILE_CLEARANCE_SQR;
		boolean attackerInRange = attacker != null && this.dog.distanceToSqr(attacker) <= VISIBLE_THREAT_RANGE_SQR;
		boolean woundedThreat = MushroomYorkieStateQueries.badlyHurt(this.dog) && attackerInRange;
		boolean danger = unsafeGround || (this.dog.hurtTime > 0 && (camp.anchor() != null || attackerNearby))
				|| woundedThreat || this.creeperInWarningRange(attacker);
		if (!camp.holding()) {
			return danger;
		}
		BlockPos mat = markedMat(level, this.dog);
		if (!danger && !attackerInRange && this.dog.getOwner() instanceof Player owner && owner.isAlive()
				&& this.withinReachOf(owner)
				&& (mat == null || this.at(level, mat))) {
			camp.setHolding(false);
			return false;
		}
		return true;
	}

	private boolean withinReachOf(Player owner) {
		double reach = owner.entityInteractionRange();
		return owner.level() == this.dog.level()
				&& this.dog.getBoundingBox().distanceToSqr(owner.getEyePosition()) <= reach * reach
				&& owner.hasLineOfSight(this.dog);
	}

	@Override
	public boolean canContinueToUse() {
		return (this.dog.isOrderedToSit() || this.dog.expeditionCamp.holding()) && this.canUse();
	}

	@Override
	public void start() {
		if (!this.dog.isOrderedToSit() && !this.dog.expeditionCamp.holding()) {
			this.dog.expeditionCamp.setHolding(true);
			MushroomYorkieSounds.bark(this.dog);
			if (this.dog.getOwner() instanceof Player owner) {
				MushroomCampInteractions.notice(owner, "camp_retreat");
			}
		}
		this.dog.setSleeping(false);
		this.dog.setInSittingPose(false);
		this.replanTicks = 0;
	}

	@Override
	public void stop() {
		this.destination = null;
		this.retreatAttacker = null;
		this.visibleThreats = List.of();
		this.crossingBank = false;
		this.dog.getNavigation().stop();
	}

	@Override
	public void tick() {
		if (!(this.dog.level() instanceof ServerLevel level)) {
			return;
		}
		var breath = this.breathAt(level);
		var attacker = this.hostileAttacker(level);
		boolean swimming = this.swimming(level);
		// Finish the escape to the same clearance we require for a dry destination before turning.
		this.crossingBank = attacker != null && this.dog.distanceToSqr(attacker) < HOSTILE_DESTINATION_CLEARANCE_SQR
				&& (swimming || this.crossingBank);
		if (this.crossingBank && !swimming && this.dog.onGround() && this.stepAway(level, breath, attacker)) {
			this.destination = null;
			return;
		}
		BlockPos camp = this.dog.expeditionCamp.holding() ? markedMat(level, this.dog) : null;
		boolean exposed = attacker instanceof RangedAttackMob && !this.dog.isOrderedToSit()
				&& attacker.hasLineOfSight(this.dog);
		// A landing can finish the escape before the path does. Stay on that bank instead of jumping back.
		if (!exposed && camp == null && !swimming && this.dog.onGround()
				&& this.isSafe(level, this.dog.blockPosition(), breath, attacker)
				&& this.clearanceSqr(this.dog.position(), attacker) >= HOSTILE_DESTINATION_CLEARANCE_SQR) {
			this.dog.getNavigation().stop();
			this.destination = this.dog.blockPosition();
			return;
		}
		if (this.destination != null && (!this.headingToCamp || this.destination.equals(camp))
				&& (this.isSafe(level, this.destination, breath, attacker)
						|| this.headingAway && this.canKeepMovingAway(level, this.destination, breath, attacker))) {
			if (this.at(level, this.destination)) {
				this.dog.getNavigation().stop();
			} else if (this.headingAway && this.dog.horizontalCollision && this.dog.isInWater()) {
				this.swimUpToBank(this.destination);
			}
			if (--this.replanTicks > 0) {
				return;
			}
		}
		this.replanTicks = REPLAN_TICKS;
		this.destination = null;
		this.headingAway = false;
		this.dog.getNavigation().stop();
		if (camp != null && this.tryReach(level, camp, breath, attacker)) {
			this.headingToCamp = true;
			return;
		}
		// A blocked return ends at safe footing with the original sit order intact.
		if (camp != null && this.dog.isOrderedToSit() && this.isSafe(level, this.dog.blockPosition(), breath, attacker)) {
			this.dog.expeditionCamp.setHolding(false);
		}
		this.headingToCamp = false;
		this.holdAtSafeFooting(level, breath, attacker, exposed);
	}

	private boolean stepAway(ServerLevel level, List<AreaEffectCloud> breath, LivingEntity attacker) {
		Vec3 feet = this.dog.position();
		Vec3 step = null;
		double clearance = this.clearanceSqr(feet, attacker);
		for (Direction direction : Direction.Plane.HORIZONTAL) {
			Vec3 stride = new Vec3(direction.getStepX(), 0, direction.getStepZ());
			Vec3 target = feet.add(stride);
			BlockPos tile = BlockPos.containing(target);
			double targetClearance = this.clearanceSqr(target, attacker);
			// Walk along the bank at the current offset. Turning inward to a block centre can take him back toward danger.
			if (targetClearance > clearance && this.isDryFooting(level, tile, breath)
					&& !MushroomExpeditionFooting.unsafeStep(level, this.dog.blockPosition(), tile)
					&& level.noCollision(this.dog, this.dog.getBoundingBox().deflate(1.0E-4D).expandTowards(stride))) {
				step = target;
				clearance = targetClearance;
			}
		}
		if (step == null) return false;
		this.dog.getNavigation().stop();
		this.dog.getMoveControl().setWantedPosition(step.x, step.y, step.z, 1.25D);
		this.dog.expeditionCamp.recordShelterMove();
		return true;
	}

	private void holdAtSafeFooting(ServerLevel level, List<AreaEffectCloud> breath, LivingEntity attacker, boolean exposed) {
		BlockPos center = this.dog.blockPosition();
		boolean clear = this.isSafe(level, center, breath, attacker);
		if (!exposed && clear) {
			this.destination = center;
			return;
		}
		// XitRvv: six blocks still leaves a clear shot. Prefer a reachable tile behind terrain.
		List<BlockPos> cover = new ArrayList<>();
		List<BlockPos> alternatives = new ArrayList<>();
		List<BlockPos> awaySteps = new ArrayList<>();
		boolean leaveWater = exposed && this.swimming(level);
		List<BlockPos> banks = new ArrayList<>();
		int drop = exposed ? (int) MushroomExpeditionFooting.SAFE_DROP : 1;
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-SEARCH_RANGE, -drop, -SEARCH_RANGE),
				center.offset(SEARCH_RANGE, 1, SEARCH_RANGE))) {
			if (!this.isDryFooting(level, pos, breath)) {
				continue;
			}
			if (leaveWater && this.increasesClearance(pos, attacker)) {
				banks.add(pos.immutable());
			}
			if (this.hasHostileClearance(pos, attacker)) {
				if (exposed && !this.at(level, pos) && this.behindCover(level, pos, attacker)) {
					cover.add(pos.immutable());
				} else {
					alternatives.add(pos.immutable());
				}
			} else if (!this.at(level, pos) && this.increasesClearance(pos, attacker)) {
				awaySteps.add(pos.immutable());
			}
		}
		// Reach a nearby dry bank before choosing distant cover across open water.
		if (!banks.isEmpty() && this.reachClosest(level, banks, attacker, false)) {
			this.headingAway = true;
			return;
		}
		if (!cover.isEmpty() && this.reachClosest(level, cover, attacker, true)) {
			return;
		}
		if (clear) {
			this.destination = center;
			return;
		}
		if (!this.reachClosest(level, alternatives, attacker, !this.dog.isOrderedToSit())) {
			// Keep taking dry steps away from the threat when safe cover is beyond the search area.
			this.headingAway = this.reachClosest(level, awaySteps, attacker, false);
			// lG5NWG: when no safe path starts at the lip, step away on supported ground and try again.
			if (!this.headingAway && attacker != null && this.dog.onGround()) {
				this.stepAway(level, breath, attacker);
			}
		}
	}

	private boolean behindCover(ServerLevel level, BlockPos pos, LivingEntity attacker) {
		Vec3 eyes = Vec3.atBottomCenterOf(pos).add(0, this.dog.getEyeHeight(), 0);
		return level.clip(new ClipContext(attacker.getEyePosition(), eyes, ClipContext.Block.COLLIDER,
				ClipContext.Fluid.NONE, attacker)).getType() == HitResult.Type.BLOCK;
	}

	private boolean reachClosest(ServerLevel level, List<BlockPos> destinations, LivingEntity attacker, boolean preferOwner) {
		Player owner = preferOwner && this.dog.getOwner() instanceof Player player && player.level() == level && player.isAlive()
				? player : null;
		if (owner != null && !isPrimedCreeper(attacker)) {
			// Prefer cover near the owner. When the threat is between them, the dog can still move away to safety.
			destinations.sort(Comparator.comparingDouble(pos -> {
				Vec3 center = Vec3.atBottomCenterOf(pos);
				return owner.distanceToSqr(center) + 0.25D * this.dog.distanceToSqr(center);
			}));
		} else {
			destinations.sort(Comparator.comparingDouble(pos -> this.dog.distanceToSqr(Vec3.atBottomCenterOf(pos))));
		}
		for (int i = 0; i < Math.min(MAX_FALLBACK_PATHS, destinations.size()); i++) {
			if (this.moveTo(level, destinations.get(i), attacker)) {
				return true;
			}
		}
		return false;
	}

	private boolean tryReach(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath, LivingEntity attacker) {
		return this.isSafe(level, pos, breath, attacker) && this.moveTo(level, pos, attacker);
	}

	private boolean moveTo(ServerLevel level, BlockPos pos, LivingEntity attacker) {
		if (!this.at(level, pos)) {
			Path path = this.dog.getNavigation().createPath(pos, 0);
			double speed = isPrimedCreeper(attacker) || this.swimming(level) ? 1.75D : 1.25D;
			if (path == null || !path.canReach() || !this.safeRoute(level, path, attacker)
					|| !this.dog.getNavigation().moveTo(path, speed)) {
				return false;
			}
			this.dog.expeditionCamp.recordShelterMove();
		}
		this.destination = pos;
		return true;
	}

	private boolean safeRoute(ServerLevel level, Path path, LivingEntity attacker) {
		BlockPos previous = this.dog.blockPosition();
		// An already cornered dog can walk out of danger without approaching the attacker again.
		double minimumClearance = Math.min(HOSTILE_CLEARANCE_SQR,
				this.clearanceSqr(Vec3.atBottomCenterOf(previous), attacker));
		for (int node = 0; node < path.getNodeCount(); node++) {
			BlockPos step = path.getNode(node).asBlockPos();
			if (!previous.equals(step) && (MushroomExpeditionFooting.unsafeStep(level, previous, step)
					|| this.clearanceSqr(Vec3.atBottomCenterOf(step), attacker) < minimumClearance)) {
				return false;
			}
			previous = step;
		}
		return true;
	}

	// 5zTfRT: the dragon hit Mushroom beside his marked mat and threw him eight blocks out of cover.
	static void rememberCampHit(ServerLevel level, MushroomYorkieEntity dog) {
		if (!dog.isOrderedToSit() || !canRetreat(dog)) return;
		BlockPos mat = markedMat(level, dog);
		if (mat != null && dog.distanceToSqr(Vec3.atBottomCenterOf(mat)) <= 4) {
			dog.expeditionCamp.setHolding(true);
		}
	}

	static boolean canRetreat(MushroomYorkieEntity dog) {
		return dog.isTame() && !dog.isPassenger() && !dog.isLeashed()
				&& !MushroomYorkieStateQueries.ownerIsCreative(dog);
	}

	static BlockPos markedMat(ServerLevel level, MushroomYorkieEntity dog) {
		var mark = dog.expeditionCamp.anchor();
		if (mark == null || !mark.dimension().equals(level.dimension())
				|| !mark.pos().closerThan(dog.blockPosition(), CAMP_RANGE)
				|| !level.hasChunkAt(mark.pos()) || !level.getBlockState(mark.pos()).is(ModBlocks.CAMP_MAT)) {
			return null;
		}
		return mark.pos();
	}

	private boolean at(ServerLevel level, BlockPos pos) {
		return !this.swimming(level) && this.dog.onGround()
				&& this.dog.distanceToSqr(Vec3.atBottomCenterOf(pos)) <= 0.64;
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
		// Warn before the fuse when the terrain puts Mushroom above a visible creeper.
		var creeper = level.getEntitiesOfClass(Creeper.class, this.dog.getBoundingBox().inflate(VISIBLE_THREAT_RANGE),
				candidate -> this.creeperInWarningRange(candidate) && this.dog.getSensing().hasLineOfSight(candidate))
				.stream().min(Comparator.<Creeper>comparingInt(candidate -> isPrimedCreeper(candidate) ? 0 : 1)
						.thenComparingDouble(this.dog::distanceToSqr)).orElse(null);
		if (creeper != null) {
			this.retreatAttacker = creeper;
		}
		boolean wounded = MushroomYorkieStateQueries.badlyHurt(this.dog);
		this.visibleThreats = this.retreatAttacker == null && !wounded ? List.of()
				: level.getEntitiesOfClass(Monster.class, range, monster ->
						this.dog.distanceToSqr(monster) <= VISIBLE_THREAT_RANGE_SQR
						&& MushroomYorkieStateQueries.isHostileThreat(this.dog, monster)
						&& this.dog.getSensing().hasLineOfSight(monster));
		if (creeper == null && wounded) {
			var nearbyThreat = this.visibleThreats.stream()
					.min(Comparator.comparingDouble(monster -> this.dog.distanceToSqr(monster))).orElse(null);
			if (nearbyThreat != null && (this.retreatAttacker == null
					|| this.dog.distanceToSqr(nearbyThreat) < this.dog.distanceToSqr(this.retreatAttacker))) {
				this.retreatAttacker = nearbyThreat;
			}
		}
		return this.retreatAttacker;
	}

	private boolean creeperInWarningRange(LivingEntity entity) {
		return entity instanceof Creeper && entity.isAlive()
				&& this.dog.distanceToSqr(entity) <= (isPrimedCreeper(entity) ? VISIBLE_THREAT_RANGE_SQR : VISIBLE_CREEPER_WARNING_SQR);
	}

	private static boolean isPrimedCreeper(LivingEntity entity) {
		return entity instanceof Creeper creeper && creeper.isAlive() && (creeper.isIgnited() || creeper.getSwellDir() > 0);
	}

	private boolean isSafe(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath, LivingEntity attacker) {
		return this.hasHostileClearance(pos, attacker) && this.isDryFooting(level, pos, breath);
	}

	private boolean isDryFooting(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath) {
		return MushroomExpeditionFooting.standable(level, this.dog, pos) && !inBreath(breath, Vec3.atBottomCenterOf(pos));
	}

	// AWKuBd: a retreat from one zombie can lead straight into another.
	// Judge the route and the landing by the closest threat at each step.
	private double clearanceSqr(Vec3 pos, LivingEntity attacker) {
		if (attacker == null) return Double.POSITIVE_INFINITY;
		double clearance = attacker.distanceToSqr(pos);
		for (var threat : this.visibleThreats) {
			clearance = Math.min(clearance, threat.distanceToSqr(pos));
		}
		return clearance;
	}

	private boolean hasHostileClearance(BlockPos pos, LivingEntity attacker) {
		return this.clearanceSqr(Vec3.atBottomCenterOf(pos), attacker) >= HOSTILE_DESTINATION_CLEARANCE_SQR;
	}

	private boolean canKeepMovingAway(ServerLevel level, BlockPos pos, List<AreaEffectCloud> breath, LivingEntity attacker) {
		return attacker != null && !this.at(level, pos) && this.increasesClearance(pos, attacker)
				&& this.isDryFooting(level, pos, breath);
	}

	private boolean swimming(ServerLevel level) {
		// The collision box can catch the edge of the bank while his feet are still over water.
		BlockPos below = this.dog.blockPosition().below();
		var floor = level.getBlockState(below);
		return this.dog.isInWater() || floor.getFluidState().is(FluidTags.WATER)
				&& !floor.isFaceSturdy(level, below, Direction.UP);
	}

	private void swimUpToBank(BlockPos bank) {
		Vec3 position = this.dog.position();
		Vec3 step = Vec3.atBottomCenterOf(bank).subtract(position);
		if (step.y > 0 && step.y <= 1 && step.horizontalDistanceSqr() <= 1
				&& MushroomClearAscent.canReach(this.dog, position, step.y)) {
			Vec3 velocity = this.dog.getDeltaMovement();
			this.dog.setDeltaMovement(velocity.x, Math.max(velocity.y, BANK_STROKE_PER_TICK), velocity.z);
		}
	}

	private boolean increasesClearance(BlockPos pos, LivingEntity attacker) {
		return this.clearanceSqr(Vec3.atBottomCenterOf(pos), attacker) > this.clearanceSqr(this.dog.position(), attacker);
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

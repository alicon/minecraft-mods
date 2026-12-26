package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.item.YorkieFetchToyStacks;
import dev.alicon.mushroomyorkie.pet.DoggyDaycarePolicy;
import dev.alicon.mushroomyorkie.pet.PetNeeds;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.network.syncher.EntityDataAccessor;
import net.minecraft.network.syncher.EntityDataSerializers;
import net.minecraft.network.syncher.SynchedEntityData;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.AgeableMob;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.MoverType;
import net.minecraft.world.entity.ai.attributes.AttributeSupplier;
import net.minecraft.world.entity.ai.goal.Goal;
import net.minecraft.world.entity.animal.Animal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.NetherPortalBlock;
import net.minecraft.world.level.block.Portal;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.level.storage.ValueInput;
import net.minecraft.world.level.storage.ValueOutput;
import net.minecraft.world.phys.Vec3;

/** Tameable Yorkie companion entity that adapts Minecraft events to Mushroom's pet state. */
public final class MushroomYorkieEntity extends net.minecraft.world.entity.TamableAnimal {
	private static final float TINY_DOG_PITCH = 1.35F;
	static final int NEEDS_INTERVAL_TICKS = 200;
	static final int BARK_INTERVAL_TICKS = 100;
	static final double PEACEFUL_MOB_SEARCH_RADIUS = 10.0D;
	static final double HOSTILE_MOB_SEARCH_RADIUS = 12.0D;
	static final double UNTAMED_PLAYER_STICK_RADIUS = 18.0D;
	static final double UNTAMED_PLAYER_RETURN_RADIUS = 8.0D;
	static final double UNTAMED_PLAYER_TOO_CLOSE_RADIUS = 3.0D;

	/** Synced/rendered flight-trick sentinel; keep ids stable across Minecraft target source sets. */
	public static final int FLIGHT_TRICK_NONE = 0;
	/** Synced/rendered barrel-roll id used by MushroomFlightController and client render state. */
	public static final int FLIGHT_TRICK_BARREL_ROLL = 1;
	/** Synced/rendered loop id used by MushroomFlightController and client render state. */
	public static final int FLIGHT_TRICK_LOOP = 2;
	/** Flight trick duration consumed by movement and animation interpolation. */
	public static final int FLIGHT_TRICK_DURATION_TICKS = 36;

	private static final EntityDataAccessor<Integer> DATA_FLIGHT_TRICK_TYPE = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.INT);
	private static final EntityDataAccessor<Integer> DATA_FLIGHT_TRICK_TICKS = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.INT);
	private static final EntityDataAccessor<Boolean> DATA_SLEEPING = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.BOOLEAN);
	private static final EntityDataAccessor<Boolean> DATA_HARNESS = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.BOOLEAN);
	private static final EntityDataAccessor<Integer> DATA_DIVE_PAWS = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.INT);
	private static final EntityDataAccessor<Integer> DATA_COAT_INDEX = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.INT);
	private static final EntityDataAccessor<Boolean> DATA_DAYCARE_CLIENT = SynchedEntityData.defineId(MushroomYorkieEntity.class, EntityDataSerializers.BOOLEAN);
	static final double CREATIVE_FLIGHT_FOLLOW_DISTANCE_SQ = 6.25D;
	static final double CREATIVE_FLIGHT_SPEED = 0.22D;

	PetNeeds needs = new PetNeeds();
	long lastHungerTick = -1;
	boolean restingForHunger;
	final MushroomCarry carry = new MushroomCarry();
	final MushroomDomesticState domestic = new MushroomDomesticState();
	final MushroomReliefState relief = new MushroomReliefState();
	final MushroomPeacefulMobMemory peacefulMobMemory = new MushroomPeacefulMobMemory();
	final MushroomTrustState trust = new MushroomTrustState();
	final MushroomOwnerPresenceState ownerPresence = new MushroomOwnerPresenceState();
	final MushroomLeaveItTraining leaveItTraining = new MushroomLeaveItTraining();
	final MushroomDiveTraining diveTraining = new MushroomDiveTraining();
	final MushroomDiveSwim diveSwim = new MushroomDiveSwim();
	final MushroomCampState expeditionCamp = new MushroomCampState();
	final StructureScentState structureScent = new StructureScentState();
	StructureScentGoal structureScentGoal;
	net.minecraft.core.GlobalPos lastWarnedTrailStep;
	MushroomTrailFollowingGoal trailFollowingGoal;
	final MushroomCreativeFlightRecovery creativeRecoveryFlight = new MushroomCreativeFlightRecovery();
	final MushroomFlightRoute fetchFlight = new MushroomFlightRoute(this);
	final MushroomWaterEscape waterEscape = new MushroomWaterEscape(this);
	private final MushroomSleepInteractionTracker sleepInteractions = new MushroomSleepInteractionTracker();
	int nightWakeTicks;
	int scaredRunTicks;
	int darkPanicTicks;
	long daycareAssignedDay = -1L;
	DoggyDaycarePolicy.DailyLog daycareDailyLog = DoggyDaycarePolicy.DailyLog.empty(-1L);

	/**
	 * Creates a Mushroom Yorkie entity instance.
	 *
	 * @param entityType registered Yorkie entity type
	 * @param level world the entity belongs to
	 */
	public MushroomYorkieEntity(EntityType<? extends MushroomYorkieEntity> entityType, Level level) {
		super(entityType, level);
	}

	@Override
	protected void defineSynchedData(SynchedEntityData.Builder builder) {
		super.defineSynchedData(builder);
		builder.define(DATA_FLIGHT_TRICK_TYPE, FLIGHT_TRICK_NONE);
		builder.define(DATA_FLIGHT_TRICK_TICKS, 0);
		builder.define(DATA_SLEEPING, false);
		builder.define(DATA_HARNESS, false);
		builder.define(DATA_DIVE_PAWS, 0);
		builder.define(DATA_COAT_INDEX, DoggyDaycarePolicy.COAT_MUSHROOM);
		builder.define(DATA_DAYCARE_CLIENT, false);
	}

	/** Coat variant index (0 = classic Mushroom; 1..5 = distinct daycare client coats). */
	public int getCoatIndex() {
		return DoggyDaycarePolicy.clampCoatIndex(this.entityData.get(DATA_COAT_INDEX));
	}

	/** Sets which coat this pup wears. */
	public void setCoatIndex(int coatIndex) {
		this.entityData.set(DATA_COAT_INDEX, DoggyDaycarePolicy.clampCoatIndex(coatIndex));
	}

	/** Whether this Yorkie is a visiting Doggy Daycare client pup. */
	public boolean isDaycareClient() {
		return this.entityData.get(DATA_DAYCARE_CLIENT);
	}

	/** Marks this pup as a daycare client. */
	public void setDaycareClient(boolean client) {
		this.entityData.set(DATA_DAYCARE_CLIENT, client);
	}

	/** Returns the game day this pup was dropped off. */
	public long getDaycareAssignedDay() {
		return this.daycareAssignedDay;
	}

	/** Records the game day this pup was dropped off. */
	public void setDaycareAssignedDay(long day) {
		this.daycareAssignedDay = day;
	}

	/** Configures this pup as a visiting daycare client with its distinct coat and harness for leads. */
	public void configureAsDaycareClient(int coatIndex, long assignedDay) {
		setDaycareClient(true);
		setCoatIndex(coatIndex);
		setDaycareAssignedDay(assignedDay);
		setHarness(true);
	}

	DoggyDaycarePolicy.DailyResult consumeDaycareCare(DoggyDaycarePolicy.CareTask task, long currentDay) {
		var result = DoggyDaycarePolicy.consumeDailyCare(this.daycareDailyLog, task, currentDay);
		this.daycareDailyLog = result.nextLog();
		return result;
	}

	/** Earned shared swims, synchronized for the guide and native observations. */
	public int getDiveTrainingPaws() {
		return this.entityData.get(DATA_DIVE_PAWS);
	}

	void setDiveTrainingPaws(int paws) {
		this.entityData.set(DATA_DIVE_PAWS, MushroomDiveTraining.bounded(paws));
	}

	@Override
	public int getMaxAirSupply() {
		return super.getMaxAirSupply() + (this.diveTraining != null && this.getDiveTrainingPaws() >= MushroomDiveTraining.TRAINED
				? MushroomDiveTraining.TRAINED_EXTRA_AIR : 0);
	}

	@Override
	protected int decreaseAirSupply(int air) {
		return this.getDiveTrainingPaws() >= MushroomDiveTraining.MASTER ? this.getMaxAirSupply() : super.decreaseAirSupply(air);
	}

	public static AttributeSupplier.Builder createAttributes() {
		return MushroomYorkieAttributes.create();
	}

	@Override
	protected void registerGoals() {
		MushroomYorkieGoals.register(this);
	}

	void addYorkieGoal(int priority, Goal goal) {
		this.goalSelector.addGoal(priority, goal);
	}

	boolean isChasingPeacefulAnimal(Animal animal) {
		return this.goalSelector.getAvailableGoals().stream().anyMatch(wrapped -> wrapped.isRunning()
				&& wrapped.getGoal() instanceof BarkAtPeacefulMobsGoal barking && barking.isChasing(animal));
	}

	boolean pursuedOwnersMount(Animal animal) {
		return this.goalSelector.getAvailableGoals().stream().anyMatch(wrapped ->
				wrapped.getGoal() instanceof BarkAtPeacefulMobsGoal barking && barking.pursuedOwnersMount(animal));
	}

	@Override
	public boolean isFood(ItemStack stack) {
		return MushroomFoodPolicy.isYorkieTreat(stack);
	}

	@Override
	public InteractionResult mobInteract(Player player, InteractionHand hand) {
		InteractionResult handled = MushroomYorkieInteractions.handle(this, player, hand);
		return handled != null ? handled : super.mobInteract(player, hand);
	}

	void useInteractionItem(Player player, InteractionHand hand, ItemStack stack) {
		this.usePlayerItem(player, hand, stack);
	}

	/** Claims trust and vanilla taming together; use this path so one-owner checks and AI state stay aligned. */
	public void claimFor(Player player) {
		this.trust.claim(player);
		this.scaredRunTicks = 0;
		this.tame(player);
		this.setOwner(player);
		this.setMushroomOrderedToSit(false);
		this.setSleeping(false);
		if (this.level() instanceof ServerLevel level && level.getEntity(this.getUUID()) == this) {
			MushroomCompanions.record(level, this);
		}
	}

	UUID companionOwnerId() {
		UUID trusted = this.trust.trustedPlayerUuid();
		var owner = this.getOwnerReference();
		return trusted != null ? trusted : owner == null ? null : owner.getUUID();
	}

	boolean handleSleepingInteract(Player player) {
		return this.sleepInteractions.handle(this, player);
	}

	@Override
	protected void customServerAiStep(ServerLevel level) {
		super.customServerAiStep(level);
		MushroomYorkieServerAi.tick(this, level);
	}

	@Override
	public boolean isPushable() {
		return !this.isOrderedToSit() && super.isPushable();
	}

	@Override
	public void move(MoverType type, Vec3 movement) {
		super.move(type, type == MoverType.SELF && this.trailFollowingGoal != null
				? this.trailFollowingGoal.guardStride(movement) : movement);
	}

	@Override
	public void setAsInsidePortal(Portal portal, BlockPos position) {
		// An unled companion uses owner travel, even if he wanders into the portal.
		if (portal instanceof NetherPortalBlock && this.isTame() && !(this.getLeashHolder() instanceof Player)) {
			return;
		}
		super.setAsInsidePortal(portal, position);
	}

	@Override
	protected boolean canFlyToOwner() {
		return MushroomYorkieStateQueries.ownerIsCreative(this);
	}

	@Override
	public boolean shouldTryTeleportToOwner() {
		return MushroomTrailFollowingGoal.shouldTryTeleportToOwner(this);
	}

	@Override
	protected double getDefaultGravity() {
		// The visual doghouse mattress is above its collisionless floor.
		return MushroomYorkieStateQueries.restingInDoghouse(this) ? 0.0D : super.getDefaultGravity();
	}

	boolean isMushroomSleeping() {
		return this.entityData.get(DATA_SLEEPING);
	}

	void setSleeping(boolean sleeping) {
		MushroomSittingPose.setSleeping(this, sleeping);
	}

	void setSleepingData(boolean sleeping) {
		this.entityData.set(DATA_SLEEPING, sleeping);
	}

	/** Public render/query hook for the custom sleep pose; vanilla sitting may also be true while sleeping. */
	public boolean isCurledUpSleeping() {
		return this.isMushroomSleeping();
	}

	/** Harness gate for leash behavior; interactions should mutate harness through MushroomYorkieInteractions. */
	public boolean hasHarness() {
		return this.entityData.get(DATA_HARNESS);
	}

	/** Indicates that the dog is waiting for the owner's return or recall after a retreat. */
	public boolean isHoldingExpeditionShelter() {
		return this.expeditionCamp.holding();
	}

	/** Whether to render the padded vest on the existing harness. */
	public boolean hasExpeditionVest() {
		return this.hasHarness() && MushroomExpeditionEquipment.isVest(MushroomExpeditionEquipment.vest(this));
	}

	/** Whether the equipped vest has scute plates. */
	public boolean hasScutePlates() {
		return this.hasHarness() && MushroomExpeditionEquipment.vest(this).is(dev.alicon.mushroomyorkie.item.ModItems.PLATED_VEST);
	}

	/** Whether visible damage should be shown on the equipped vest. */
	public boolean isExpeditionVestCracked() {
		return MushroomExpeditionEquipment.cracked(MushroomExpeditionEquipment.vest(this));
	}

	void setHarness(boolean harness) {
		this.entityData.set(DATA_HARNESS, harness);
	}

	void setMushroomOrderedToSit(boolean sitting) {
		MushroomSittingPose.setOrderedToSit(this, sitting);
	}

	/** Loaded-world owner lookup for the one-Mushroom-per-player rule; unloaded chunks are intentionally ignored. */
	public static boolean hasLoadedMushroomOwnedBy(ServerLevel level, Player player) {
		return !level.getEntities(
				EntityTypeTest.forClass(MushroomYorkieEntity.class),
				yorkie -> yorkie.belongsTo(player)
		).isEmpty();
	}

	/** Ownership predicate shared by trust logic and config-gated duplicate-claim checks. */
	public boolean belongsTo(Player player) {
		return this.trust.belongsTo(this, player);
	}

	void mutePeacefulMobBarking(ServerLevel level) {
		this.ownerPresence.mutePeacefulMobBarking(level, this);
	}

	boolean peacefulMobBarkingMuted(ServerLevel level) {
		return this.ownerPresence.peacefulMobBarkingMuted(level);
	}

	void hurtFromNeglect(ServerLevel level, float amount) {
		this.hurtServer(level, level.damageSources().starve(), amount);
	}

	void recordOwnerContact(ServerLevel level) {
		this.ownerPresence.recordOwnerContact(level);
	}

	/** Last server game time when Mushroom was near or recovered by its owner. */
	public long lastOwnerContactGameTime() {
		return this.ownerPresence.lastOwnerContactGameTime();
	}

	/** Clears stuck/passenger state after lost-owner recovery and records fresh owner contact. */
	public void recoverWithOwner(ServerLevel level) {
		this.ownerPresence.recoverWithOwner(this, level);
	}

	/** Leave enough time to move away; vanilla's three-second cooldown allowed immediate reboarding. */
	void dismountForOwner() {
		this.stopRiding();
		MushroomMovement.stop(this);
		this.boardingCooldown = Math.max(this.boardingCooldown, MushroomOwnerCommandInteractions.DISMOUNT_GRACE_TICKS);
	}

	@Override
	protected boolean canRide(Entity vehicle) {
		return !MushroomYorkieStateQueries.ownerIsCreativeFlying(this) && super.canRide(vehicle);
	}

	@Override
	public boolean canBeLeashed() {
		return this.hasHarness() && super.canBeLeashed();
	}

	void setFlightTrick(int type, int ticks) {
		this.entityData.set(DATA_FLIGHT_TRICK_TYPE, type);
		this.entityData.set(DATA_FLIGHT_TRICK_TICKS, ticks);
	}

	void setFlightTrickTicks(int ticks) {
		this.entityData.set(DATA_FLIGHT_TRICK_TICKS, ticks);
	}

	/** Renderer-visible flight trick id; values are stable constants shared with client animation code. */
	public int getFlightTrickType() {
		return this.entityData.get(DATA_FLIGHT_TRICK_TYPE);
	}

	/** Remaining renderer-visible trick ticks for interpolation against FLIGHT_TRICK_DURATION_TICKS. */
	public int getFlightTrickTicks() {
		return this.entityData.get(DATA_FLIGHT_TRICK_TICKS);
	}

	@Override
	protected void addAdditionalSaveData(ValueOutput output) {
		super.addAdditionalSaveData(output);
		MushroomYorkiePersistence.save(this, output);
	}

	@Override
	protected void readAdditionalSaveData(ValueInput input) {
		super.readAdditionalSaveData(input);
		MushroomYorkiePersistence.read(this, input);
	}

	@Override
	public boolean hurtServer(ServerLevel level, DamageSource damageSource, float amount) {
		float absorbed = MushroomExpeditionEquipment.absorption(this, damageSource, amount);
		boolean hurt = super.hurtServer(level, damageSource, amount - absorbed);
		if (hurt && this.isAlive()) {
			MushroomExpeditionEquipment.wear(this, absorbed);
			if (damageSource.getDirectEntity() instanceof Mob) {
				MushroomCampRetreatGoal.rememberCampHit(level, this);
			}
		}
		if (hurt && damageSource.getEntity() instanceof Player player && this.belongsTo(player)) {
			MushroomScoldingHandler.recordTrustedPlayerHit(this, level, player);
		}

		return hurt;
	}

	@Override
	protected net.minecraft.sounds.SoundEvent getAmbientSound() {
		return null;
	}

	@Override
	public void die(DamageSource damageSource) {
		YorkieFetchToyStacks.discardFreeCopyOnDeath(this);
		super.die(damageSource);
	}

	@Override
	protected net.minecraft.sounds.SoundEvent getHurtSound(DamageSource damageSource) {
		return MushroomYorkieSounds.hurtSound(damageSource);
	}

	@Override
	protected net.minecraft.sounds.SoundEvent getDeathSound() {
		return MushroomYorkieSounds.deathSound();
	}

	@Override
	public float getVoicePitch() {
		return TINY_DOG_PITCH;
	}

	@Override
	public AgeableMob getBreedOffspring(ServerLevel level, AgeableMob partner) {
		return null;
	}
}

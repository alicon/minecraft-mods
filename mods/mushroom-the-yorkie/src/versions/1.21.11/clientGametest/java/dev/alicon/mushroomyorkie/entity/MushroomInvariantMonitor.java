package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.pet.PetNeeds;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.WeakHashMap;
import java.util.function.Supplier;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.entity.event.v1.ServerEntityWorldChangeEvents;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.fabricmc.fabric.api.event.player.AttackEntityCallback;
import net.minecraft.resources.ResourceKey;
import net.minecraft.core.component.DataComponents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.Leashable;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.TamableAnimal;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.phys.Vec3;

/** Read-only checks for the first companion in a disposable Expedition session. */
final class MushroomInvariantMonitor {
	private static final int SAMPLE_TICKS = 20;
	private static final int ABSENCE_GRACE_TICKS = 100;
	private static final int FOLLOW_GRACE_TICKS = 200;
	private static final int PORTAL_GRACE_TICKS = 100;
	private static final int OBSTRUCTION_GRACE_TICKS = 100;
	private static final double FOLLOW_DISTANCE = 24;
	private static final double STAY_DISTANCE = 2;
	private static final double RETURN_DISTANCE = 4;
	private static final double MOTION_EPSILON = 0.25;
	// #877: what a kid would notice. Badly hurt = a third of max health or less, for three minutes.
	private static final int NEGLECT_TICKS = 3 * 60 * 20;
	private static final float NEGLECT_HEALTH_FRACTION = 1f / 3f;
	// The GameTest shortens this; trials keep three minutes.
	static int neglectTicks = NEGLECT_TICKS;

	// Accessed by Fabric callbacks on the integrated server thread.
	private static final Map<MinecraftServer, MushroomInvariantMonitor> ACTIVE = new HashMap<>();

	static {
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			var monitor = ACTIVE.get(server);
			if (monitor != null) monitor.sample(server);
		});
		ServerLifecycleEvents.SERVER_STOPPED.register(ACTIVE::remove);
		AttackEntityCallback.EVENT.register((player, level, hand, target, hit) -> {
			if (player instanceof ServerPlayer owner && level instanceof ServerLevel serverLevel) {
				observeOwnerCombat(serverLevel.getServer(), owner);
			}
			return InteractionResult.PASS;
		});
		ServerEntityWorldChangeEvents.AFTER_PLAYER_CHANGE_WORLD.register((owner, from, to) -> {
			var monitor = ACTIVE.get(to.getServer());
			if (monitor != null && owner.getUUID().equals(monitor.ownerId)) monitor.crossedPortal(owner, from);
		});
		ServerLivingEntityEvents.ALLOW_DAMAGE.register((entity, source, amount) -> {
			var monitor = activeFor(entity);
			if (monitor != null && amount > 0 && monitor.friendlyFireVictim == null && monitor.isFriendlyFire(entity, source)) {
				monitor.friendlyFireVictim = entity.getType().builtInRegistryHolder().key().identifier().toString();
			}
			if (monitor != null && amount > 0 && monitor.combatDamage(entity, source) != null) {
				monitor.priorCombatHit.put(entity, new PriorCombatHit(source, entity.getHealth()));
			}
			return true;
		});
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
			var active = activeFor(entity);
			if (active != null) {
				// AFTER_DAMAGE is not emitted for a fatal hit. The remaining health is its effective damage.
				active.recordCombatHealthLoss(entity, source, true);
			}
			if (entity instanceof MushroomYorkieEntity dog && dog.level() instanceof ServerLevel level) {
				var monitor = ACTIVE.get(level.getServer());
				if (monitor != null && dog.getUUID().equals(monitor.knownOriginal())) {
					monitor.deathRecorded = monitor.evidence.recordDeath(level.getServer(), dog, source);
				}
			}
		});
		ServerLivingEntityEvents.AFTER_DAMAGE.register((entity, source, baseDamage, damage, blocked) -> {
			var active = activeFor(entity);
			if (active != null) active.recordCombatHealthLoss(entity, source, !blocked && damage > 0);
			if (active != null && !blocked && damage > 0 && entity instanceof MushroomYorkieEntity dog
					&& active.ownerId.equals(dog.companionOwnerId()) && dog.level() instanceof ServerLevel level) {
				active.evidence.recordCompanionDamage(level.getServer(), dog, active.owner(level.getServer()), source, baseDamage, damage);
			}
			// A hit can get through a raised shield. Keep counting the damage (4jfdgg).
			if (!blocked && damage > 0 && entity instanceof ServerPlayer owner && source.getEntity() instanceof LivingEntity
					&& !owner.getUseItem().has(DataComponents.BLOCKS_ATTACKS)) {
				observeOwnerCombat(owner.level().getServer(), owner);
			}
			if (!blocked && damage > 0 && source.is(DamageTypes.STARVE)
					&& entity instanceof MushroomYorkieEntity dog && dog.level() instanceof ServerLevel level) {
				var monitor = ACTIVE.get(level.getServer());
				if (monitor != null && dog.getUUID().equals(monitor.originalId) && !dog.needs.isStarving()) {
					monitor.hungerAtUnexpectedDamage = dog.needs.hunger();
				}
			}
		});
	}

	private enum CombatDamage { DEALT, FROM_MOBS }
	private record PriorCombatHit(DamageSource source, float healthBefore) {}

	private final Map<LivingEntity, PriorCombatHit> priorCombatHit;
	private final UUID ownerId;
	private final Supplier<UUID> expeditionDog;
	private final boolean dojoLayout;
	private final MushroomViolationReport evidence;
	private final PlayerVitalMonitor playerVitals;
	private UUID originalId;
	private MushroomYorkieEntity lastDog;
	private long nextSample;
	private long absentSince = -1;
	private boolean deathRecorded;
	private Integer hungerAtUnexpectedDamage;
	private Vec3 ownerPosition;
	private ResourceKey<Level> ownerDimension;
	private long ownerStationarySince;
	private ResourceKey<Level> portalDestination;
	private long portalDeadline;
	private long insideWallSince = -1;
	private long inFluidSince = -1;
	private Vec3 fluidPosition;
	private Vec3 stayPosition;
	private ResourceKey<Level> stayDimension;
	private boolean ownerLeftStay;
	private boolean stayOrdered;
	private int stayMoves;
	private String friendlyFireVictim;
	private long badlyHurtSince = -1;

	private MushroomInvariantMonitor(UUID ownerId, Supplier<UUID> expeditionDog, Path report) {
		this.ownerId = ownerId;
		this.expeditionDog = expeditionDog;
		this.dojoLayout = false;
		this.priorCombatHit = new WeakHashMap<>();
		this.evidence = new MushroomViolationReport(report);
		this.evidence.recordCombatDamage(0, 0);
		this.playerVitals = new PlayerVitalMonitor(report);
	}

	private MushroomInvariantMonitor(MushroomInvariantMonitor previous, MushroomYorkieEntity companion) {
		this.ownerId = previous.ownerId;
		this.expeditionDog = previous.expeditionDog;
		this.dojoLayout = companion != null;
		this.priorCombatHit = previous.priorCombatHit;
		this.evidence = previous.evidence;
		this.playerVitals = previous.playerVitals;
		this.nextSample = previous.nextSample;
		this.originalId = companion == null ? null : companion.getUUID();
		this.lastDog = companion;
	}

	static void install(TestServerContext server, UUID ownerId, Supplier<UUID> expeditionDog, Path report) {
		server.runOnServer(minecraft -> ACTIVE.put(minecraft, new MushroomInvariantMonitor(ownerId, expeditionDog, report)));
	}

	static void beginDojoLayout(MinecraftServer server, MushroomYorkieEntity companion) {
		if (companion == null) return;
		var monitor = ACTIVE.get(server);
		if (monitor == null || monitor.originalId != null || !companion.isAlive()) {
			throw new AssertionError("Expected a live companion at the start of a fresh Dojo layout");
		}
		ACTIVE.put(server, new MushroomInvariantMonitor(monitor, companion));
	}

	static void finishDojoLayout(MinecraftServer server, MushroomYorkieEntity companion) {
		if (companion == null) return;
		var monitor = ACTIVE.get(server);
		if (monitor == null || !monitor.dojoLayout || !companion.getUUID().equals(monitor.originalId)) {
			throw new AssertionError("Dojo cleanup must retire the current layout's companion");
		}
		// Capture any observations from the last active ticks before the fixture discards this dog.
		monitor.reportPendingCompanionViolations(server, monitor.owner(server));
		if (!companion.isAlive() && !monitor.deathRecorded) {
			throw new AssertionError("The original Dojo companion was already missing before cleanup");
		}
		ACTIVE.put(server, new MushroomInvariantMonitor(monitor, null));
	}

	static void logExpeditionDamage(Supplier<UUID> originalDog) {
		ServerLivingEntityEvents.AFTER_DAMAGE.register((entity, source, baseDamage, damage, blocked) -> {
			if (damage > 0 && !blocked && entity instanceof MushroomYorkieEntity dog
					&& dog.getUUID().equals(originalDog.get()) && dog.level() instanceof ServerLevel level) {
				var attacker = source.getEntity();
				System.out.printf("Expedition companion hurt: dog=%s source=%s amount=%.2f health=%.2f dimension=%s pos=%s attacker=%s tick=%d%n",
						dog.getUUID(), source.getMsgId(), damage, dog.getHealth(), level.dimension().identifier(), dog.blockPosition(),
						attacker == null ? "none" : attacker.getType().builtInRegistryHolder().key().identifier(),
						level.getServer().overworld().getGameTime());
			}
		});
	}

	private UUID knownOriginal() {
		return originalId != null ? originalId : expeditionDog.get();
	}

	private ServerPlayer owner(MinecraftServer server) {
		return server.getPlayerList().getPlayer(ownerId);
	}

	private static MushroomInvariantMonitor activeFor(LivingEntity entity) {
		return entity.level() instanceof ServerLevel level ? ACTIVE.get(level.getServer()) : null;
	}

	/** Mushroom hurting a pet or a person: a tamed, leashed or name-tagged animal, or any player. */
	private boolean isFriendlyFire(LivingEntity victim, DamageSource source) {
		if (!(source.getEntity() instanceof MushroomYorkieEntity dog) || !dog.getUUID().equals(knownOriginal())) return false;
		if (victim == dog) return false;
		return victim instanceof Player || victim.hasCustomName()
				|| victim instanceof Leashable leashable && leashable.isLeashed()
				|| victim instanceof TamableAnimal tame && tame.isTame();
	}

	private CombatDamage combatDamage(LivingEntity victim, DamageSource source) {
		var attacker = source.getEntity();
		if (victim.getUUID().equals(ownerId)) return attacker instanceof Mob ? CombatDamage.FROM_MOBS : null;
		return attacker instanceof ServerPlayer owner && owner.getUUID().equals(ownerId) ? CombatDamage.DEALT : null;
	}

	private void recordCombatHealthLoss(LivingEntity victim, DamageSource source, boolean applied) {
		var pending = priorCombatHit.remove(victim);
		if (!applied || pending == null || pending.source() != source) return;
		float damage = pending.healthBefore() - victim.getHealth();
		if (damage <= 0) return;
		var direction = combatDamage(victim, source);
		if (direction == CombatDamage.DEALT) evidence.recordCombatDamage(damage, 0);
		if (direction == CombatDamage.FROM_MOBS) evidence.recordCombatDamage(0, damage);
	}

	private static void observeOwnerCombat(MinecraftServer server, ServerPlayer owner) {
		var monitor = ACTIVE.get(server);
		if (monitor != null && owner.getUUID().equals(monitor.ownerId)) monitor.playerVitals.observeCombat(owner);
	}

	private void sample(MinecraftServer server) {
		long tick = server.overworld().getGameTime();
		if (tick < nextSample) return;
		nextSample = tick + SAMPLE_TICKS;
		var owner = owner(server);
		if (owner == null || !owner.isAlive()) {
			evidence.companionView("unavailable", null, null);
			playerVitals.clear();
			evidence.finishSample();
			return;
		}
		playerVitals.sample(server, owner, tick, evidence);
		if (originalId == null) {
			originalId = expeditionDog.get();
			if (originalId == null) {
				var dogs = owner.level().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
						dog -> dog.isAlive() && dog.belongsTo(owner));
				if (dogs.size() == 1) originalId = dogs.getFirst().getUUID();
			}
			if (originalId == null) {
				evidence.companionView("pending", owner, null);
				evidence.finishSample();
				return;
			}
		}
		MushroomYorkieEntity dog = null;
		int matches = 0;
		for (var level : server.getAllLevels()) {
			if (level.getEntity(originalId) instanceof MushroomYorkieEntity found && found.isAlive()) {
				dog = found;
				matches++;
			}
		}
		if (matches > 1 || dog != null && (!ownerId.equals(dog.companionOwnerId()) || !dog.isOwnedBy(owner))) {
			report(server, "M2-identity", "Original UUID is duplicated or has the wrong owner", dog, owner,
					Map.of("matches", matches, "expected_matches", 1, "expected_owner", ownerId.toString()));
		}
		if (dog != null && matches == 1 && dog.isOwnedBy(owner)) {
			evidence.companionView("present", owner, dog);
		} else {
			evidence.companionView(deathRecorded ? "dead" : "unavailable", owner, null);
		}
		evidence.endCampSample(tick, owner, originalId, dog);
		if (dog == null) {
			if (absentSince < 0) absentSince = tick;
			boolean unloaded = lastDog != null && lastDog.getRemovalReason() == Entity.RemovalReason.UNLOADED_TO_CHUNK;
			// A reunion archive may legitimately start with Mushroom in an unloaded chunk.
			if (lastDog != null && !unloaded && !deathRecorded
					&& !MushroomCompanions.starvedWhileUnloaded(server.overworld(), originalId)
					&& tick - absentSince >= ABSENCE_GRACE_TICKS) {
				report(server, "M1-exists", "Original companion missing without a recorded death", lastDog, owner,
						Map.of("absent_ticks", tick - absentSince, "grace_ticks", ABSENCE_GRACE_TICKS));
			}
		} else {
			absentSince = -1;
			lastDog = dog;
			checkFollow(server, owner, dog, tick);
			checkObstruction(server, owner, dog, tick);
			checkCare(server, owner, dog);
			checkStay(server, owner, dog);
			checkNeglect(server, owner, dog, tick);
		}
		reportPendingCompanionViolations(server, owner);
		checkPortal(server, owner, dog, tick);
		evidence.finishSample();
	}

	private void reportPendingCompanionViolations(MinecraftServer server, ServerPlayer owner) {
		if (friendlyFireVictim != null) {
			report(server, "M8-friendly-fire", "Companion hurt a pet or a person", lastDog, owner,
					Map.of("victim", friendlyFireVictim));
			friendlyFireVictim = null;
		}
		if (hungerAtUnexpectedDamage != null) {
			report(server, "M6-care", "Starvation damage while food remains", lastDog, owner,
					Map.of("hunger", hungerAtUnexpectedDamage, "starving_at", PetNeeds.MAX_VALUE));
			hungerAtUnexpectedDamage = null;
		}
	}

	private void checkFollow(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog, long tick) {
		if (ownerPosition == null || ownerDimension != owner.level().dimension()
				|| ownerPosition.distanceToSqr(owner.position()) > MOTION_EPSILON * MOTION_EPSILON || !following(dog)) {
			ownerStationarySince = tick;
			ownerPosition = owner.position();
			ownerDimension = owner.level().dimension();
		}
		if (following(dog) && dog.level() == owner.level() && tick - ownerStationarySince >= FOLLOW_GRACE_TICKS
				&& dog.distanceToSqr(owner) > FOLLOW_DISTANCE * FOLLOW_DISTANCE) {
			report(server, "M3-follow", "Following companion stayed far from the stationary owner", dog, owner,
					Map.of("distance", Math.sqrt(dog.distanceToSqr(owner)), "limit_blocks", FOLLOW_DISTANCE,
							"grace_ticks", FOLLOW_GRACE_TICKS));
		}
	}

	private static boolean following(MushroomYorkieEntity dog) {
		return dog != null && dog.isAlive() && !dog.isOrderedToSit() && !dog.isMushroomSleeping()
				&& !dog.isHoldingExpeditionShelter() && !dog.isLeashed() && !dog.isPassenger();
	}

	private void crossedPortal(ServerPlayer owner, ServerLevel from) {
		var dog = originalId == null ? null : from.getEntity(originalId);
		var companion = dog instanceof MushroomYorkieEntity present ? present : lastDog;
		if (following(companion)) {
			portalDestination = owner.level().dimension();
			portalDeadline = from.getServer().overworld().getGameTime() + PORTAL_GRACE_TICKS;
		}
	}

	private void checkPortal(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog, long tick) {
		if (portalDestination == null) return;
		if (owner.level().dimension() != portalDestination || dog != null && dog.level() == owner.level()) {
			portalDestination = null;
		} else if (tick >= portalDeadline) {
			report(server, "M4-dimension", "Following companion missed the owner's portal transition", lastDog, owner,
					Map.of("destination", portalDestination.identifier().toString(), "grace_ticks", PORTAL_GRACE_TICKS));
			portalDestination = null;
		}
	}

	private void checkObstruction(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog, long tick) {
		insideWallSince = dog.isInWall() ? insideWallSince < 0 ? tick : insideWallSince : -1;
		boolean inFluid = dog.isInWater() || dog.isInLava();
		if (!inFluid) {
			inFluidSince = -1;
			fluidPosition = null;
		} else if (fluidPosition == null || fluidPosition.distanceToSqr(dog.position()) > MOTION_EPSILON * MOTION_EPSILON) {
			inFluidSince = tick;
			fluidPosition = dog.position();
		}
		boolean inSolidTooLong = insideWallSince >= 0 && tick - insideWallSince > OBSTRUCTION_GRACE_TICKS;
		boolean inFluidTooLong = inFluidSince >= 0 && tick - inFluidSince > OBSTRUCTION_GRACE_TICKS;
		if (inSolidTooLong || inFluidTooLong) {
			report(server, "M5-stuck", inSolidTooLong ? "Companion remained inside a solid block" : "Companion stalled in fluid",
					dog, owner, Map.of("medium", inSolidTooLong ? "solid" : dog.isInLava() ? "lava" : "water",
							"limit_ticks", OBSTRUCTION_GRACE_TICKS));
		}
	}

	private void checkCare(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog) {
		var needs = dog.needs;
		if (outOfRange(needs.hunger()) || outOfRange(needs.potty()) || outOfRange(needs.mood()) || outOfRange(needs.energy())
				|| (needs.foodPips() == 0) != needs.isStarving()) {
			report(server, "M6-care", "Care meters disagree with the mod's bounds or starvation state", dog, owner,
					Map.of("hunger", needs.hunger(), "potty", needs.potty(), "mood", needs.mood(), "energy", needs.energy(),
							"food_pips", needs.foodPips(), "minimum", PetNeeds.MIN_VALUE, "maximum", PetNeeds.MAX_VALUE));
		}
	}

	private static boolean outOfRange(int need) {
		return need < PetNeeds.MIN_VALUE || need > PetNeeds.MAX_VALUE;
	}

	private void checkStay(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog) {
		boolean ordered = dog.isOrderedToSit();
		boolean staying = ordered || dog.isHoldingExpeditionShelter();
		// 9GlbSC: a second escape can start and finish between samples of the same shelter hold.
		int moves = dog.expeditionCamp.shelterMoves();
		if (!staying || ordered != stayOrdered || !ordered && moves != stayMoves) {
			stayPosition = null;
			ownerLeftStay = false;
		}
		stayOrdered = ordered;
		stayMoves = moves;
		if (!staying || !ordered && dog.hurtTime > 0) return;
		if (stayPosition == null) {
			// Dvl0f1: a retreat starts holding before the walk to shelter. Anchor only once he settles.
			if (!ordered && (!dog.onGround() || !dog.getNavigation().isDone())) return;
			stayPosition = dog.position();
			stayDimension = dog.level().dimension();
		}
		boolean ownerNear = owner.level().dimension() == stayDimension
				&& owner.position().distanceToSqr(stayPosition) <= RETURN_DISTANCE * RETURN_DISTANCE;
		if (!ownerNear) ownerLeftStay = true;
		if (ownerNear && ownerLeftStay && (dog.level().dimension() != stayDimension
				|| dog.position().distanceToSqr(stayPosition) > STAY_DISTANCE * STAY_DISTANCE)) {
			report(server, "M7-stay", "Companion moved away from its stay position before the owner returned", dog, owner,
					Map.of("stay_position", stayPosition.toString(), "limit_blocks", STAY_DISTANCE, "return_blocks", RETURN_DISTANCE));
		}
	}

	private void checkNeglect(MinecraftServer server, ServerPlayer owner, MushroomYorkieEntity dog, long tick) {
		if (dog.getHealth() > dog.getMaxHealth() * NEGLECT_HEALTH_FRACTION) {
			badlyHurtSince = -1;
			return;
		}
		if (badlyHurtSince < 0) badlyHurtSince = tick;
		if (tick - badlyHurtSince >= neglectTicks) {
			report(server, "M9-hurt-neglected", "Companion stayed badly hurt for minutes without care", dog, owner,
					Map.of("health", dog.getHealth(), "max_health", dog.getMaxHealth(), "limit_ticks", neglectTicks));
			badlyHurtSince = tick;  // at most one report per three minutes
		}
	}

	private void report(MinecraftServer server, String id, String detail, MushroomYorkieEntity dog, ServerPlayer owner,
			Map<String, ?> thresholds) {
		evidence.record(server, id, detail, originalId, dog, owner, thresholds);
	}
}

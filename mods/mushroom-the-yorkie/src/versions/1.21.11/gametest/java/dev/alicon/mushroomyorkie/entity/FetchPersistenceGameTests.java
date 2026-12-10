package dev.alicon.mushroomyorkie.entity;

import java.util.Objects;
import java.util.Set;
import net.fabricmc.fabric.api.gametest.v1.GameTest;
import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.util.ProblemReporter;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.storage.TagValueInput;
import net.minecraft.world.level.storage.TagValueOutput;

/** Native serialization adapters for the shared carried-toy lifecycle regressions. */
public final class FetchPersistenceGameTests {
	/** Preserve a named toy and return one copy after reload. */
	@GameTest
	public void fetchedToySurvivesSaveAndReturns(GameTestHelper helper) {
		FetchPersistenceScenarios.fetchedToySurvivesSaveAndReturns(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Preserve exactly one toy through repeated post-load interruptions. */
	@GameTest
	public void stoppedReloadedFetchDoesNotDuplicate(GameTestHelper helper) {
		FetchPersistenceScenarios.stoppedReloadedFetchDoesNotDuplicate(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Return a complete valid stored stack. */
	@GameTest
	public void resumedFetchReturnsWholeStoredStack(GameTestHelper helper) {
		FetchPersistenceScenarios.resumedFetchReturnsWholeStoredStack(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Drop the saved possession on environmental death without duplicating it. */
	@GameTest
	public void carriedToyDropsOnEnvironmentalDeath(GameTestHelper helper) {
		FetchPersistenceScenarios.carriedToyDropsOnEnvironmentalDeath(helper, yorkie -> roundTrip(helper, yorkie),
				yorkie -> helper.hurt(yorkie, helper.getLevel().damageSources().generic(), 100.0F));
	}

	/** Return a consumed possession even if the owner becomes creative. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesOwnerBecomingCreative(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesOwnerBecomingCreative(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not return an extra free throw copy when its owner becomes survival. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateAfterSurvivalSwitch(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateAfterSurvivalSwitch(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not turn an interrupted free throw into a second physical toy. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateOnInterruption(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateOnInterruption(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Do not drop an extra free throw copy on death. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyDoesNotDuplicateOnDeath(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyDoesNotDuplicateOnDeath(helper, yorkie -> roundTrip(helper, yorkie),
				yorkie -> helper.hurt(yorkie, helper.getLevel().damageSources().generic(), 100.0F));
	}

	/** A physical survival rethrow must return the inventory item it consumed. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void survivalRethrowReturnsAnInheritedCopy(GameTestHelper helper) {
		FetchModeChangeScenarios.survivalRethrowReturnsAnInheritedCopy(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** A free throw is never a second collectible inventory item, including after mode changes. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void creativeCopyCannotBeCollectedAsInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.creativeCopyCannotBeCollectedAsInventory(helper);
	}

	/** Keep overflow across interruption and reload, then return it when creative inventory has room. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesFullCreativeInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesFullCreativeInventory(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Keep overflow across interruption and reload, then return it when creative inventory has room. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void realToySurvivesPartialCreativeInventory(GameTestHelper helper) {
		FetchModeChangeScenarios.realToySurvivesPartialCreativeInventory(helper, yorkie -> roundTrip(helper, yorkie));
	}

	/** Resume safe ascent after saving a carried toy with its creative owner already landed. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void airborneReturnSurvivesSavedLanding(GameTestHelper helper) {
		FetchFlightScenarios.airborneReturnSurvivesReload(helper, yorkie -> roundTrip(helper, yorkie), true);
	}

	/** Preserve safe return when the owner remains in flight across the same save/load. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void airborneReturnSurvivesFlyingReload(GameTestHelper helper) {
		FetchFlightScenarios.airborneReturnSurvivesReload(helper, yorkie -> roundTrip(helper, yorkie), false);
	}

	/** Reopen damaged and worn-out expedition armor with the original dog and owner. */
	@GameTest(maxTicks = 20)
	public void expeditionVestSurvivesReload(GameTestHelper helper) {
		ExpeditionVestScenarios.armor(helper, dog -> roundTrip(helper, dog),
				(dog, damage) -> helper.hurt(dog, damage, 4.0F));
	}

	/** A dog can take cover, persist the owner's camp, and wait for recall if the mat disappears. */
	@GameTest(maxTicks = 180)
	public void expeditionCampSurvivesReload(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatAndRecall(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 300)
	public void expeditionPracticesMatAndGivesEarlyCue(GameTestHelper helper) {
		ExpeditionCampCueScenario.run(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 260)
	public void expeditionReturnsToCampAfterKnockback(GameTestHelper helper) {
		ExpeditionCampScenarios.returnsToCampAfterKnockback(helper, (dog, damage) -> helper.hurt(dog, damage, 5.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 260)
	public void expeditionRetreatsFromHostileWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsFromHostileWithoutMat(helper, (dog, damage) -> helper.hurt(dog, damage, 3.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionRetreatsTowardOwnerWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsTowardOwnerWithoutMat(helper, (dog, damage) -> helper.hurt(dog, damage, 3.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionRetreatsWhenOwnerSideIsUnsafe(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsWhenOwnerSideIsUnsafe(helper, (dog, damage) -> helper.hurt(dog, damage, 3.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionRetreatsOutOfWaterAfterArrow(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsOutOfWaterAfterArrow(helper, (dog, damage) -> helper.hurt(dog, damage, 8.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionKeepsMovingFromExposedBankAfterArrow(GameTestHelper helper) {
		ExpeditionCampScenarios.keepsMovingFromExposedBankAfterArrow(helper, (dog, damage) -> helper.hurt(dog, damage, 8.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 150)
	public void expeditionTakesCloserDryShelfAfterArrow(GameTestHelper helper) {
		ExpeditionBankRetreatScenario.leavesWaterForCloserDryShelf(helper, (dog, damage) -> helper.hurt(dog, damage, 8.0F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 160)
	public void expeditionWoundedDogRetreatsBeforeDamage(GameTestHelper helper) {
		ExpeditionWoundedCampScenario.run(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 80)
	public void expeditionDogRetreatsBeforeCreeperBlast(GameTestHelper helper) {
		ExpeditionCampScenarios.retreatsBeforeCreeperBlast(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 120)
	public void expeditionRetreatsFromVisibleCreeperOnLowerSlope(GameTestHelper helper) {
		ExpeditionCreeperSlopeScenario.run(helper);
	}

	@GameTest
	public void expeditionDogStaysWithOwnerPastDistantNetherMob(GameTestHelper helper) {
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var server = helper.getLevel().getServer();
		var nether = Objects.requireNonNull(server.getLevel(Level.NETHER));
		var start = new BlockPos(18, 90, 18);
		for (var tile : BlockPos.betweenClosed(start.offset(-1, -1, -1), start.offset(12, 3, 1))) {
			nether.setBlockAndUpdate(tile, tile.getY() < start.getY() ? Blocks.NETHERRACK.defaultBlockState() : Blocks.AIR.defaultBlockState());
		}
		owner.teleportTo(nether, start.getX() + 0.5, start.getY(), start.getZ() + 0.5, Set.of(), 0, 0, false);
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(nether, EntitySpawnReason.TRIGGERED));
		var piglin = Objects.requireNonNull(EntityType.PIGLIN.create(nether, EntitySpawnReason.TRIGGERED));
		var blaze = Objects.requireNonNull(EntityType.BLAZE.create(nether, EntitySpawnReason.TRIGGERED));
		try {
			dog.setPos(owner.getX() + 1, owner.getY(), owner.getZ());
			dog.claimFor(owner);
			piglin.setPos(owner.getX() + 10, owner.getY(), owner.getZ());
			var goal = new HesitantHostileMobGoal(dog);
			helper.assertTrue(!goal.isThreat(piglin), "Mushroom considered pursuing a distant Nether mob away from his owner");
			blaze.setPos(owner.getX() + 3, owner.getY(), owner.getZ());
			helper.assertTrue(!goal.isThreat(blaze), "Mushroom considered charging a nearby mob that was not attacking");
			blaze.setTarget(owner);
			helper.assertTrue(goal.isThreat(blaze), "A visible Nether mob attacking nearby should still trigger defense");
			owner.setPos(owner.getX() - 5, owner.getY(), owner.getZ());
			helper.assertTrue(!goal.isThreat(blaze), "Mushroom kept pursuing the mob after the owner withdrew");
		} finally {
			server.getPlayerList().remove(owner);
		}
		helper.succeed();
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 150)
	public void expeditionLeavesDistantArcherWhenOwnerWithdraws(GameTestHelper helper) {
		ExpeditionArcherScenario.returnsToOwnerWhenTheyWithdraw(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena")
	public void expeditionLeavesHiddenHostileToOwner(GameTestHelper helper) {
		ExpeditionCampScenarios.leavesHiddenHostileToOwner(helper);
	}

	/** A following dog pauses when both sides of a narrow bridge drop away. */
	@GameTest(maxTicks = 180)
	public void expeditionCrossesAfterWideningBridge(GameTestHelper helper) {
		ExpeditionCampScenarios.narrowCrossing(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 260)
	public void expeditionFollowsCliffBend(GameTestHelper helper) {
		ExpeditionFootingScenarios.followsCliffBend(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 250)
	public void expeditionRejoinsFromQuarryShelf(GameTestHelper helper) {
		ExpeditionFootingScenarios.rejoinsFromQuarryShelf(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 180)
	public void expeditionBrakesAtCliffBend(GameTestHelper helper) {
		ExpeditionFootingScenarios.cliffMomentumStopsOnFooting(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 80)
	public void expeditionArrowKnockbackStopsAtLedge(GameTestHelper helper) {
		ExpeditionFootingScenarios.arrowKnockbackStopsAtLedge(helper,
				(dog, damage) -> helper.hurt(dog, damage, 2.8F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 80)
	public void expeditionMeleeKnockbackStopsAboveLava(GameTestHelper helper) {
		ExpeditionFootingScenarios.meleeKnockbackStopsAboveLava(helper,
				(dog, damage) -> helper.hurt(dog, damage, 5.6F));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 180)
	public void expeditionChecksLandingBelowOverhang(GameTestHelper helper) {
		ExpeditionFootingScenarios.airborneStrideBelowOverhang(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena")
	public void endReturnOntoCanopy(GameTestHelper helper) {
		ExpeditionFootingScenarios.endReturnOntoCanopy(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 90)
	public void endReturnWaitsForSafeCompanionFooting(GameTestHelper helper) {
		var destination = helper.getLevel();
		var server = destination.getServer();
		var end = Objects.requireNonNull(server.getLevel(Level.END));
		var owner = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var arrival = helper.absolutePos(new BlockPos(8, 5, 8));
		for (var pos : BlockPos.betweenClosed(arrival.offset(-3, -2, -3), arrival.offset(3, 2, 3))) {
			destination.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		var approach = new BlockPos(33, 90, 33);
		end.setBlockAndUpdate(approach.below(), Blocks.END_STONE.defaultBlockState());
		owner.teleportTo(end, approach.getX() + 0.5, approach.getY(), approach.getZ() + 0.5, Set.of(), 0, 0, false);
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(end, EntitySpawnReason.TRIGGERED));
		dog.setPos(owner.position());
		dog.setNoAi(true);
		dog.claimFor(owner);
		end.addFreshEntity(dog);
		var id = dog.getUUID();

		helper.startSequence()
				.thenWaitUntil(() -> helper.assertTrue(end.getEntity(id) == dog, "Mushroom must be loaded in the End"))
				.thenExecute(() -> {
					owner.teleportTo(destination, arrival.getX() + 0.5, arrival.getY(), arrival.getZ() + 0.5,
							Set.of(), 0, 0, false);
					helper.assertTrue(end.getEntity(id) == dog && destination.getEntity(id) == null,
							"Mushroom must wait when the Overworld arrival has no support");
				})
				.thenExecuteAfter(8, () ->
						destination.setBlockAndUpdate(arrival.east().below(), Blocks.OAK_LEAVES.defaultBlockState()))
				.thenExecuteAfter(17, () -> {
					var arrived = destination.getEntity(id);
					try {
						helper.assertTrue(arrived instanceof MushroomYorkieEntity original && original.isAlive()
								&& original.belongsTo(owner) && original.blockPosition().equals(arrival.east())
								&& end.getEntity(id) == null, "The original Mushroom must follow once there is safe footing"
										+ ": owner=" + owner.blockPosition() + ", source=" + end.getEntity(id)
										+ ", removal=" + dog.getRemovalReason() + ", arrived=" + arrived
										+ ", landing=" + MushroomExpeditionFooting.findOwnerTravelLanding(destination, dog, owner.blockPosition()));
					} finally {
						if (arrived != null) arrived.discard();
						dog.discard();
						server.getPlayerList().remove(owner);
					}
				})
				.thenSucceed();
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 120)
	public void expeditionChecksSnowCollisionAtDrop(GameTestHelper helper) {
		ExpeditionFootingScenarios.snowShelfDoesNotCatchAFall(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 120)
	public void expeditionInjuredDogAvoidsLowerSideShelf(GameTestHelper helper) {
		ExpeditionFootingScenarios.injuredDogAvoidsLowerSideShelf(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:cliff_arena", maxTicks = 180)
	public void expeditionLeavesArmadilloToFollowOwner(GameTestHelper helper) {
		ExpeditionCampScenarios.leavesArmadilloToFollowOwner(helper);
	}

	/** Leave hot footing even before the owner has a camp mat. */
	@GameTest(maxTicks = 120)
	public void expeditionStepsOffMagmaWithoutMat(GameTestHelper helper) {
		ExpeditionCampScenarios.stepOffMagmaWithoutMat(helper, Blocks.LEAF_LITTER);
	}

	/** Warning at an unsafe crossing preserves a guest's lead and the dog's owner. */
	@GameTest(maxTicks = 100)
	public void expeditionWarnsWhileGuestHoldsLead(GameTestHelper helper) {
		ExpeditionCampScenarios.borrowedLeadCrossing(helper);
	}

	/** A complete Leave it lesson earns distinct paws on one dog and leaves borrowed leads intact. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 450)
	public void expeditionLeaveItTraining(GameTestHelper helper) {
		LeaveItTrainingScenarios.train(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 220)
	public void diveTrainingEarnsAndSavesPaws(GameTestHelper helper) {
		DiveTrainingScenarios.earnAndSave(helper, dog -> roundTrip(helper, dog));
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 220)
	public void diveTrainingAirPocketAndMastery(GameTestHelper helper) {
		DiveTrainingScenarios.airPocketAndMastery(helper);
	}

	@GameTest
	public void parkourCourseReplaysAndRestoresCheckpoint(GameTestHelper helper) {
		var world = helper.getLevel();
		var server = world.getServer();
		var player = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var center = helper.absolutePos(net.minecraft.core.BlockPos.ZERO);
		var course = new ExpeditionParkourCourse(server, player.getUUID(), center, new java.util.Random(310019), 10, true);
		try {
			course.start(world.getGameTime());
			var layout = course.layout(1, 1, 10);
			var stations = layout.getAsJsonArray("stations");
			var kinds = new java.util.HashSet<String>();
			for (var row : stations) kinds.add(row.getAsJsonObject().get("kind").getAsString());
			helper.assertTrue(kinds.containsAll(java.util.Set.of("slab", "fence", "ladder", "vines", "corner",
					"ice", "soul-sand", "head-hitter", "water-drop", "sprint", "gap")),
					"Full difficulty omits a requested obstacle: " + kinds);
			course.clear(world);
			course = new ExpeditionParkourCourse(server, player.getUUID(), center, new java.util.Random(310019), 1, true);
			course.start(world.getGameTime());
			layout = course.layout(1, 1, 1);
			stations = layout.getAsJsonArray("stations");
			for (int step = 0; step < 2; step++) {
				var landing = stations.get(step).getAsJsonObject().getAsJsonArray("land");
				player.setPos(landing.get(0).getAsDouble(), landing.get(1).getAsDouble(), landing.get(2).getAsDouble());
				player.setOnGround(true);
				helper.assertTrue(course.observe(world, player).get("cursor").getAsInt() == step + 1,
						"The server did not credit the cleared obstacle");
			}
			player.setPos(player.getX(), player.getY() - 16, player.getZ());
			var after = course.observe(world, player);
			var restart = stations.get(1).getAsJsonObject().getAsJsonArray("exit");
			helper.assertTrue(after.get("falls").getAsInt() == 1 && after.get("cursor").getAsInt() == 2
					&& Math.abs(player.getY() - restart.get(1).getAsDouble()) < 0.05 && player.isAlive(),
					"Fall did not return the player alive to the last checkpoint");
			helper.assertTrue(after.get("dog_cleared").getAsInt() == 0 && after.get("dog_alive").getAsBoolean(),
					"Player progress was counted as a companion clear");
			course.clear(world);
			var repeat = new ExpeditionParkourCourse(server, player.getUUID(), center, new java.util.Random(310019), 1, true);
			try {
				var replay = repeat.layout(2, 1, 1);
				helper.assertTrue(replay.get("fingerprint").equals(layout.get("fingerprint"))
						&& replay.get("stations").equals(stations), "Matched course geometry changed");
			} finally {
				repeat.clear(world);
			}
		} finally {
			course.clear(world);
		}
		helper.succeed();
	}

	@GameTest(maxTicks = 120)
	public void dojoLessonsGenerateAndScoreNativeWitnesses(GameTestHelper helper) {
		var world = helper.getLevel();
		var player = SurvivalGameTestPlayers.createWithoutToyCleanup(helper);
		var center = helper.absolutePos(net.minecraft.core.BlockPos.ZERO);
		var drills = java.util.List.of("climb", "tunnel", "swim", "row", "clutch", "tree", "nearest-tree",
				"vein", "strip-branch", "lava-dig", "stone-tools", "torches", "smelt", "zombie", "skeleton",
				"creeper", "night-group", "shield", "eat", "light", "shelter", "retreat", "pet-terrain",
				"pet-water", "pet-fire", "regroup", "reach-log", "ledge", "hole", "safe-descent");
		for (String drill : drills) {
			var lesson = new ExpeditionDojoLesson(world, player, center, new java.util.Random(301), drill, 5);
			try {
				lesson.start();
				var layout = lesson.layout(1, 1);
				var first = lesson.observe();
				helper.assertTrue(layout.get("drill").getAsString().equals(drill)
						&& layout.get("required").getAsInt() > 0
						&& !first.get("completed").getAsBoolean(), "Invalid starting state for " + drill);
				if (drill.equals("eat")) {
					player.getFoodData().setFoodLevel(20);
					helper.assertTrue(!lesson.observe().get("completed").getAsBoolean(),
							"Food supplied without consuming the meal counted as eating");
					player.getInventory().getItem(0).shrink(1);
					helper.assertTrue(lesson.observe().get("completed").getAsBoolean(),
							"The server did not recognize the consumed meal");
				}
				if (drill.equals("log")) {
					player.getInventory().add(new net.minecraft.world.item.ItemStack(net.minecraft.world.item.Items.OAK_LOG));
					helper.assertTrue(!lesson.observe().get("completed").getAsBoolean(),
							"A log in inventory does not prove the player reached the target");
				}
				if (drill.equals("safe-descent")) {
					int surface = player.blockPosition().getY();
					player.teleportTo(player.getX(), surface - 8, player.getZ());
					player.setOnGround(true);
					helper.assertTrue(lesson.observe().get("progress").getAsInt() == 0,
							"A bulk drop must not earn safe descent progress");
				}
			} finally {
				lesson.clear();
			}
		}
		helper.succeed();
	}

	/** A grounded Creative owner sees Mushroom walk back from 16 blocks without teleporting. */
	@GameTest(structure = "mushroom_yorkie_gametest:arena_32", maxTicks = 220)
	public void returnsGraduallyToGroundedCreativeOwner(GameTestHelper helper) {
		ChaseReturnGroundScenarios.returnsGraduallyWithoutJump(helper, true);
	}

	/** A grounded Survival owner sees Mushroom walk back across open ground without teleporting. */
	@GameTest(structure = "mushroom_yorkie_gametest:arena_32", maxTicks = 220)
	public void returnsGraduallyToGroundedSurvivalOwner(GameTestHelper helper) {
		ChaseReturnGroundScenarios.returnsGraduallyWithoutJump(helper, false);
	}

	/** Mushroom escapes an advancing fire front without contact and regroups when the owner moves clear. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 240)
	public void escapesFireFrontAndRegroups(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireFrontAndRegroups(helper);
	}

	/** Mushroom finds the open exit out of a three-sided fire ring without fire contact. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 240)
	public void escapesFireRingWithoutContact(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireRingWithoutContact(helper);
	}

	/** A burning Mushroom seeks nearby water to extinguish himself. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 200)
	public void extinguishesInNearbyWaterWhenBurning(GameTestHelper helper) {
		FireEscapeScenarios.extinguishesInNearbyWaterWhenBurning(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 200)
	public void escapesFireOnDryLedgeAfterBlast(GameTestHelper helper) {
		FireEscapeScenarios.escapesFireOnDryLedgeAfterBlast(helper);
	}

	/** An open passage around a dividing wall leads Mushroom without triggering a dig cue. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 240)
	public void scentLeadsThroughOpenCorridorWithoutDigCue(GameTestHelper helper) {
		StructureScentDigCueScenarios.leadsThroughOpenCorridorWithoutDigCue(helper);
	}

	/** A sealed corridor triggers Mushroom's wall dig cue and resumes leading once mined. */
	@GameTest(structure = "mushroom_yorkie_gametest:fetch_arena", maxTicks = 240)
	public void scentCuesSealedWallAndResumesAfterMining(GameTestHelper helper) {
		StructureScentDigCueScenarios.cuesSealedWallAndResumesAfterMining(helper);
	}

	@GameTest(structure = "mushroom_yorkie_gametest:arena_32", maxTicks = 200)
	public void scentYieldsToFollowWhenOwnerIsFar(GameTestHelper helper) {
		StructureScentDigCueScenarios.rejoinsStationaryOwnerAfterLosingScentLead(helper);
	}

	private static MushroomYorkieEntity roundTrip(GameTestHelper helper, MushroomYorkieEntity yorkie) {
		TagValueOutput output = TagValueOutput.createWithContext(ProblemReporter.DISCARDING, helper.getLevel().registryAccess());
		yorkie.saveWithoutId(output);
		var data = output.buildResult();
		yorkie.discard();
		MushroomYorkieEntity restored = new MushroomYorkieEntity(ModEntities.MUSHROOM_YORKIE, helper.getLevel());
		restored.load(TagValueInput.create(ProblemReporter.DISCARDING, helper.getLevel().registryAccess(), data));
		helper.getLevel().addFreshEntity(restored);
		return restored;
	}
}

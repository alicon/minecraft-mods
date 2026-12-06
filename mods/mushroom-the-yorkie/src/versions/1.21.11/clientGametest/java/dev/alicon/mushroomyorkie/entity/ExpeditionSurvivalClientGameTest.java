package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.FabricClientGameTest;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldSave;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.minecraft.client.gui.screens.DeathScreen;
import net.minecraft.client.gui.screens.WinScreen;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.item.BedItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.entity.EntityTypeTest;

public final class ExpeditionSurvivalClientGameTest implements FabricClientGameTest {
	private static final int ADOPTION_WINDOW_TICKS = 26_000;
	private static final int STONE_WINDOW_TICKS = 38_000;
	private static final int IRON_WINDOW_TICKS = 56_000;
	private static final int NETHER_WINDOW_TICKS = 96_000;
	private static final int NETHER_POWDER_WINDOW_TICKS = 120_000;
	private static final int STRONGHOLD_WINDOW_TICKS = 240_000;
	private static final int COMPLETE_WINDOW_TICKS = 300_000;
	private static final int SIDE_TRIP_MINIMUM_TICKS = 120_000;
	private static final int PORTAL_POWDER = 12;

	@Override
	public void runTest(ClientGameTestContext context) {
		context.runOnClient(client -> ExpeditionSound.install(null));
		if (!Boolean.getBoolean("mushroom.expedition.survivalTest")) {
			return;
		}
		String statusPath = System.getenv("MUSHROOM_EXPEDITION_STATUS");
		if (statusPath == null || !Path.of(statusPath).isAbsolute()) {
			throw new AssertionError("Set MUSHROOM_EXPEDITION_STATUS to a new absolute run status path");
		}
		Path status = Path.of(statusPath);
		ExpeditionClientLifecycle.configureClient(context, status.getParent());
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_HAZARD_PROBE"))) {
			ExpeditionHazardProbe.run(context, status);
			return;
		}
		boolean live = "1".equals(System.getenv("MUSHROOM_EXPEDITION_LIVE"));
		boolean recoverOwner = live || "1".equals(System.getenv("MUSHROOM_EXPEDITION_RECOVER_OWNER"));
		boolean checkpoints = "1".equals(System.getenv("MUSHROOM_EXPEDITION_CHECKPOINTS"));
		var campaignCheckpoints = checkpoints ? new ExpeditionCampaignCheckpoint() : null;
		var campRecall = new ExpeditionCampRecall(status.getParent());
		String seed = System.getenv("MUSHROOM_EXPEDITION_SEED");
		String spawnRadius = System.getenv("MUSHROOM_EXPEDITION_SPAWN_RADIUS");
		String requestedStage = System.getenv("MUSHROOM_EXPEDITION_STAGE");
		String stage = requestedStage == null ? "adoption" : requestedStage;
		boolean powderTrip = "nether-powder".equals(stage);
		boolean strongholdTrip = "stronghold".equals(stage);
		boolean full = "expedition".equals(stage);
		ExpeditionScentNotice.watch(status);
		boolean endReturn = "end-return".equals(stage);
		boolean reunion = "reunion".equals(stage);
		boolean visitsNether = "nether".equals(stage) || powderTrip || strongholdTrip || full;
		var recovery = ExpeditionSaveRecovery.fromManifest(status, stage);
		var kit = ExpeditionCreativeKit.read(stage, status.getParent(), recovery != null || recoverOwner || checkpoints);
		boolean assistedPostBlaze = recovery != null && recovery.benchmarkStart() == ExpeditionBenchmarkStart.POST_BLAZE;
		boolean adaptiveTrip = "1".equals(System.getenv("MUSHROOM_EXPEDITION_SIDE_TRIP"));
		int standardWindow = switch (stage) {
			case "adoption" -> ADOPTION_WINDOW_TICKS;
			case "stone" -> STONE_WINDOW_TICKS;
			case "iron" -> IRON_WINDOW_TICKS;
			case "nether" -> NETHER_WINDOW_TICKS;
			case "nether-powder" -> NETHER_POWDER_WINDOW_TICKS;
			case "stronghold" -> STRONGHOLD_WINDOW_TICKS;
			case "expedition" -> COMPLETE_WINDOW_TICKS;
			case "end-kit", "defense", "feeding", "portal", "portal-cast", "nether-supplies", "nether-distant-supplies", "shelter", "field-sleep", "equipment", "end-entry", "end-camp", "end-camp-route", "end-crystal", "generated-end-crystals",
					"eye-route", "stronghold-approach", "ender-supplies", "generated-end-entry", "quarry-tools", "quarry-iron", "quarry-care", "quarry-wake", "camp-return", "scouted-trail", "end-return", "reunion", "handoff-safety", "assisted", "dojo", "strip-mining", "cave-expedition", "forest-fire", "deep-dive", "prepared-smelt", "prepared-craft", "prepared-nether-portal", "prepared-iron-vein", "prepared-iron-field", "prepared-adoption", "prepared-starter-gather", "prepared-portal-bank", "prepared-fortress", "prepared-end-kit", "prepared-end-portal", "prepared-stronghold", "prepared-end-arena", "prepared-end-camp" -> 0;
			default -> throw new AssertionError("Unknown expedition stage " + stage);
		};
		// Allow hour-scale Survival work at the earlier scopes while keeping their native success checks.
		int windowTicks = adaptiveTrip && standardWindow > 0 ? Math.max(standardWindow, SIDE_TRIP_MINIMUM_TICKS) : standardWindow;
		TestWorldSave save;
		UUID ownerId;
		var originalDog = new AtomicReference<UUID>();
		var stayedWithGear = new AtomicBoolean();
		var togetherInNether = new AtomicBoolean();
		var originalDragon = new AtomicReference<UUID>();
		var companionDeath = new AtomicReference<String>();
		var fallenCompanion = new AtomicReference<UUID>();
		MushroomInvariantMonitor.logExpeditionDamage(originalDog::get);
		ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
			if (entity instanceof MushroomYorkieEntity dog && dog.getUUID().equals(originalDog.get())) {
				companionDeath.set(source.getLocalizedDeathMessage(dog).getString());
			}
		});
		var builder = context.worldBuilder().setUseConsistentSettings("ender-supplies".equals(stage)).adjustSettings(settings -> {
			settings.setName("Codex Expedition Survival");
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
			if (seed != null) {
				settings.setSeed(seed);
			}
			if (spawnRadius != null) {
				settings.getGameRules().set(GameRules.RESPAWN_RADIUS, Integer.parseInt(spawnRadius), null);
			}
		});
		if ("assisted".equals(stage)) {
			if (recovery == null) throw new AssertionError("An assisted run requires a verified closed save");
			try {
				ExpeditionClientLifecycle.runAssisted(context, builder, recovery, status);
			} catch (IOException failure) {
				throw new UncheckedIOException(failure);
			}
			return;
		}
		if (endReturn) {
			if (recovery == null) throw new AssertionError("The End return requires a closed crystal-stage save");
			try {
				ExpeditionEndReturnClientScenario.run(context, builder, recovery, status, live);
			} catch (IOException failure) {
				throw new UncheckedIOException(failure);
			}
			return;
		}
		if (reunion) {
			if (recovery == null) throw new AssertionError("The reunion requires an archived Survival save");
			try {
				ExpeditionReunionClientScenario.run(context, builder, recovery, status);
			} catch (IOException failure) {
				throw new UncheckedIOException(failure);
			}
			return;
		}
		if (ExpeditionPortalCastingClientScenario.runRoundTripIfRequested(stage, context, builder, status, originalDog)) return;
		try (var world = ExpeditionSaveRecovery.openWorld(builder, recovery)) {
			world.getClientWorld().waitForChunksRender();
			save = world.getWorldSave();
			ownerId = context.computeOnClient(client -> client.player.getUUID());
			var ownerDeath = new AtomicReference<String>();
			if (checkpoints && !recoverOwner) {
				ServerLivingEntityEvents.AFTER_DEATH.register((entity, source) -> {
					if (entity instanceof ServerPlayer player && player.getUUID().equals(ownerId)) {
						ownerDeath.set(source.getLocalizedDeathMessage(player).getString());
					}
				});
			}
			var server = world.getServer();
			MushroomInvariantMonitor.install(server, ownerId, originalDog::get, status.getParent());
			if (!"0".equals(System.getenv("MUSHROOM_EXPEDITION_PASSAGE_LIGHTING"))) {
				ExpeditionPassageLight.install(server, ownerId, status.getParent());
			}
			server.runOnServer(minecraft -> {
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				if (owner == null || owner.isCreative() || owner.isSpectator() || (recovery == null && !owner.getInventory().isEmpty())
						|| minecraft.getWorldData().getDifficulty() != Difficulty.NORMAL
						|| minecraft.getWorldData().isAllowCommands()) {
					throw new AssertionError("Expected a Normal Survival player with commands disabled");
				}
				ExpeditionWorldVariety.prepare(owner);
				if (!"strip-mining".equals(stage) && !"cave-expedition".equals(stage)
						&& !"forest-fire".equals(stage) && !"deep-dive".equals(stage)) kit.optional(owner);
				System.out.printf("Expedition Survival ready: seed=%s world=%s owner=%s%n",
						minecraft.overworld().getSeed(), minecraft.getWorldData().getLevelName(), ownerId);
			});
			try {
				if ("deep-dive".equals(stage)) {
					ExpeditionDeepDiveClientScenario.run(context, server, ownerId, status, originalDog::set, kit);
					return;
				}
				if ("forest-fire".equals(stage)) {
					ExpeditionForestFireClientScenario.run(context, server, ownerId, status, originalDog::set, kit);
					return;
				}
				if ("cave-expedition".equals(stage)) {
					ExpeditionCaveClientScenario.run(context, server, ownerId, status, originalDog::set, kit);
					return;
				}
				if ("strip-mining".equals(stage)) {
					ExpeditionStripMiningClientScenario.run(context, server, ownerId, status, originalDog::set, kit);
					return;
				}
				ExpeditionClientLifecycle.enableLiveView(status);
				ExpeditionClientLifecycle.verifyFrameRequest(context, status);
				if ("dojo".equals(stage)) {
					ExpeditionDojoClientScenario.run(context, server, ownerId, status);
					return;
				}
				if ("handoff-safety".equals(stage)) {
					ExpeditionLiveHandoff.verifySafety(context, server, ownerId, status);
					return;
				}
				if (recovery != null) {
					recovery.verifyAndWriteCheckpoint(context, world, ownerId, status);
					originalDog.set(recovery.dog());
					var travel = recovery.readTravelEvidence(server, ownerId);
					stayedWithGear.set(travel.crossedNether());
					togetherInNether.set(travel.crossedNether());
					originalDragon.set(travel.dragonId());
					System.out.printf("Expedition restored at %s: dog=%s owner=%s%n",
							recovery.campaign() != null ? recovery.campaign().get("phase").getAsString()
								: recovery.provision() == null ? "iron" : "provision", recovery.dog(), ownerId);
				}
				ExpeditionTickRate.apply(server, status);
				if (runPrepared(stage, context, server, ownerId, status, recovery)) {
					ExpeditionBenchmarkFixtureClientGameTest.harvest(server, ownerId, save.getSaveDirectory(), status, recovery);
					return;
				}
				if (runFixture(stage, context, server, ownerId, status, originalDog)) return;
				if (adaptiveTrip && recovery == null && "village".equals(System.getenv("MUSHROOM_EXPEDITION_SIDE_TRIP_ORIGIN"))) {
					ExpeditionSideTripStart.nearVillage(context, server, ownerId, status);
					world.getClientWorld().waitForChunksRender();
				}
				boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
				Files.writeString(status, "ready", StandardOpenOption.CREATE_NEW);
				boolean passed = false;
				boolean verifiedEndVictory = false;
				String handoff = "running";
				Path handoffState = status.resolveSibling("live-handoff-safety");
				if (live) Files.writeString(handoffState, "running");
				for (int elapsed = 0; elapsed < windowTicks; elapsed += "frozen".equals(handoff) ? 0 : 10) {
					String dogLoss = companionDeath.getAndSet(null);
					if (dogLoss != null) {
						if (full) {
							UUID fallen = originalDog.get();
							fallenCompanion.set(fallen);
							Files.writeString(status.resolveSibling("observed-companion-death"), dogLoss);
							Files.writeString(status.resolveSibling("companion-death-" + fallen), dogLoss);
						} else {
							if (checkpoints) Files.writeString(status.resolveSibling("companion-loss"), dogLoss);
							throw new AssertionError("Expedition lost the original companion: " + dogLoss);
						}
					}
					String result = Files.readString(status);
					if (("ready".equals(result) || "resuming".equals(result))
							&& ExpeditionClientLifecycle.controllerTimedOut(status)) {
						String reason = "The controller stopped reporting for ten minutes while the campaign was active.";
						Files.writeString(status.resolveSibling("controller-timeout"), reason);
						Files.writeString(status, "failed");
						throw new AssertionError(reason);
					}
					String playerDeath = ownerDeath.get();
					if (playerDeath != null) {
						Files.writeString(status.resolveSibling("owner-death"), playerDeath);
						throw new AssertionError("The Survival player died: " + playerDeath);
					}
					if ("failed".equals(result)) {
						throw new AssertionError("The Survival controller reported a failure. See its action trace.");
					}
					boolean finished = "finished".equals(result);
					if (recoverOwner && !finished && context.computeOnClient(client -> client.screen instanceof DeathScreen)) {
						ExpeditionClientLifecycle.respawnOwner(context, server, ownerId, status, elapsed);
						continue;
					}
					if (live) {
						handoff = ExpeditionLiveHandoff.update(server, ownerId, handoffState, handoff, "held".equals(result));
					}
					if (full && !verifiedEndVictory && "victory".equals(result)) {
						ExpeditionSurvivalVictory.verify(server, ownerId, originalDragon.get());
						context.takeScreenshot("expedition-survival-expedition-victory");
						Files.writeString(status.resolveSibling("native-end-victory"), originalDragon.get().toString());
						verifiedEndVictory = true;
					}
					if (verifiedEndVictory && context.computeOnClient(client -> client.screen instanceof WinScreen)) {
						ExpeditionTravelClientGameTest.finishPortalTravel(context, world, Level.END, Level.OVERWORLD);
					}
					if (full && finished) {
						if (!verifiedEndVictory) throw new AssertionError("Expected a native dragon victory before finishing");
						ExpeditionTravelClientGameTest.assertDog(server, ownerId, originalDog.get(), Level.OVERWORLD, Level.OVERWORLD, false);
						context.takeScreenshot("expedition-survival-expedition-home");
						passed = true;
						break;
					}
					UUID fallen = fallenCompanion.get();
					String dogEvidence = server.computeOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						if (owner == null) {
							throw new AssertionError("The Survival player is missing");
						}
						if (!owner.isAlive()) {
							if (recoverOwner && !finished) return null;
							throw new AssertionError("The Survival player is dead");
						}
						if (full && owner.level().dimension().equals(Level.END) && originalDragon.get() == null) {
							var fight = owner.level().getDragonFight();
							if (fight != null && !fight.saveData().dragonKilled()
									&& owner.level().getEntity(fight.getDragonUUID()) instanceof EnderDragon dragon
									&& dragon.isAlive() && dragon.getHealth() == dragon.getMaxHealth()) {
								originalDragon.set(dragon.getUUID());
							}
						}
						boolean hasGuide = owner.getInventory().contains(stack -> stack.is(ModItems.FIELD_GUIDE));
						if (!finished && !hasGuide && fallen == null) {
							return null;
						}
						var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
								dog -> dog.isAlive() && dog.belongsTo(owner));
						if (dogs.size() == 1) {
							UUID dog = dogs.getFirst().getUUID();
							if (full && fallen != null && !fallen.equals(dog)) originalDog.compareAndSet(fallen, dog);
							UUID original = originalDog.get();
							if (full && fallen == null && original != null && !original.equals(dog)
									&& MushroomCompanions.starvedWhileUnloaded(minecraft.overworld(), original)) {
								fallenCompanion.compareAndSet(null, original);
								originalDog.compareAndSet(original, dog);
							}
							originalDog.compareAndSet(null, dog);
						}
						if (visitsNether && originalDog.get() != null
								&& owner.level().getEntity(originalDog.get()) instanceof MushroomYorkieEntity living
								&& living.isAlive() && living.belongsTo(owner) && equipped(living)) {
							if (owner.level().dimension().equals(Level.OVERWORLD) && living.isOrderedToSit()) {
								stayedWithGear.set(true);
							}
							if (stayedWithGear.get() && owner.level().dimension().equals(Level.NETHER) && !living.isOrderedToSit()) {
								togetherInNether.set(true);
							}
						}
						if (!finished) {
							return null;
						}
						if (owner.isSleeping() || dogs.size() != 1 || !hasGuide
								|| !owner.getInventory().contains(stack -> stack.is(Items.WOODEN_PICKAXE))
								|| minecraft.overworld().getDayTime() < 24_000L) {
							throw new AssertionError("Expected to wake the next day with one living owned dog, the guide, and the pickaxe");
						}
						if (!dogs.getFirst().getUUID().equals(originalDog.get())) {
							throw new AssertionError("The dog at the end was not the dog first adopted");
						}
						if ("stone".equals(stage) && (!owner.getInventory().contains(stack -> stack.is(Items.STONE_PICKAXE))
								|| !owner.getInventory().contains(stack -> stack.is(Items.FURNACE)))) {
							throw new AssertionError("The player did not finish with the earned stone pickaxe and furnace");
						}
						if (("iron".equals(stage) || visitsNether) && (!owner.getInventory().contains(stack -> stack.is(Items.IRON_PICKAXE))
								|| !owner.getInventory().contains(stack -> stack.is(Items.BUCKET) || stack.is(Items.WATER_BUCKET))
								|| !owner.getInventory().contains(stack -> stack.is(Items.SHIELD)))) {
							throw new AssertionError("The player did not finish with the earned iron pickaxe, bucket and shield");
						}
						if (visitsNether && ((!togetherInNether.get() && !assistedPostBlaze) || !owner.level().dimension().equals(Level.OVERWORLD)
								|| !equipped(dogs.getFirst()))) {
							throw new AssertionError("Expected the same equipped dog through the Nether round trip");
						}
						if ("nether".equals(stage) && !owner.getInventory().contains(stack -> stack.is(ModItems.CAMP_MAT))) {
							throw new AssertionError("The camp mat must be packed for the Nether round trip");
						}
						if (powderTrip && (owner.getStats().getValue(Stats.ENTITY_KILLED.get(EntityType.BLAZE)) == 0
								|| owner.getStats().getValue(Stats.ITEM_CRAFTED.get(Items.BLAZE_POWDER)) < PORTAL_POWDER
								|| owner.getInventory().countItem(Items.BLAZE_POWDER) < PORTAL_POWDER)) {
							throw new AssertionError("Expected the fresh expedition to earn and craft its stronghold powder supply");
						}
						if (strongholdTrip) ExpeditionSurvivalVictory.verifyStrongholdArrival(owner, dogs.getFirst(), assistedPostBlaze);
						return dogs.getFirst().getUUID().toString();
					});
					if (fallen != null && !fallen.equals(originalDog.get())) {
						UUID replacement = originalDog.get();
						Files.writeString(status.resolveSibling("companion-replacement-" + fallen), replacement.toString());
						fallenCompanion.set(null);
						System.out.printf("Expedition companion replaced: old=%s new=%s%n", fallen, replacement);
					}
					if (dogEvidence != null) {
						System.out.printf("Expedition Survival %s passed: dog=%s owner=%s ticks=%s%n",
								stage, dogEvidence, ownerId, elapsed);
						context.takeScreenshot("expedition-survival-" + stage);
						passed = true;
						break;
					}
					if ("ready".equals(result)) {
						campRecall.observe(server, ownerId, originalDog.get());
						if (liveView || campaignCheckpoints != null) {
							ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
						}
						if (campaignCheckpoints != null) {
							campaignCheckpoints.service(server, ownerId, originalDog.get(), save.getSaveDirectory(),
									status.getParent(), stage);
						}
					}
					context.waitTicks(10);
				}
				if (!passed) {
					if (checkpoints && !live) {
						Files.writeString(status.resolveSibling("gameplay-stall"), "The Survival stage exhausted its native time window");
					}
					throw new AssertionError("The Survival controller did not finish the selected stage within its window");
				}
			} catch (AssertionError failure) {
				context.takeScreenshot("expedition-survival-failure");
				throw failure;
			} catch (IOException io) {
				throw new UncheckedIOException(io);
			}
		}
		JsonObject victory = null;
		try (var reopened = save.open()) {
			reopened.getClientWorld().waitForChunksRender();
			try {
				if (full) {
					victory = ExpeditionSurvivalVictory.verifyHome(reopened.getServer(), ownerId, originalDog.get(), originalDragon.get());
					context.takeScreenshot("expedition-survival-expedition-reopened");
				} else {
					reopened.getServer().runOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						if (owner == null || !owner.isAlive()
								|| !owner.getInventory().contains(stack -> stack.is(ModItems.FIELD_GUIDE))) {
							throw new AssertionError("The original Survival owner and expedition guide did not reload");
						}
						var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
								dog -> dog.isAlive() && dog.belongsTo(owner));
						if (dogs.size() != 1 || !dogs.getFirst().getUUID().equals(originalDog.get())) {
							throw new AssertionError("Expected the original living dog after reopening the earned Survival save");
						}
						if (visitsNether && !equipped(dogs.getFirst())) {
							throw new AssertionError("The original dog's harness and vest did not reload");
						}
						if (powderTrip && (!owner.level().dimension().equals(Level.OVERWORLD)
								|| owner.getInventory().countItem(Items.BLAZE_POWDER) < PORTAL_POWDER)) {
							throw new AssertionError("The earned powder and its owner did not reload back home");
						}
						if (strongholdTrip) ExpeditionSurvivalVictory.verifyStrongholdArrival(owner, dogs.getFirst(), assistedPostBlaze);
					});
					System.out.printf("Expedition Survival %s reopened: dog=%s owner=%s%n", stage, originalDog.get(), ownerId);
					context.takeScreenshot("expedition-survival-" + stage + "-reopened");
				}
			} catch (AssertionError failure) {
				context.takeScreenshot("expedition-survival-reopen-failure");
				throw failure;
			}
		}
		if (victory != null) {
			try {
				ExpeditionSurvivalVictory.archive(save.getSaveDirectory(), status.getParent(), victory,
						recovery == null ? null : recovery.source());
				System.out.printf("Expedition Survival dragon victory reopened and archived: dragon=%s owner=%s%n",
						originalDragon.get(), ownerId);
			} catch (IOException failure) {
				throw new UncheckedIOException(failure);
			}
		}
	}

	private static boolean runPrepared(String stage, ClientGameTestContext context, TestServerContext server,
			UUID ownerId, Path status, ExpeditionSaveRecovery recovery) throws IOException {
		switch (stage) {
			case "prepared-end-camp" -> ExpeditionEndEntryClientScenario.runPreparedCamp(context, server, ownerId, status, recovery);
			case "prepared-end-arena" -> ExpeditionEndCrystalClientScenario.runPreparedArena(context, server, ownerId, status, recovery);
			case "prepared-stronghold" -> ExpeditionEndEntryClientScenario.runPreparedStronghold(context, server, ownerId, status, recovery);
			case "prepared-end-portal" -> ExpeditionEndEntryClientScenario.runPreparedPortal(context, server, ownerId, status, recovery);
			case "prepared-end-kit" -> ExpeditionEndKitClientScenario.runPreparedKit(context, server, ownerId, status, recovery);
			case "prepared-fortress" -> ExpeditionPortalClientScenario.runPreparedFortress(context, server, ownerId, status, recovery);
			case "prepared-portal-bank" -> ExpeditionPortalCastingClientScenario.runPreparedBank(context, server, ownerId, status, recovery);
			case "prepared-starter-gather" -> ExpeditionIronClientScenario.runPreparedGather(context, server, ownerId, status, recovery);
			case "prepared-adoption" -> ExpeditionShelterClientScenario.runPreparedAdoption(context, server, ownerId, status, recovery);
			case "prepared-iron-field" -> ExpeditionIronClientScenario.runPreparedField(context, server, ownerId, status, recovery);
			case "prepared-iron-vein" -> ExpeditionIronClientScenario.runPreparedVein(context, server, ownerId, status, recovery);
			case "prepared-nether-portal" -> ExpeditionPortalClientScenario.runPreparedRung(context, server, ownerId, status, recovery);
			case "prepared-craft" -> ExpeditionIronClientScenario.runPreparedCraft(context, server, ownerId, status, recovery);
			case "prepared-smelt" -> {
				if (recovery == null || recovery.benchmarkStart() != ExpeditionBenchmarkStart.IRON_SMELT) {
					throw new AssertionError("The furnace rung requires its closed prepared save");
				}
				ExpeditionIronClientScenario.runPreparedSmelt(context, server, ownerId, status, recovery);
			}
			default -> { return false; }
		}
		return true;
	}

	private static boolean equipped(MushroomYorkieEntity dog) {
		return dog.hasHarness() && dog.hasExpeditionVest();
	}

	/** Dispatches the dedicated fixture after native restore and tick setup. */
	private static boolean runFixture(String stage, ClientGameTestContext context, TestServerContext server,
			UUID ownerId, Path status, AtomicReference<UUID> originalDog) throws IOException {
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_PREPARED_RUNG_BED"))) {
			server.runOnServer(minecraft -> {
				var inventory = minecraft.getPlayerList().getPlayer(ownerId).getInventory();
				if (!inventory.contains(stack -> stack.getItem() instanceof BedItem)
						&& !inventory.add(new ItemStack(Items.WHITE_BED))) {
					throw new AssertionError("A prepared rung after the bed milestone needs a bed in inventory");
				}
			});
		}
		Consumer<UUID> watchCompanion = originalDog::set;
		switch (stage) {
			case "defense" -> ExpeditionCompanionClientScenario.run(context, server, ownerId, status);
			case "feeding" -> ExpeditionFeedingClientScenario.run(context, server, ownerId, status);
			case "portal-cast" -> ExpeditionPortalCastingClientScenario.run(context, server, ownerId, status);
			case "portal", "nether-supplies", "nether-distant-supplies" ->
				ExpeditionPortalClientScenario.run(context, server, ownerId, status, !"portal".equals(stage),
					"nether-distant-supplies".equals(stage), originalDog);
			case "shelter" -> ExpeditionShelterClientScenario.run(context, server, ownerId, status);
			case "field-sleep" -> ExpeditionShelterClientScenario.runFieldSleep(context, server, ownerId, status);
			case "scouted-trail" -> ExpeditionScoutedTrailClientScenario.run(context, server, ownerId, status);
			case "camp-return" -> ExpeditionCampReturnClientScenario.run(context, server, ownerId, status);
			case "equipment" -> ExpeditionGearClientScenario.run(context, server, ownerId, status);
			case "ender-supplies" -> ExpeditionPearlClientScenario.run(context, server, ownerId, status);
			case "end-kit" -> ExpeditionEndKitClientScenario.run(context, server, ownerId, status);
			case "end-entry", "generated-end-entry", "end-camp", "end-camp-route" ->
				ExpeditionEndEntryClientScenario.run(context, server, ownerId, status, watchCompanion,
					!"end-entry".equals(stage), "end-camp".equals(stage) || "end-camp-route".equals(stage),
					"end-camp-route".equals(stage));
			case "end-crystal" -> ExpeditionEndCrystalClientScenario.run(context, server, ownerId, status, watchCompanion);
			case "generated-end-crystals" ->
				ExpeditionEndCrystalClientScenario.runGenerated(context, server, ownerId, status, watchCompanion);
			case "eye-route", "stronghold-approach" ->
				ExpeditionEyeRouteClientScenario.run(context, server, ownerId, status, "stronghold-approach".equals(stage));
			case "quarry-tools" -> ExpeditionQuarryToolsClientScenario.run(context, server, ownerId, status);
			case "quarry-iron" -> ExpeditionIronClientScenario.run(context, server, ownerId, status);
			case "quarry-wake" -> ExpeditionIronClientScenario.runWakeReturn(context, server, ownerId, status);
			case "quarry-care" -> ExpeditionIronClientScenario.runCareReturn(context, server, ownerId, status);
			default -> { return false; }
		}
		return true;
	}
}

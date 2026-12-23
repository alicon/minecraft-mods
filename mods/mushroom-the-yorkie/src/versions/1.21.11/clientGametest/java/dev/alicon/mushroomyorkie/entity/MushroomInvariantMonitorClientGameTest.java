package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.Random;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.FabricClientGameTest;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.pathfinder.Node;

public final class MushroomInvariantMonitorClientGameTest implements FabricClientGameTest {
	private static final BlockPos DOG = new BlockPos(0, 100, 0);
	private static final BlockPos NEAR = DOG.offset(0, 0, 2);
	private static final BlockPos AWAY = DOG.offset(8, 0, 0);

	@Override
	public void runTest(ClientGameTestContext context) {
		context.runOnClient(client -> ExpeditionSound.install(null));
		boolean playerVitals = Boolean.getBoolean("mushroom.expedition.playerVitalsTest");
		if (!playerVitals && !Boolean.getBoolean("mushroom.expedition.invariantTest")) return;
		try {
			String destination = System.getenv("MUSHROOM_EXPEDITION_INVARIANT_REPORT");
			Path report = destination == null ? Files.createTempDirectory("mushroom-invariants-")
					: Files.createDirectory(Path.of(destination));
			if (playerVitals) {
				checkPlayerVitals(context, report);
				return;
			}
			checkDojoLayoutReset(context, Files.createDirectory(report.resolve("dojo-layout-reset")));
			try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
				world.getClientWorld().waitForChunksRender();
				UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
				var server = world.getServer();
				UUID dogId = stageWorld(server, ownerId);
				MushroomInvariantMonitor.install(server, ownerId, () -> dogId, report);
				context.waitTicks(25);
				assertObserved(report, "M2-identity");
				server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).claimFor(minecraft.getPlayerList().getPlayer(ownerId)));
				checkKidMonitors(context, server, report, dogId);
				checkPhysicalAndCare(context, server, report, dogId, ownerId);
				checkFollowAndPortal(context, server, report, dogId, ownerId);
				checkStayAndExistence(context, server, report, dogId, ownerId);
				long before = server.computeOnServer(minecraft -> minecraft.overworld().getGameTime());
				context.waitTicks(20);
				if (server.computeOnServer(minecraft -> minecraft.overworld().getGameTime()) <= before) {
					throw new AssertionError("The monitored session stopped ticking");
				}
				System.out.printf("Mushroom monitor fixture continued after all seven violations: %s%n", report);
			}
			checkRecordedDeath(context, Files.createDirectory(report.resolve("recorded-death")));
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	private static void checkDojoLayoutReset(ClientGameTestContext context, Path report) throws IOException {
		try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
			world.getClientWorld().waitForChunksRender();
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			MushroomInvariantMonitor.install(server, ownerId, () -> null, report);
			var first = stageDojoLesson(server, ownerId, 1);
			context.waitTicks(40);
			server.runOnServer(minecraft -> ExpeditionDojoClientScenario.clearScoredLayout(minecraft, null, first));
			var second = stageDojoLesson(server, ownerId, 2);
			context.waitTicks(150);
			if (countDojoLoss(report, first.companion().getUUID()) != 0) {
				throw new AssertionError("Normal Dojo cleanup reported a missing companion from the previous layout");
			}
			UUID secondDog = second.companion().getUUID();
			server.runOnServer(minecraft -> dog(minecraft.overworld(), secondDog).discard());
			context.waitTicks(150);
			assertObserved(report, "M1-exists");
			if (countDojoLoss(report, secondDog) != 1) {
				throw new AssertionError("The active Dojo layout lost its original companion without an M1 report");
			}
			server.runOnServer(minecraft -> {
				try {
					ExpeditionDojoClientScenario.clearScoredLayout(minecraft, null, second);
				} catch (AssertionError expected) {
					if ("The original Dojo companion was already missing before cleanup".equals(expected.getMessage())) return;
					throw expected;
				}
				throw new AssertionError("An active Dojo companion loss was accepted as normal cleanup");
			});
			System.out.printf("Dojo companion lifecycle passed: retired=%s unexpected_loss=%s%n",
					first.companion().getUUID(), secondDog);
		}
	}

	private static ExpeditionDojoLesson stageDojoLesson(TestServerContext server, UUID ownerId, int seed) {
		return server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.getGameRules().set(GameRules.ADVANCE_TIME, false, minecraft);
			level.setDayTime(1_000);
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var lesson = new ExpeditionDojoLesson(level, owner, owner.blockPosition(), new Random(seed), "horse", 1);
			MushroomInvariantMonitor.beginDojoLayout(minecraft, lesson.companion());
			lesson.start();
			return lesson;
		});
	}

	private static long countDojoLoss(Path report, UUID dog) throws IOException {
		Path events = report.resolve("mushroom-violations.jsonl");
		if (!Files.isRegularFile(events)) return 0;
		return Files.readAllLines(events).stream().map(JsonParser::parseString).map(event -> event.getAsJsonObject())
				.filter(event -> "M1-exists".equals(event.get("id").getAsString())
						&& dog.toString().equals(event.get("dog_uuid").getAsString())).count();
	}

	private static void checkPlayerVitals(ClientGameTestContext context, Path report) throws IOException {
		try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
			world.getClientWorld().waitForChunksRender();
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			var shelter = report.resolve("player-shelter-goal-fixture-owner");
			Files.writeString(report.resolve("controller-owner"), "fixture-owner\n");
			Files.createFile(shelter);
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
				level.setDayTime(13_000);
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				owner.setGameMode(GameType.SURVIVAL);
				var landing = new BlockPos(0, 255, 0);
				level.setBlockAndUpdate(landing.below(), Blocks.STONE.defaultBlockState());
				move(owner, landing);
				owner.getInventory().clearContent();
				owner.getFoodData().setFoodLevel(6);
			});
			MushroomInvariantMonitor.install(server, ownerId, () -> null, report);
			context.waitTicks(590);
			assertPlayerEvent(report, "P1-starving", false);
			assertPlayerEvent(report, "P3-night-exposed", false);
			context.waitTicks(65);
			assertPlayerEvent(report, "P1-starving", true);
			assertPlayerEvent(report, "P3-night-exposed", false);
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				owner.getInventory().setItem(9, new ItemStack(Items.WOODEN_SWORD));
				owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.SHIELD));
				owner.startUsingItem(InteractionHand.MAIN_HAND);
				var spider = Objects.requireNonNull(EntityType.SPIDER.create(level, EntitySpawnReason.EVENT));
				float health = owner.getHealth();
				owner.hurtServer(level, level.damageSources().mobAttack(spider), 1);
				owner.stopUsingItem();
				if (owner.getHealth() >= health) throw new AssertionError("The hit must land while raising the shield");
			});
			context.waitTicks(30);
			assertPlayerEvent(report, "P2-unarmed", false);
			Files.delete(shelter);
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = minecraft.getPlayerList().getPlayer(ownerId);
				owner.setItemInHand(InteractionHand.MAIN_HAND, new ItemStack(Items.STICK));
				var spider = Objects.requireNonNull(EntityType.SPIDER.create(level, EntitySpawnReason.EVENT));
				owner.hurtServer(level, level.damageSources().mobAttack(spider), 1);
			});
			context.waitTicks(30);
			assertPlayerEvent(report, "P2-unarmed", true);
			assertPlayerEvent(report, "P3-night-exposed", true);
			long before = server.computeOnServer(minecraft -> minecraft.overworld().getGameTime());
			context.waitTicks(20);
			if (!server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).isAlive()
					&& minecraft.overworld().getGameTime() > before)) {
				throw new AssertionError("The owner and native world must continue after all three player observations");
			}
			System.out.printf("Player vital-sign fixture continued after starvation, unarmed combat, and exposure: %s%n", report);
		}
	}

	private static void assertPlayerEvent(Path report, String id, boolean expected) throws IOException {
		var file = report.resolve("mushroom-violations.jsonl");
		boolean observed = Files.isRegularFile(file)
				&& Files.readAllLines(file).stream().map(JsonParser::parseString).map(event -> event.getAsJsonObject())
						.anyMatch(event -> id.equals(event.get("id").getAsString())
								&& "player".equals(event.get("subject").getAsString()));
		if (observed != expected) throw new AssertionError("Unexpected native player monitor state for " + id + " at " + report);
	}

	private static void checkRecordedDeath(ClientGameTestContext context, Path report) throws IOException {
		try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
			world.getClientWorld().waitForChunksRender();
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			UUID dogId = stageWorld(server, ownerId);
			server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).claimFor(minecraft.getPlayerList().getPlayer(ownerId)));
			MushroomInvariantMonitor.install(server, ownerId, () -> dogId, report);
			// Inject one point to verify the damage recorder synchronously, without waiting for a sample.
			float healthAfter = server.computeOnServer(minecraft -> {
				var level = minecraft.overworld();
				var dog = dog(level, dogId);
				float before = dog.getHealth();
				dog.hurtServer(level, level.damageSources().drown(), 1);
				if (dog.getHealth() != before - 1) throw new AssertionError("Expected one damage in telemetry control");
				return dog.getHealth();
			});
			var damage = JsonParser.parseString(Files.readString(report.resolve("mushroom-damage.jsonl"))).getAsJsonObject();
			if (!dogId.toString().equals(damage.get("dog_uuid").getAsString())
					|| !"drown".equals(damage.get("source").getAsString())
					|| damage.get("damage").getAsFloat() != 1 || damage.get("health_after").getAsFloat() != healthAfter
					|| damage.get("dog_air").getAsInt() <= 0 || damage.get("dog_underwater").getAsBoolean()) {
				throw new AssertionError("Expected the original companion's injected hit and dry state at " + report);
			}
			context.waitTicks(25);
			server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).kill(minecraft.overworld()));
			context.waitTicks(150);
			var death = JsonParser.parseString(Files.readString(report.resolve("mushroom-deaths.jsonl"))).getAsJsonObject();
			if (!dogId.toString().equals(death.get("dog_uuid").getAsString()) || death.get("cause").getAsString().isBlank()
					|| death.get("source").getAsString().isBlank()) {
				throw new AssertionError("Expected the original companion and its cause of death at " + report);
			}
			Path violations = report.resolve("mushroom-violations.jsonl");
			if (Files.exists(violations) && Files.readString(violations).contains("M1-exists")) {
				throw new AssertionError("A recorded death was treated as unexplained disappearance");
			}
		}
	}

	private static UUID stageWorld(TestServerContext server, UUID ownerId) {
		return server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			for (BlockPos position : List.of(DOG, NEAR, AWAY, DOG.offset(64, 0, 0))) {
				level.setBlockAndUpdate(position.below(), Blocks.STONE.defaultBlockState());
				level.setBlockAndUpdate(position, Blocks.AIR.defaultBlockState());
				level.setBlockAndUpdate(position.above(), Blocks.AIR.defaultBlockState());
			}
			level.setChunkForced(0, 0, true);
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			move(owner, NEAR);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.EVENT));
			dog.setNoAi(true);
			move(dog, DOG);
			level.addFreshEntity(dog);
			return dog.getUUID();
		});
	}

	/** #877: Mushroom hurting a name-tagged pet, and Mushroom left badly hurt. */
	private static void checkKidMonitors(ClientGameTestContext context, TestServerContext server, Path report, UUID dogId)
			throws IOException {
		MushroomInvariantMonitor.neglectTicks = 40;
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			var dog = dog(level, dogId);
			var sheep = Objects.requireNonNull(EntityType.SHEEP.create(level, EntitySpawnReason.EVENT));
			sheep.setCustomName(net.minecraft.network.chat.Component.literal("Fluffy"));
			sheep.setNoAi(true);
			move(sheep, NEAR);
			level.addFreshEntity(sheep);
			sheep.hurtServer(level, level.damageSources().mobAttack(dog), 1);
			dog.setHealth(dog.getMaxHealth() / 4);
		});
		context.waitTicks(30);
		assertObserved(report, "M8-friendly-fire");
		// Reported once at most 60 ticks after the drop; the next report would need another 40.
		context.waitTicks(40);
		assertObserved(report, "M9-hurt-neglected");
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			dog.setHealth(dog.getMaxHealth());
		});
		MushroomInvariantMonitor.neglectTicks = 3 * 60 * 20;
	}

	private static void checkPhysicalAndCare(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			dog(level, dogId).hurtFromNeglect(level, 1);
			dog(level, dogId).setInvulnerable(true);
			level.setBlockAndUpdate(DOG, Blocks.STONE.defaultBlockState());
		});
		context.waitTicks(150);
		assertObserved(report, "M6-care");
		assertObserved(report, "M5-stuck");
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			level.setBlockAndUpdate(DOG, Blocks.AIR.defaultBlockState());
			var dog = dog(level, dogId);
			dog.setInvulnerable(false);
			dog.hurtFromNeglect(level, 1);
			dog.setInvulnerable(true);
		});
		context.waitTicks(25);
		assertObserved(report, "M6-care", 2);
		server.runOnServer(minecraft -> {
			move(dog(minecraft.overworld(), dogId), DOG);
			move(minecraft.getPlayerList().getPlayer(ownerId), DOG.offset(64, 0, 0));
		});
	}

	private static void checkFollowAndPortal(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		context.waitTicks(240);
		assertObserved(report, "M3-follow");
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			// There is no safe dog landing at this altitude inside the Nether.
			owner.setNoGravity(true);
			owner.teleportTo(Objects.requireNonNull(minecraft.getLevel(Level.NETHER)), 0.5, 240, 0.5, Set.of(), 0, 0, false);
		});
		context.waitTicks(150);
		assertObserved(report, "M4-dimension");
		server.runOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			owner.teleportTo(minecraft.overworld(), NEAR.getX() + 0.5, NEAR.getY(), NEAR.getZ() + 0.5, Set.of(), 0, 0, false);
			owner.setNoGravity(false);
			dog(minecraft.overworld(), dogId).setMushroomOrderedToSit(true);
		});
	}

	private static void checkStayAndExistence(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		checkRetreat(context, server, report, dogId, ownerId);
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			dog.expeditionCamp.setHolding(false);
			dog.setMushroomOrderedToSit(true);
			move(dog, DOG);
			move(minecraft.getPlayerList().getPlayer(ownerId), NEAR);
		});
		context.waitTicks(25);
		server.runOnServer(minecraft -> move(minecraft.getPlayerList().getPlayer(ownerId), AWAY));
		context.waitTicks(25);
		server.runOnServer(minecraft -> {
			move(dog(minecraft.overworld(), dogId), AWAY);
			move(minecraft.getPlayerList().getPlayer(ownerId), NEAR);
		});
		context.waitTicks(25);
		assertObserved(report, "M7-stay", 2);
		server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).discard());
		context.waitTicks(150);
		assertObserved(report, "M1-exists");
	}

	private static void checkRetreat(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		context.waitTicks(25);
		server.runOnServer(minecraft -> move(minecraft.getPlayerList().getPlayer(ownerId), AWAY));
		context.waitTicks(25);
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			// The hillside released its sit and began a native retreat between monitor samples.
			dog.setMushroomOrderedToSit(false);
			dog.expeditionCamp.setHolding(true);
			// This fixture disables AI, so supply the walk and landing explicitly.
			dog.setOnGround(true);
			var step = new Node(AWAY.getX(), AWAY.getY(), AWAY.getZ());
			var route = new net.minecraft.world.level.pathfinder.Path(List.of(step), AWAY, true);
			if (!dog.getNavigation().moveTo(route, 1)) {
				throw new AssertionError("Expected a path to cover");
			}
		});
		context.waitTicks(25);
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			if (dog.getNavigation().isDone()) throw new AssertionError("Retreat ended before the monitor sampled it");
			dog.getNavigation().stop();
			move(dog, AWAY);
			dog.setOnGround(true);
			move(minecraft.getPlayerList().getPlayer(ownerId), NEAR);
		});
		context.waitTicks(45);
		assertObserved(report, "M7-stay", 0);
		// 9GlbSC: a zombie reached his first resting place before the owner returned.
		BlockPos shelter = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			for (var floor : BlockPos.betweenClosed(DOG.offset(2, -1, -1), AWAY.offset(2, -1, 1))) {
				level.setBlockAndUpdate(floor, Blocks.STONE.defaultBlockState());
				level.setBlockAndUpdate(floor.above(), Blocks.AIR.defaultBlockState());
				level.setBlockAndUpdate(floor.above(2), Blocks.AIR.defaultBlockState());
			}
			var dog = dog(level, dogId);
			var zombie = Objects.requireNonNull(EntityType.ZOMBIE.create(level, EntitySpawnReason.EVENT));
			zombie.setNoAi(true);
			move(zombie, AWAY.east());
			level.addFreshEntity(zombie);
			dog.setLastHurtByMob(zombie);
			dog.setOnGround(true);
			var escape = new MushroomCampRetreatGoal(dog);
			escape.start();
			escape.tick();
			var destination = dog.getNavigation().getTargetPos();
			if (dog.getNavigation().isDone() || destination == null || destination.closerThan(AWAY, 3)) {
				throw new AssertionError("Expected a fresh retreat away from the zombie");
			}
			// Finish the actual escape route between samples, with the original hold still in force.
			escape.stop();
			move(dog, destination);
			dog.setOnGround(true);
			zombie.discard();
			move(minecraft.getPlayerList().getPlayer(ownerId), AWAY);
			return destination;
		});
		context.waitTicks(25);
		assertObserved(report, "M7-stay", 0);
		// After he settles in the new spot, leaving without another retreat is still a violation.
		server.runOnServer(minecraft -> {
			move(dog(minecraft.overworld(), dogId), AWAY);
			move(minecraft.getPlayerList().getPlayer(ownerId), shelter);
		});
		context.waitTicks(20);
		assertObserved(report, "M7-stay", 1);
	}

	private static MushroomYorkieEntity dog(ServerLevel level, UUID id) {
		return (MushroomYorkieEntity) Objects.requireNonNull(level.getEntity(id));
	}

	private static void move(Entity entity, BlockPos position) {
		entity.teleportTo(position.getX() + 0.5, position.getY(), position.getZ() + 0.5);
	}

	private static void assertObserved(Path report, String id) throws IOException {
		assertObserved(report, id, 1);
	}

	private static void assertObserved(Path report, String id, int count) throws IOException {
		Path events = report.resolve("mushroom-violations.jsonl");
		if (!Files.isRegularFile(events)) throw new AssertionError("No violations recorded at " + report);
		var matches = Files.readAllLines(events).stream().map(JsonParser::parseString).map(event -> event.getAsJsonObject())
				.filter(event -> event.get("id").getAsString().equals(id)).toList();
		if (matches.size() != count) {
			throw new AssertionError("Expected " + count + " " + id + " observations, found " + matches.size() + " at " + report);
		}
		if (matches.isEmpty()) return;
		if (matches.getFirst().get("snapshot").isJsonNull()) {
			throw new AssertionError("Expected " + count + " " + id + " observations with a save at " + report);
		}
		var snapshotName = matches.getFirst().get("snapshot");
		if (matches.stream().anyMatch(event -> !snapshotName.equals(event.get("snapshot")))) {
			throw new AssertionError("Expected one shared snapshot for " + id + " at " + report);
		}
		Path snapshot = report.resolve(snapshotName.getAsString());
		if (!Files.isRegularFile(snapshot.resolve("level.dat")) || Files.exists(snapshot.resolve("session.lock"))) {
			throw new AssertionError("Expected a closed snapshot for " + id + " at " + snapshot);
		}
	}
}

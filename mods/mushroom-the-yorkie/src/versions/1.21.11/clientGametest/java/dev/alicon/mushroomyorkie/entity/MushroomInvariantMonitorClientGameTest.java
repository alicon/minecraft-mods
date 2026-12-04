package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.FabricClientGameTest;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

public final class MushroomInvariantMonitorClientGameTest implements FabricClientGameTest {
	private static final BlockPos DOG = new BlockPos(0, 100, 0);
	private static final BlockPos NEAR = DOG.offset(0, 0, 2);
	private static final BlockPos AWAY = DOG.offset(8, 0, 0);

	@Override
	public void runTest(ClientGameTestContext context) {
		if (!Boolean.getBoolean("mushroom.expedition.invariantTest")) return;
		try {
			String destination = System.getenv("MUSHROOM_EXPEDITION_INVARIANT_REPORT");
			Path report = destination == null ? Files.createTempDirectory("mushroom-invariants-")
					: Files.createDirectory(Path.of(destination));
			try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
				world.getClientWorld().waitForChunksRender();
				UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
				var server = world.getServer();
				UUID dogId = stageWorld(server, ownerId);
				MushroomInvariantMonitor.install(server, ownerId, () -> dogId, report);
				context.waitTicks(25);
				assertObserved(report, "M2-identity");
				server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).claimFor(minecraft.getPlayerList().getPlayer(ownerId)));
				checkPhysicalAndCare(context, server, report, dogId, ownerId);
				checkFollowAndPortal(context, server, report, dogId, ownerId);
				checkShelterRetreat(context, server, report, dogId, ownerId);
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

	private static void checkRecordedDeath(ClientGameTestContext context, Path report) throws IOException {
		try (var world = context.worldBuilder().setUseConsistentSettings(true).create()) {
			world.getClientWorld().waitForChunksRender();
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			UUID dogId = stageWorld(server, ownerId);
			server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).claimFor(minecraft.getPlayerList().getPlayer(ownerId)));
			MushroomInvariantMonitor.install(server, ownerId, () -> dogId, report);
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
		});
	}

	private static void checkShelterRetreat(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			dog.setMushroomOrderedToSit(false);
			dog.expeditionCamp.setHolding(true);
			move(dog, DOG);
		});
		returnAfterCompanionMoves(context, server, dogId, ownerId);
		if (Files.readString(report.resolve("mushroom-violations.jsonl")).contains("M7-stay")) {
			throw new AssertionError("An automatic shelter retreat was treated as an owner's stay order");
		}
		server.runOnServer(minecraft -> {
			var dog = dog(minecraft.overworld(), dogId);
			dog.expeditionCamp.setHolding(false);
			move(dog, DOG);
		});
		context.waitTicks(25);
	}

	private static void checkStayAndExistence(ClientGameTestContext context, TestServerContext server, Path report,
			UUID dogId, UUID ownerId) throws IOException {
		server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).setMushroomOrderedToSit(true));
		returnAfterCompanionMoves(context, server, dogId, ownerId);
		assertObserved(report, "M7-stay");
		server.runOnServer(minecraft -> dog(minecraft.overworld(), dogId).discard());
		context.waitTicks(150);
		assertObserved(report, "M1-exists");
	}

	private static void returnAfterCompanionMoves(ClientGameTestContext context, TestServerContext server,
			UUID dogId, UUID ownerId) {
		context.waitTicks(25);
		server.runOnServer(minecraft -> move(minecraft.getPlayerList().getPlayer(ownerId), AWAY));
		context.waitTicks(25);
		server.runOnServer(minecraft -> {
			move(dog(minecraft.overworld(), dogId), AWAY);
			move(minecraft.getPlayerList().getPlayer(ownerId), NEAR);
		});
		context.waitTicks(25);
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
		if (matches.size() != count || matches.getFirst().get("snapshot").isJsonNull()) {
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

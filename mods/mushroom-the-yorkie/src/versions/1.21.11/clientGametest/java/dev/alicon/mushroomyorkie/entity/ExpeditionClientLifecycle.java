package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiPredicate;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.gametest.v1.world.TestWorldBuilder;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.InactivityFpsLimit;
import net.minecraft.client.gui.screens.DeathScreen;
import net.minecraft.client.gui.screens.WinScreen;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.item.BedItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import org.lwjgl.glfw.GLFW;

final class ExpeditionClientLifecycle {
	private ExpeditionClientLifecycle() {
	}

	private static final long CONTROLLER_SILENT_MILLIS = 600_000L;

	static boolean enableLiveView(Path status) throws IOException {
		boolean enabled = "1".equals(System.getenv("MUSHROOM_EXPEDITION_LIVE_VIEW"));
		if (enabled) Files.writeString(status.resolveSibling("live-view-enabled"), "1");
		return enabled;
	}

	/** Dedicated fixtures poll here instead of running the campaign's progress loop. */
	static String fixtureStatus(ClientGameTestContext context, Path status) throws IOException {
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_LIVE_VIEW"))) {
			ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
		}
		return Files.readString(status);
	}

	static void verifyFrameRequest(ClientGameTestContext context, Path status) throws IOException {
		if (!"1".equals(System.getenv("MUSHROOM_EXPEDITION_LIVE_VIEW_SMOKE"))) return;
		Path report = status.getParent();
		if (!Files.isRegularFile(report.resolve("live-view-enabled"))) {
			throw new AssertionError("The native launcher did not enable live view");
		}
		String label = "00-launcher-frame-smoke";
		Files.writeString(report.resolve("campaign-progress-view"), label);
		ExpeditionCampaignCheckpoint.captureProgress(context, report);
		if (Files.size(report.resolve("progress-screenshots").resolve(label + ".png")) < 8) {
			throw new AssertionError("The native launcher did not answer its frame request");
		}
		System.out.println("Expedition launcher answered the native frame request");
	}

	static void awaitPreparedGoal(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery, int maxTicks, String proof,
			BiPredicate<ServerPlayer, MushroomYorkieEntity> passes) throws IOException {
		var label = recovery.benchmarkStart().id;
		boolean liveView = enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < maxTicks; tick += 5) {
			if (recovery.benchmarkStart() == ExpeditionBenchmarkStart.END_HOME
					&& context.computeOnClient(client -> client.screen instanceof WinScreen)) {
				context.getInput().pressKey(GLFW.GLFW_KEY_ESCAPE);
			}
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				// A rung can finish within a second of the restore, before Mushroom's entity has loaded back in
				// (78ecde71 and b240f306 on Linux: the player was looking at the iron, and the check still failed).
				// Give the goal two seconds to hold before calling it missed.
				boolean met = false;
				for (int settle = 0; settle < 40 && !met; settle += 5) {
					if (settle > 0) context.waitTicks(5);
					met = server.computeOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						var animal = recovery.dog() == null ? null : owner.level().getEntity(recovery.dog());
						var dog = animal instanceof MushroomYorkieEntity mushroom ? mushroom : null;
						return owner.isAlive() && (recovery.benchmarkStart().beforeAdoption()
								|| dog != null && dog.isAlive() && dog.isOwnedBy(owner)) && passes.test(owner, dog);
					});
				}
				if (!met) throw new AssertionError("Expected the " + label + " goal and the same living Mushroom");
				var destination = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).level().dimension());
				captureGoal(context, destination, label);
				System.out.println(proof);
				return;
			}
			if ("failed".equals(state)) throw new AssertionError("The prepared rung did not finish: " + label);
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The prepared rung exceeded its native tick budget: " + label);
	}

	static void captureGoal(ClientGameTestContext context, ResourceKey<Level> destination, String label) {
		// The server can confirm arrival while the client still shows the terrain loading screen.
		context.waitFor(client -> client.screen == null && client.level != null && client.player != null
				&& client.level.dimension().equals(destination)
				&& client.levelRenderer.isSectionCompiledAndVisible(client.player.blockPosition()));
		context.takeScreenshot("expedition-survival-" + label);
	}

	static void configureClient(ClientGameTestContext context, Path report) {
		recordPathfinder(report);
		int framerate = Integer.parseInt(System.getenv().getOrDefault("MUSHROOM_EXPEDITION_CLIENT_FPS", "30"));
		context.runOnClient(client -> {
			// The test's integrated server tick follows the client frame loop.
			client.options.inactivityFpsLimit().set(InactivityFpsLimit.MINIMIZED);
			client.options.framerateLimit().set(framerate);
			client.options.gamma().set(1.0);
			ExpeditionDebugHud.install(report, !"0".equals(System.getenv("MUSHROOM_EXPEDITION_HUD_DEBUG")));
			ExpeditionSound.install(report);
		});
	}

	private static void recordPathfinder(Path report) {
		String digest = System.getProperty("mushroom.expedition.baritoneSha256");
		if (digest == null) return;
		String version = FabricLoader.getInstance().getModContainer("baritone")
				.orElseThrow(() -> new AssertionError("The pinned expedition pathfinder did not load"))
				.getMetadata().getVersion().getFriendlyString();
		if (!version.equals("1.17.0") || !digest.matches("[0-9a-f]{64}")) {
			throw new AssertionError("Invalid Baritone version or artifact digest");
		}
		try {
			Files.writeString(report.resolve("source-build.txt"), "Baritone " + version + " SHA-256 " + digest + "\n",
					StandardOpenOption.APPEND);
		} catch (IOException failure) {
			throw new UncheckedIOException("Could not record the Baritone source receipt", failure);
		}
	}

	static boolean controllerTimedOut(Path status) throws IOException {
		long lastActivity = Files.getLastModifiedTime(status).toMillis();
		try {
			lastActivity = Math.max(lastActivity, Files.getLastModifiedTime(status.resolveSibling("actions.jsonl")).toMillis());
		} catch (NoSuchFileException ignored) {
			// Before the controller's first action, measure from when the client became ready.
		}
		return System.currentTimeMillis() - lastActivity >= CONTROLLER_SILENT_MILLIS;
	}

	static void respawnOwner(ClientGameTestContext context, TestServerContext server,
			UUID ownerId, Path status, int elapsed) throws IOException {
		var death = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var position = owner.blockPosition();
			return String.format("%s %d %d %d %d", owner.level().dimension().identifier(),
					position.getX(), position.getY(), position.getZ(), minecraft.overworld().getGameTime());
		});
		context.takeScreenshot("expedition-survival-owner-death-" + elapsed);
		System.out.println("Expedition Survival owner died: " + death);
		context.waitTicks(21);
		if (context.computeOnClient(client -> client.screen instanceof DeathScreen)) {
			context.clickScreenButton("deathScreen.respawn");
		}
		context.waitFor(client -> client.player != null && client.player.isAlive()
				&& !(client.screen instanceof DeathScreen));
		Files.writeString(status.resolveSibling("last-owner-death"), death);
		System.out.println("Expedition Survival owner respawned in the same save");
	}

	static void runAssisted(ClientGameTestContext context, TestWorldBuilder builder,
			ExpeditionSaveRecovery recovery, Path status) throws IOException {
		boolean spectate = "1".equals(System.getenv("MUSHROOM_EXPEDITION_SPECTATE"));
		boolean controlsProbe = "1".equals(System.getenv("MUSHROOM_EXPEDITION_CONTROL_PROBE"));
		boolean continuityProbe = "1".equals(System.getenv("MUSHROOM_EXPEDITION_CONTINUITY_PROBE"));
		boolean survivalPilot = "1".equals(System.getenv("MUSHROOM_EXPEDITION_SURVIVAL_PILOT"));
		int pollTicks = spectate || controlsProbe || continuityProbe || survivalPilot ? 1 : 10;
		Path save;
		try (var world = ExpeditionSaveRecovery.openWorld(builder, recovery)) {
			save = world.getWorldSave().getSaveDirectory();
			world.getClientWorld().waitForChunksRender();
			UUID ownerId = context.computeOnClient(client -> client.player.getUUID());
			var server = world.getServer();
			server.runOnServer(minecraft -> {
				if (minecraft.getWorldData().isAllowCommands() || minecraft.getWorldData().getDifficulty() != Difficulty.NORMAL
						|| minecraft.getPlayerList().getPlayer(ownerId).isCreative()
						|| minecraft.getPlayerList().getPlayer(ownerId).isSpectator()) {
					throw new AssertionError("The assisted save must use Normal Survival with commands disabled");
				}
			});
			recovery.verifyAndWriteCheckpoint(context, world, ownerId, status);
			ExpeditionTickRate.apply(server, status);
			var pilot = survivalPilot ? ExpeditionSurvivalPilotFixture.prepare(server, ownerId, status.getParent()) : null;
			var probe = controlsProbe ? ExpeditionControlsClientProbe.prepare(server, ownerId, status.getParent()) : null;
			Files.writeString(status.resolveSibling("assisted-client.pid"), Long.toString(ProcessHandle.current().pid()));
			Files.writeString(status, "ready", StandardOpenOption.CREATE_NEW);
			for (int elapsed = 0; ; elapsed += pollTicks) {
				String state = Files.readString(status);
				if ("finished".equals(state) || "failed".equals(state)) break;
				long heartbeat;
				long expiry;
				try {
					heartbeat = Files.getLastModifiedTime(status.resolveSibling("assisted-runner-heartbeat")).toMillis();
					expiry = 30_000L;
				} catch (NoSuchFileException waitingForOwner) {
					heartbeat = Files.getLastModifiedTime(status).toMillis();
					expiry = 60_000L;
				}
				if (System.currentTimeMillis() - heartbeat >= expiry) {
					Files.writeString(status.resolveSibling("controller-timeout"), "The assisted runner lost ownership of the client.");
					Files.writeString(status, "failed");
					break;
				}
				if (context.computeOnClient(client -> client.screen instanceof DeathScreen)) {
					respawnOwner(context, server, ownerId, status, elapsed);
				}
				if (probe != null) probe.tick(server, ownerId);
				if (pilot != null) pilot.tick(server, ownerId);
				if (continuityProbe) {
					ExpeditionContinuityProbe.tick(server, ownerId, recovery.dog(), status.getParent());
				}
				if (spectate) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
				context.waitTicks(pollTicks);
			}
			context.takeScreenshot("expedition-survival-assisted-outcome");
		}
		// Complete the handoff even if the launcher process died while the client was open.
		Path pending = status.resolveSibling("saved-world.pending");
		ExpeditionSaveRecovery.copyWorld(save, pending);
		ExpeditionSaveRecovery.copyAvatar(status.getParent(), pending);
		if (Files.mismatch(save.resolve("level.dat"), pending.resolve("level.dat")) != -1) {
			throw new IOException("The closed assisted archive did not verify");
		}
		Files.move(pending, status.resolveSibling("saved-world"));
		Files.writeString(status.resolveSibling("assisted-save-closed"), "verified");
	}
	/** Dispatches the dedicated fixture after native restore and tick setup. */
	static boolean runFixture(String stage, ClientGameTestContext context, TestServerContext server,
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
			case "ridge-tunnel", "ridge-detour" -> ExpeditionRidgeTraversalScenario.run(
					context, server, ownerId, originalDog, status, "ridge-tunnel".equals(stage));
			case "noelle-play" -> ExpeditionNoellePlayClientScenario.run(context, server, ownerId, status);
			case "portal-cast" -> ExpeditionPortalCastingClientScenario.run(context, server, ownerId, status);
			case "portal", "nether-supplies", "nether-distant-supplies" ->
				ExpeditionPortalClientScenario.run(context, server, ownerId, status, !"portal".equals(stage),
					"nether-distant-supplies".equals(stage), originalDog);
			case "shelter" -> ExpeditionShelterClientScenario.run(context, server, ownerId, status);
			case "dugout-night" -> ExpeditionShelterClientScenario.runDugoutNight(context, server, ownerId, status);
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

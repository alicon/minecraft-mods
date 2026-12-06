package dev.alicon.playtestbridge;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.Settings;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.utils.BlockOptionalMetaLookup;
import baritone.api.utils.input.Input;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.Block;

/** A single client-thread lease over Baritone's goal and input overrides in a disposable world. */
public final class BridgeBaritonePath implements Runnable {
	private static final int PICKUP_GRACE_TICKS = 12;
	private static final boolean PATH_FREE_LOOK = "silent".equals(System.getenv("MUSHROOM_EXPEDITION_BARITONE_HEADING_PROBE"));
	private final Minecraft client = Minecraft.getInstance();
	private Job active;
	private SettingsSnapshot settings;
	private MinecraftServer resultServer;
	private ClientLevel resultLevel;
	private long sequence;
	private int ticks;
	private int pickupDeadline = -1;
	private String state = "idle";
	private String reason = "no_request";

	@Override
	public void run() {
		configureDisplay();
		ClientTickEvents.END_CLIENT_TICK.register(ignored -> tick());
		ClientLifecycleEvents.CLIENT_STOPPING.register(ignored -> finish("failed", "client_stopping"));
		BridgeClientHooks.registerPathProvider(this::dispatch);
	}

	private static void configureDisplay() {
		Settings config = BaritoneAPI.getSettings();
		boolean showOverlay = "1".equals(System.getenv().getOrDefault("MUSHROOM_EXPEDITION_BARITONE_RENDER_DEBUG", "1"));
		config.renderGoal.value = showOverlay;
		config.renderPath.value = showOverlay;
		config.renderSelectionBoxes.value = showOverlay;
		String status = System.getenv("MUSHROOM_EXPEDITION_STATUS");
		if (status == null) return;
		var receipt = new JsonObject();
		receipt.addProperty("renderGoal", config.renderGoal.value);
		receipt.addProperty("renderPath", config.renderPath.value);
		receipt.addProperty("renderSelectionBoxes", config.renderSelectionBoxes.value);
		receipt.addProperty("freeLook", config.freeLook.value);
		receipt.addProperty("pathFreeLook", PATH_FREE_LOOK);
		receipt.addProperty("blockFreeLook", config.blockFreeLook.value);
		try {
			Files.writeString(Path.of(status).resolveSibling("baritone-settings.json"), receipt.toString() + "\n");
		} catch (IOException failure) {
			throw new UncheckedIOException("Could not record the expedition Baritone settings", failure);
		}
	}

	private CompletableFuture<JsonObject> dispatch(MinecraftServer server, BridgePathRequest request) {
		var future = new CompletableFuture<JsonObject>();
		client.execute(() -> {
			if (future.isCancelled()) return;
			try {
				if (!inPrivateWorld(server) || client.player == null || client.level == null) {
					throw new IllegalStateException("the disposable client world changed");
				}
				if (resultServer != server || resultLevel != client.level) {
					finish("idle", "no_request");
					ticks = 0;
					resultServer = server;
					resultLevel = client.level;
				}
				boolean startsJob = switch (request.action()) {
					case PATH, MINE, FOLLOW -> {
						start(request);
						yield true;
					}
					case CANCEL -> {
						if (active != null) finish("idle", "cancelled");
						yield false;
					}
					case FOLLOW_STOP -> {
						if (active != null && active.request().action() == BridgePathRequest.Action.FOLLOW) {
							finish("idle", "cancelled");
						}
						yield false;
					}
					case STATUS -> false;
				};
				if (!future.complete(status()) && startsJob) {
					finish("idle", "request_cancelled");
				}
			} catch (RuntimeException failure) {
				future.completeExceptionally(failure);
			}
		});
		return future;
	}

	private void start(BridgePathRequest request) {
		if (active != null) throw new IllegalStateException("a path command is already active");
		if (client.player.isDeadOrDying()) throw new IllegalStateException("path commands require a living player");
		IBaritone baritone = BaritoneAPI.getProvider().getPrimaryBaritone();
		LocalPlayer player = client.player;
		Work work = switch (request.action()) {
			case PATH -> pathWork(baritone, player, request.position());
			case MINE -> mineWork(baritone, player, request);
			case FOLLOW -> followWork(baritone, request);
			default -> throw new IllegalArgumentException("request does not start a path");
		};
		active = new Job(baritone, player, request, work);
		ticks = 0;
		pickupDeadline = -1;
		state = "pathing";
		reason = "accepted";
		long id = ++sequence;
		// The watchdog queues cleanup on the client thread even when game ticks are paused.
		long wallMillis = 3000L + 125L * request.maxTicks();
		CompletableFuture.delayedExecutor(wallMillis, TimeUnit.MILLISECONDS)
				.execute(() -> client.execute(() -> {
					if (active != null && sequence == id) finish("failed", "wall_timeout");
				}));
	}

	private Work pathWork(IBaritone baritone, LocalPlayer player, BlockPos position) {
		if (client.level.isOutsideBuildHeight(position)
				|| !client.level.getWorldBorder().isWithinBounds(position)) {
			throw new IllegalArgumentException("path target is outside the loaded world's bounds");
		}
		var process = baritone.getCustomGoalProcess();
		var goal = new GoalBlock(position);
		return new Work(() -> process.setGoalAndPath(goal), () -> goal.isInGoal(player.blockPosition()), process::isActive);
	}

	private Work followWork(IBaritone baritone, BridgePathRequest request) {
		var process = baritone.getFollowProcess();
		return new Work(() -> process.follow(entity -> entity.getUUID().equals(request.target())),
				() -> false, process::isActive);
	}

	private Work mineWork(IBaritone baritone, LocalPlayer player, BridgePathRequest request) {
		var blocks = request.blocks().stream().map(id -> BuiltInRegistries.BLOCK.getOptional(id)
				.orElseThrow(() -> new IllegalArgumentException("unknown block " + id))).toList();
		var targets = new BlockOptionalMetaLookup(blocks);
		int goal = itemCount(player, targets) + request.count();
		var process = baritone.getMineProcess();
		return new Work(() -> process.mine(goal, targets), () -> itemCount(player, targets) >= goal, process::isActive);
	}

	private static int itemCount(LocalPlayer player, BlockOptionalMetaLookup targets) {
		return player.getInventory().getNonEquipmentItems().stream()
				.filter(targets::has).mapToInt(ItemStack::getCount).sum();
	}

	private void tick() {
		if (resultServer != null && (!inPrivateWorld(resultServer) || client.level != resultLevel)) {
			finish("failed", "world_changed");
			resultServer = null;
			resultLevel = null;
		}
		Job job = active;
		if (job == null) return;
		if (client.player != job.player() || job.player().isDeadOrDying()) {
			finish("failed", "player_changed");
			return;
		}
		try {
			Work work = job.work();
			if (work.reached().getAsBoolean()) {
				finish("arrived", "goal_reached");
			} else if (settings == null && pickupDeadline < 0) {
				settings = SettingsSnapshot.apply(job.request());
				work.start().run();
				reason = "running";
			} else if (++ticks >= job.request().maxTicks()) {
				finish("failed", "tick_timeout");
			} else if (pickupDeadline >= 0) {
				if (ticks >= pickupDeadline) finish("failed", "mine_ended_before_pickup");
			} else if (!work.running().getAsBoolean()) {
				if (job.request().action() == BridgePathRequest.Action.MINE) {
					// The ore can break under the player before the native item pickup delay expires.
					pickupDeadline = ticks + PICKUP_GRACE_TICKS;
					reason = "awaiting_pickup";
					releaseBaritone(job);
				} else {
					finish("failed", "goal_ended_before_arrival");
				}
			}
		} catch (RuntimeException failure) {
			PlaytestBridge.LOGGER.warn("Expedition path command failed", failure);
			finish("failed", "pathfinder_error");
		}
	}

	private boolean inPrivateWorld(MinecraftServer server) {
		var integrated = client.getSingleplayerServer();
		return integrated != null && integrated == server && !integrated.isPublished();
	}

	private void finish(String terminalState, String terminalReason) {
		Job job = active;
		active = null;
		state = terminalState;
		reason = terminalReason;
		releaseBaritone(job);
	}

	private void releaseBaritone(Job job) {
		if (job == null || settings == null) return;
		try {
			if (job.request().action() == BridgePathRequest.Action.FOLLOW) job.baritone().getFollowProcess().cancel();
			job.baritone().getPathingBehavior().forceCancel();
		} finally {
			try {
				job.baritone().getInputOverrideHandler().clearAllKeys();
			} finally {
				settings.restore();
				settings = null;
			}
		}
	}

	private JsonObject status() {
		var response = new JsonObject();
		response.addProperty("ok", true);
		response.addProperty("state", state);
		response.addProperty("reason", reason);
		response.addProperty("ticks", ticks);
		response.addProperty("freeLook", BaritoneAPI.getSettings().freeLook.value);
		var input = BaritoneAPI.getProvider().getPrimaryBaritone().getInputOverrideHandler();
		response.addProperty("inputsHeld", Arrays.stream(Input.values()).anyMatch(input::isInputForcedDown));
		var position = new JsonObject();
		if (client.player != null) {
			BlockPos block = client.player.blockPosition();
			position.addProperty("x", block.getX());
			position.addProperty("y", block.getY());
			position.addProperty("z", block.getZ());
		}
		response.add("pos", position);
		return response;
	}

	private record Work(Runnable start, BooleanSupplier reached, BooleanSupplier running) {}

	private record Job(IBaritone baritone, LocalPlayer player, BridgePathRequest request, Work work) {}

	private record SettingsSnapshot(boolean allowBreak, List<Block> allowBreakAnyway, boolean allowPlace,
			boolean allowSprint, boolean chatDebug, boolean freeLook, boolean smoothLook, int smoothLookTicks,
			int followRadius, double followOffset, Consumer<Component> logger) {
		static SettingsSnapshot apply(BridgePathRequest request) {
			Settings config = BaritoneAPI.getSettings();
			var prior = new SettingsSnapshot(config.allowBreak.value, config.allowBreakAnyway.value,
					config.allowPlace.value, config.allowSprint.value, config.chatDebug.value, config.freeLook.value,
					config.smoothLook.value, config.smoothLookTicks.value, config.followRadius.value,
						config.followOffsetDistance.value, config.logger.value);
			config.allowBreak.value = request.allowBreak();
			config.allowBreakAnyway.value = List.of();
			config.allowPlace.value = request.allowPlace();
			config.allowSprint.value = true;
			config.chatDebug.value = false;
			config.freeLook.value = PATH_FREE_LOOK;
			config.smoothLook.value = true;
			config.smoothLookTicks.value = 6;
			if (request.action() == BridgePathRequest.Action.FOLLOW) {
				config.followRadius.value = request.radius();
				config.followOffsetDistance.value = 0.0;
			}
			config.logger.value = message -> PlaytestBridge.LOGGER.info("Expedition pathfinder: {}", message.getString());
			return prior;
		}

		void restore() {
			Settings config = BaritoneAPI.getSettings();
			config.allowBreak.value = allowBreak;
			config.allowBreakAnyway.value = allowBreakAnyway;
			config.allowPlace.value = allowPlace;
			config.allowSprint.value = allowSprint;
			config.chatDebug.value = chatDebug;
			config.freeLook.value = freeLook;
			config.smoothLook.value = smoothLook;
			config.smoothLookTicks.value = smoothLookTicks;
			config.followRadius.value = followRadius;
			config.followOffsetDistance.value = followOffset;
			config.logger.value = logger;
		}
	}
}

package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestSingleplayerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionBaritoneBridgeScenario {
	static final String SAVE_NAME = "Codex Baritone Smoke";
	private final ClientGameTestContext context;
	private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
	private final String base = "http://127.0.0.1:" + System.getProperty("playtest.bridge.port");

	ExpeditionBaritoneBridgeScenario(ClientGameTestContext context) {
		this.context = context;
	}

	void run(TestSingleplayerContext world) {
		String mode = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_BARITONE_HEADING_PROBE", "default");
		if ("follow".equals(mode)) {
			verifyMovingFollowOnIce(world);
			return;
		}
		boolean freeLook = switch (mode) {
			case "silent", "default" -> true;
			case "visible" -> false;
			default -> throw new AssertionError("Unknown Baritone heading probe mode: " + mode);
		};
		boolean previous = context.computeOnClient(client -> ExpeditionBaritoneClientGameTest.freeLook());
		try {
			context.runOnClient(client -> ExpeditionBaritoneClientGameTest.setFreeLook(freeLook));
			runRouteAndQuarry(world, mode);
		} finally {
			context.runOnClient(client -> ExpeditionBaritoneClientGameTest.setFreeLook(previous));
		}
	}

	private void verifyMovingFollowOnIce(TestSingleplayerContext world) {
		var ownerId = context.computeOnClient(client -> client.player.getUUID());
		BlockPos start = context.computeOnClient(client -> client.player.blockPosition().above(10));
		var dog = world.getServer().computeOnServer(server -> {
			var owner = server.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			for (int x = -2; x <= 22; x++) {
				for (int z = -3; z <= 3; z++) {
					level.setBlockAndUpdate(start.offset(x, -1, z), Blocks.PACKED_ICE.defaultBlockState());
					level.setBlockAndUpdate(start.offset(x, 0, z), Blocks.AIR.defaultBlockState());
					level.setBlockAndUpdate(start.offset(x, 1, z), Blocks.AIR.defaultBlockState());
				}
			}
			var lead = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			lead.claimFor(owner);
			lead.setNoAi(true);
			Vec3 target = Vec3.atBottomCenterOf(start.east(4));
			lead.setPos(target.x, target.y, target.z);
			level.addFreshEntity(lead);
			Vec3 spawn = Vec3.atBottomCenterOf(start);
			owner.teleportTo(spawn.x, spawn.y, spawn.z);
			return lead;
		});
		context.waitTicks(10);
		var request = payload();
		request.addProperty("uuid", dog.getUUID().toString());
		request.addProperty("radius", 3);
		requireState(post("/follow_entity", request, 200), "pathing", "accepted");
		double widestGap = 0;
		try {
			for (int distance = 4; distance <= 12; distance += 2) {
				Vec3 target = Vec3.atBottomCenterOf(start.east(distance));
				world.getServer().runOnServer(server -> dog.teleportTo(target.x, target.y, target.z));
				boolean reached = false;
				for (int ticks = 0; ticks < 50; ticks += 2) {
					context.waitTicks(2);
					Vec3 player = context.computeOnClient(client -> client.player.position());
					double gap = player.distanceTo(target);
					widestGap = Math.max(widestGap, gap);
					if (gap <= 3.5) {
						reached = true;
						break;
					}
				}
				if (!reached) throw new AssertionError("Moving UUID did not regain the follow radius at " + target
						+ ": " + call("/path_status"));
			}
		} finally {
			var stopped = call("/follow_stop");
			requireState(stopped, "idle", "cancelled");
			if (stopped.get("inputsHeld").getAsBoolean()) throw new AssertionError("Follow left movement held");
		}
		if (widestGap > 6.0) throw new AssertionError("Mushroom got more than six blocks ahead: " + widestGap);
		System.out.println("Expedition Baritone follow smoke passed | packed ice | moving Mushroom UUID | widest gap "
				+ widestGap + " | movement released");
	}

	private void runRouteAndQuarry(TestSingleplayerContext world, String headingMode) {
		BlockPos start = context.computeOnClient(client -> client.player.blockPosition());
		BlockPos distant = start.east(40);
		var stale = moveTo(distant, 140);
		stale.addProperty("expectedSave", "Codex Different Save");
		post("/path_to", stale, 500);
		requireState(call("/path_status"), "idle", "no_request");

		requireState(post("/path_to", moveTo(distant, 140), 200), "pathing", "accepted");
		context.waitTicks(2);
		requireState(call("/path_cancel"), "idle", "cancelled");
		requireState(call("/path_status"), "idle", "cancelled");

		requireState(post("/path_to", moveTo(distant, 1), 200), "pathing", "accepted");
		JsonObject expiration = awaitTerminal(30);
		requireState(expiration, "failed", "tick_timeout");
		if (expiration.get("ticks").getAsInt() != 1) throw new AssertionError(expiration);

		HeadingSamples heading = headingMode == null ? null : new HeadingSamples();
		if (heading != null) {
			// Match both arms at a south-facing start before asking Baritone to travel east.
			context.runOnClient(client -> client.player.setYRot(0F));
			heading.sample(currentLook());
		}
		BlockPos routeStart = context.computeOnClient(client -> client.player.blockPosition());
		BlockPos goal = routeStart.east(8);
		requireState(post("/path_to", moveTo(goal, 180), 200), "pathing", "accepted");
		JsonObject arrived = awaitTerminal(200, heading == null ? null : () -> heading.sample(currentLook()));
		requireState(arrived, "arrived", "goal_reached");
		if (!arrived.getAsJsonObject("pos").equals(jsonPosition(goal))) {
			throw new AssertionError("Bridge reported arrival outside the requested block: " + arrived);
		}
		System.out.println("Expedition Baritone walked to " + goal + " in " + arrived.get("ticks") + " ticks");

		var ownerId = context.computeOnClient(client -> client.player.getUUID());
		BlockPos ore = goal.east(3);
		world.getServer().runOnServer(server -> {
			var owner = server.getPlayerList().getPlayer(ownerId);
			owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
			owner.level().setBlockAndUpdate(ore, Blocks.DIAMOND_ORE.defaultBlockState());
		});
		context.waitTicks(5);
		var mine = payload();
		var blocks = new JsonArray();
		blocks.add("minecraft:diamond_ore");
		mine.add("blocks", blocks);
		mine.addProperty("count", 1);
		mine.addProperty("maxTicks", 300);
		requireState(post("/mine", mine, 200), "pathing", "accepted");
		JsonObject miningResult = awaitTerminal(320);
		if (!"arrived".equals(miningResult.get("state").getAsString())) {
			String quarry = world.getServer().computeOnServer(server -> {
				var owner = server.getPlayerList().getPlayer(ownerId);
				var drops = owner.level().getEntitiesOfClass(ItemEntity.class, owner.getBoundingBox().inflate(8));
				return owner.level().getBlockState(ore) + ", nearby drops "
						+ drops.stream().map(ItemEntity::getItem).toList() + ", held " + owner.getMainHandItem();
			});
			throw new AssertionError("Native quarry at " + ore + " ended with " + miningResult + "; " + quarry);
		}
		requireState(miningResult, "arrived", "goal_reached");
		if (!context.computeOnClient(client -> client.player.getInventory().getNonEquipmentItems().stream()
				.anyMatch(stack -> stack.is(Items.DIAMOND)))) {
			throw new AssertionError("The quarry did not yield a diamond to the native inventory");
		}
		verifyBreakableShortcut(world, ownerId, goal.east(18));
		System.out.println("Expedition Baritone bridge | wrong save rejected | cancel and deadline | path arrived | mined diamond");
		if (heading != null) {
			var result = new JsonObject();
			result.addProperty("mode", headingMode);
			boolean freeLook = context.computeOnClient(client -> ExpeditionBaritoneClientGameTest.freeLook());
			result.addProperty("freeLook", freeLook);
			double cameraGap = median(heading.cameraGaps);
			if ("default".equals(headingMode) && (!freeLook || cameraGap > 15)) {
				throw new AssertionError("Expected visible pathing and restoration of the preceding free-look setting");
			}
			result.add("start", jsonPosition(routeStart));
			result.add("goal", jsonPosition(goal));
			result.add("ore", jsonPosition(ore));
			result.addProperty("samples", heading.cameraGaps.size());
			result.addProperty("medianViewGapDegrees", cameraGap);
			result.addProperty("medianBodyGapDegrees", median(heading.bodyGaps));
			result.addProperty("pathTicks", arrived.get("ticks").getAsInt());
			result.addProperty("mineTicks", miningResult.get("ticks").getAsInt());
			System.out.println("Expedition Baritone heading probe " + result);
		}
	}

	private void verifyBreakableShortcut(TestSingleplayerContext world, UUID ownerId, BlockPos start) {
		BlockPos goal = start.east(6);
		BlockPos branch = start.east(3);
		world.getServer().runOnServer(server -> {
			var owner = server.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			// The open corridor has a short direct route and a longer wraparound.
			// Bedrock bounds both routes, leaving the log as the only breakable obstruction.
			for (int x = -1; x <= 7; x++) {
				for (int z = -8; z <= 1; z++) {
					boolean detour = z >= -7 && z <= 0 && (x == 0 || x == 6);
					boolean connector = x >= 0 && x <= 6 && (z == -7 || z == 0);
					var corridor = detour || connector ? Blocks.AIR : Blocks.BEDROCK;
					level.setBlockAndUpdate(start.offset(x, -1, z), Blocks.BEDROCK.defaultBlockState());
					level.setBlockAndUpdate(start.offset(x, 0, z), corridor.defaultBlockState());
					level.setBlockAndUpdate(start.offset(x, 1, z), corridor.defaultBlockState());
					level.setBlockAndUpdate(start.offset(x, 2, z), Blocks.BEDROCK.defaultBlockState());
				}
			}
			level.setBlockAndUpdate(branch, Blocks.OAK_LOG.defaultBlockState());
			level.setBlockAndUpdate(branch.above(), Blocks.OAK_LOG.defaultBlockState());
			owner.getInventory().setItem(0, new ItemStack(Items.DIAMOND_AXE));
			owner.getInventory().setSelectedSlot(0);
			owner.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5);
		});
		context.waitTicks(10);
		JsonObject detour = shortcutPath(goal, false);
		boolean retained = world.getServer().computeOnServer(server -> {
			var level = server.getPlayerList().getPlayer(ownerId).level();
			return level.getBlockState(branch).is(Blocks.OAK_LOG)
					&& level.getBlockState(branch.above()).is(Blocks.OAK_LOG);
		});
		if (!retained) throw new AssertionError("The no-break path changed the log wall: " + detour);

		world.getServer().runOnServer(server -> server.getPlayerList().getPlayer(ownerId)
				.teleportTo(start.getX() + 0.5, start.getY(), start.getZ() + 0.5));
		context.waitTicks(10);
		JsonObject shortcut = shortcutPath(goal, true);
		boolean cleared = world.getServer().computeOnServer(server -> {
			var level = server.getPlayerList().getPlayer(ownerId).level();
			return level.getBlockState(branch).isAir() && level.getBlockState(branch.above()).isAir();
		});
		if (!cleared) throw new AssertionError("The break-enabled path missed the cheaper log shortcut: " + shortcut);
		System.out.println("Expedition Baritone log shortcut | no break ticks " + detour.get("ticks")
				+ " | break-enabled ticks " + shortcut.get("ticks") + " | both arrivals released input");
	}

	private JsonObject shortcutPath(BlockPos goal, boolean allowBreak) {
		var request = moveTo(goal, 280);
		request.addProperty("allowBreak", allowBreak);
		requireState(post("/path_to", request, 200), "pathing", "accepted");
		JsonObject terminal = awaitTerminal(300);
		requireState(terminal, "arrived", "goal_reached");
		if (!terminal.getAsJsonObject("pos").equals(jsonPosition(goal))) {
			throw new AssertionError("The shortcut trial did not reach the matched goal: " + terminal);
		}
		return terminal;
	}

	private JsonObject awaitTerminal(int ticks) {
		return awaitTerminal(ticks, null);
	}

	private JsonObject awaitTerminal(int ticks, Runnable observe) {
		for (int waited = 0; waited < ticks; waited += 4) {
			JsonObject current = call("/path_status");
			if (!"pathing".equals(current.get("state").getAsString())) return current;
			if (observe != null) observe.run();
			context.waitTicks(4);
		}
		throw new AssertionError("Path bridge produced no terminal result");
	}

	private LookSample currentLook() {
		return context.computeOnClient(client -> new LookSample(client.player.position(), client.player.getYRot(),
				client.player.yBodyRot));
	}

	private static double median(List<Double> gaps) {
		double[] sorted = gaps.stream().mapToDouble(Double::doubleValue).sorted().toArray();
		if (sorted.length < 3) throw new AssertionError("Baritone heading probe recorded fewer than three movement samples");
		return (sorted[(sorted.length - 1) / 2] + sorted[sorted.length / 2]) / 2;
	}

	private record LookSample(Vec3 position, float yaw, float bodyYaw) {}

	private static final class HeadingSamples {
		private final List<Double> cameraGaps = new ArrayList<>();
		private final List<Double> bodyGaps = new ArrayList<>();
		private LookSample previous;

		void sample(LookSample current) {
			LookSample prior = previous;
			previous = current;
			if (prior == null) return;
			Vec3 delta = current.position().subtract(prior.position());
			if (delta.horizontalDistance() < 0.5) return;
			double travelYaw = Math.toDegrees(Math.atan2(-delta.x, delta.z));
			cameraGaps.add(Math.abs(Mth.wrapDegrees(current.yaw() - travelYaw)));
			bodyGaps.add(Math.abs(Mth.wrapDegrees(current.bodyYaw() - travelYaw)));
		}
	}

	private static void requireState(JsonObject response, String state, String reason) {
		if (!state.equals(response.get("state").getAsString()) || !reason.equals(response.get("reason").getAsString())) {
			throw new AssertionError("Expected " + state + "/" + reason + " but got " + response);
		}
		if (!"pathing".equals(state) && response.get("inputsHeld").getAsBoolean()) {
			throw new AssertionError("Terminal path result still held inputs: " + response);
		}
	}

	private JsonObject call(String path) {
		return post(path, payload(), 200);
	}

	private JsonObject post(String path, JsonObject body, int status) {
		try {
			var request = HttpRequest.newBuilder(URI.create(base + path)).timeout(Duration.ofSeconds(5))
					.header("Content-Type", "application/json")
					.POST(HttpRequest.BodyPublishers.ofString(body.toString())).build();
			var response = http.sendAsync(request, HttpResponse.BodyHandlers.ofString());
			// Fabric advances the integrated client and server only when the fixture yields.
			while (!response.isDone()) context.waitTick();
			var result = response.join();
			if (result.statusCode() != status) {
				throw new AssertionError(path + " returned " + result.statusCode() + ": " + result.body());
			}
			return JsonParser.parseString(result.body()).getAsJsonObject();
		} catch (CompletionException error) {
			if (error.getCause() instanceof IOException transport) throw new UncheckedIOException(path, transport);
			throw error;
		}
	}

	private static JsonObject moveTo(BlockPos target, int ticks) {
		var body = payload();
		body.add("pos", jsonPosition(target));
		body.addProperty("maxTicks", ticks);
		return body;
	}

	private static JsonObject payload() {
		var result = new JsonObject();
		result.addProperty("expectedSave", SAVE_NAME);
		return result;
	}

	private static JsonObject jsonPosition(BlockPos position) {
		var result = new JsonObject();
		result.addProperty("x", position.getX());
		result.addProperty("y", position.getY());
		result.addProperty("z", position.getZ());
		return result;
	}
}

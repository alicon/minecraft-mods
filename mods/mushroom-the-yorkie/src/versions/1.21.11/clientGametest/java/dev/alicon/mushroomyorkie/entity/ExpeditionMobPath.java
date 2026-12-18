package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.monster.zombie.Zombie;
import net.minecraft.world.level.PathNavigationRegion;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.FenceGateBlock;
import net.minecraft.world.level.block.TrapDoorBlock;
import net.minecraft.world.level.block.state.properties.BlockStateProperties;
import net.minecraft.world.level.pathfinder.PathFinder;
import net.minecraft.world.level.pathfinder.WalkNodeEvaluator;

/** Run-local read-only action. The navigation proxy is never added to the world. */
record ExpeditionMobPath(UUID owner, Path directory) {
	private static final Map<MinecraftServer, ExpeditionMobPath> ACTIVE = new HashMap<>();

	static {
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			var sense = ACTIVE.get(server);
			if (sense != null && server.getTickCount() % 2 == 0) sense.poll(server);
		});
		ServerLifecycleEvents.SERVER_STOPPED.register(ACTIVE::remove);
	}

	static void install(TestServerContext server, UUID owner, Path directory) {
		server.runOnServer(s -> ACTIVE.put(s, new ExpeditionMobPath(owner, directory)));
	}

	private void poll(MinecraftServer server) {
		Path request = directory.resolve("mob-path.request");
		if (!Files.exists(request)) return;
		try {
			var input = JsonParser.parseString(Files.readString(request)).getAsJsonObject();
			Files.delete(request);
			var player = server.getPlayerList().getPlayer(owner);
			if (player == null || !player.isAlive() || !player.onGround()) return;
			var to = input.getAsJsonArray("to");
			var goal = new BlockPos(to.get(0).getAsInt(), to.get(1).getAsInt(), to.get(2).getAsInt());
			int range = Math.clamp(input.get("range").getAsInt(), 1, 48);
			var reply = search(player, goal, range);
			reply.addProperty("id", input.get("id").getAsString());
			Path temp = directory.resolve("mob-path.tmp");
			Files.writeString(temp, reply.toString());
			Files.move(temp, directory.resolve("mob-path.json"), StandardCopyOption.REPLACE_EXISTING,
					StandardCopyOption.ATOMIC_MOVE);
		} catch (IOException | RuntimeException failure) {
			System.err.println("mob_path unavailable: " + failure);
		}
	}

	static JsonObject search(ServerPlayer player, BlockPos goal, int range) {
		var level = player.level();
		var start = player.blockPosition();
		var result = new JsonObject();
		var nodes = new JsonArray();
		result.add("nodes", nodes);
		if (!start.closerThan(goal, range + 1) || !level.hasChunkAt(goal)) return result;
		var proxy = new Zombie(level);
		proxy.setPos(player.position());
		proxy.setOnGround(true);
		var evaluator = new WalkNodeEvaluator();
		evaluator.setCanPassDoors(true);
		evaluator.setCanOpenDoors(true);
		int r = range + 2;
		var region = new PathNavigationRegion(level, start.offset(-r, -r, -r), start.offset(r, r, r));
		var path = new PathFinder(evaluator, 2048).findPath(region, proxy, Set.of(goal), range, 0, 1);
		boolean reached = path != null && path.canReach();
		if (path != null) {
			for (int i = 0; i < path.getNodeCount(); i++) {
				var node = path.getNode(i);
				var pos = node.asBlockPos();
				if (!level.hasChunkAt(pos)) {
					reached = false;
					break;
				}
				var tile = new JsonObject();
				var xyz = new JsonArray();
				xyz.add(pos.getX());
				xyz.add(pos.getY());
				xyz.add(pos.getZ());
				tile.add("pos", xyz);
				tile.addProperty("type", node.type.name());
				var state = level.getBlockState(pos);
				String passage = switch (state.getBlock()) {
					case DoorBlock door -> door.type().canOpenByHand() ? "door" : "iron";
					case FenceGateBlock gate -> "gate";
					case TrapDoorBlock trapdoor -> "trapdoor";
					default -> null;
				};
				if (passage != null) {
					tile.addProperty("passage", passage);
					tile.addProperty("open", state.getValue(BlockStateProperties.OPEN));
				}
				if (node.costMalus > 0 || !state.getFluidState().isEmpty()
						|| level.getBlockState(pos.below()).getCollisionShape(level, pos.below()).isEmpty()) {
					tile.addProperty("unsafe", true);
				}
				nodes.add(tile);
			}
		}
		result.addProperty("reached", reached);
		result.addProperty("partial", !reached && nodes.size() > 1);
		return result;
	}
}

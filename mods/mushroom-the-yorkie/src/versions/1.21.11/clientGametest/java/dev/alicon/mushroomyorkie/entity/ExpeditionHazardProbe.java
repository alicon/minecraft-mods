package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;

/** Disposable basins for verifying tick-driven reflexes. */
final class ExpeditionHazardProbe {
	private ExpeditionHazardProbe() {}

	static void run(ClientGameTestContext context, Path status) {
		try (var world = context.worldBuilder().adjustSettings(settings -> {
			settings.setDifficulty(Difficulty.NORMAL);
			settings.setAllowCommands(false);
		}).create()) {
			world.getClientWorld().waitForChunksRender();
			var server = world.getServer();
			var ownerId = context.computeOnClient(client -> client.player.getUUID());
			var origin = server.computeOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				return owner.blockPosition().atY(170);
			});
			if ("cover".equals(System.getenv("MUSHROOM_EXPEDITION_HAZARD_PROBE"))) {
				probeCover(context, server, ownerId, origin, status);
				return;
			}
			if ("escape".equals(System.getenv("MUSHROOM_EXPEDITION_HAZARD_PROBE"))) {
				probeEscape(context, server, ownerId, origin, status);
				return;
			}
			server.runOnServer(mc -> {
				var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
				basin(owner, origin, Blocks.WATER, 6);
				basin(owner, origin.east(7), Blocks.AIR, 1);
				basin(owner, origin.east(14), Blocks.AIR, 1);
				teleport(owner, origin);
				owner.setAirSupply(195);
			});
			context.waitFor(client -> client.player.isUnderWater() && client.player.getAirSupply() < 200);
			float health = context.computeOnClient(client -> client.player.getHealth());
			context.waitFor(client -> client.player.getY() >= origin.getY() + 2);
			if (context.computeOnClient(client -> client.player.getAirSupply()) <= 120) {
				throw new AssertionError("The reflex waited for the old 120-air threshold before ascending");
			}
			context.waitFor(client -> !client.player.isUnderWater() && client.player.getAirSupply() >= 260
					&& client.player.getY() >= origin.getY() + 4);
			if (context.computeOnClient(client -> client.player.getHealth()) != health) {
				throw new AssertionError("The owner took damage before surfacing");
			}
			System.out.println("Native hazard reflex | surfaced from six blocks without drowning");

			if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_CEILING_PROBE"))) {
				probeCeiling(context, server, ownerId, origin.west(7), status.resolveSibling("native-reflexes.jsonl"));
			}

			startHazard(server, ownerId, origin.east(7), Blocks.LAVA);
			context.waitFor(client -> client.player.isInLava());
			context.waitFor(client -> !client.player.isInLava()
					&& !client.player.blockPosition().equals(origin.east(7)));
			System.out.println("Native hazard reflex | jumped out of lava");

			startHazard(server, ownerId, origin.east(14), Blocks.FIRE);
			context.waitFor(client -> client.player.isOnFire());
			context.waitFor(client -> client.player.isInWater() && !client.player.isOnFire());
			System.out.println("Native hazard reflex | stepped out of fire into water");
			if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_AMYGDALA_PROBE"))) {
				probePressure(context, server, ownerId, origin.east(21), status.resolveSibling("native-reflexes.jsonl"));
			}
			Files.writeString(status, "finished");
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	private static void probeCeiling(ClientGameTestContext context, TestServerContext server,
			UUID ownerId, BlockPos chamber, Path trace) throws IOException {
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			basin(owner, chamber, Blocks.WATER, 3);
			for (var block : BlockPos.betweenClosed(chamber.offset(-2, 3, -2), chamber.offset(2, 3, 2))) {
				owner.level().setBlockAndUpdate(block, Blocks.DIRT.defaultBlockState());
			}
			owner.setHealth(owner.getMaxHealth());
			owner.getInventory().setSelectedSlot(0);
			owner.getInventory().setItem(1, new ItemStack(Items.IRON_SHOVEL));
			owner.setItemInHand(InteractionHand.MAIN_HAND, ItemStack.EMPTY);
			teleport(owner, chamber);
			owner.setAirSupply(145);
		});
		context.waitFor(client -> client.player.isUnderWater() && client.player.getAirSupply() <= 145);
		try {
			context.waitFor(client -> !client.player.isUnderWater(), 145);
			context.waitFor(client -> client.player.getAirSupply() > 145, 80);
		} catch (AssertionError timeout) {
			String diver = context.computeOnClient(client -> {
				var player = client.player;
				return "Y=" + player.getY() + ", air=" + player.getAirSupply()
						+ ", health=" + player.getHealth() + ", item=" + player.getMainHandItem();
			});
			throw new AssertionError("Ceiling escape timed out at " + diver
					+ ", ceiling opened=" + ceilingOpened(server, ownerId, chamber), timeout);
		}
		if (context.computeOnClient(client -> client.player.getHealth() < client.player.getMaxHealth())) {
			throw new AssertionError("The submerged owner took damage before escaping the ceiling");
		}
		boolean triedAnotherDirection = false;
		boolean openedOverhead = false;
		for (String line : Files.readAllLines(trace)) {
			var row = JsonParser.parseString(line).getAsJsonObject();
			if (!"brainstem".equals(row.get("by").getAsString())) continue;
			String action = row.get("action").getAsString();
			if ("try-swim-direction".equals(action) && row.has("felt")) triedAnotherDirection = true;
			if ("break-overhead".equals(action) && triedAnotherDirection) openedOverhead = true;
		}
		if (!triedAnotherDirection || !openedOverhead || !ceilingOpened(server, ownerId, chamber)) {
			throw new AssertionError("Expected a felt stall, a side attempt, and an opening in the ceiling");
		}
		System.out.println("Native hazard reflex | escaped a submerged ceiling without drowning damage");
	}

	private static boolean ceilingOpened(TestServerContext server, UUID ownerId, BlockPos chamber) {
		return server.computeOnServer(mc -> {
			var level = mc.getPlayerList().getPlayer(ownerId).level();
			for (var block : BlockPos.betweenClosed(chamber.offset(-2, 3, -2), chamber.offset(2, 3, 2))) {
				if (!level.getBlockState(block).is(Blocks.DIRT)) return true;
			}
			return false;
		});
	}

	// tz2kvy: the same nearby creeper should trigger flight only after the wall comes down.
	private static void probeCover(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			BlockPos origin, Path status) throws IOException {
		var wall = origin.south();
		int id = server.computeOnServer(mc -> {
			var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
			var level = owner.level();
			for (int z = -10; z <= 5; z += 5) basin(owner, origin.south(z), Blocks.AIR, 1);
			level.setBlockAndUpdate(wall, Blocks.STONE.defaultBlockState());
			level.setBlockAndUpdate(wall.above(), Blocks.STONE.defaultBlockState());
			teleport(owner, origin);
			var creeper = Objects.requireNonNull(EntityType.CREEPER.create(level, EntitySpawnReason.TRIGGERED));
			creeper.setNoAi(true);
			creeper.setPos(origin.getX() + 0.5, origin.getY(), origin.getZ() + 3.5);
			if (!level.addFreshEntity(creeper)) throw new AssertionError("Missing creeper");
			return creeper.getId();
		});
		context.waitFor(client -> client.player.onGround() && client.level.getEntity(id) != null);
		Files.writeString(status, "ready");
		context.waitTicks(30);
		context.takeScreenshot("expedition-survival-cover");
		if (!context.computeOnClient(client -> client.player.blockPosition().equals(origin)
				&& !client.player.hasLineOfSight(client.level.getEntity(id)))) {
			throw new AssertionError("Fled a silent creeper behind stone");
		}
		server.runOnServer(mc -> {
			var level = mc.getPlayerList().getPlayer(ownerId).level();
			level.setBlockAndUpdate(wall, Blocks.AIR.defaultBlockState());
			level.setBlockAndUpdate(wall.above(), Blocks.AIR.defaultBlockState());
		});
		context.waitTicks(20);
		context.takeScreenshot("expedition-survival-cover-open");
		if (!context.computeOnClient(client -> client.player.getZ() < origin.getZ() - 1)) {
			throw new AssertionError("Did not retreat from the exposed creeper");
		}
		Files.writeString(status.resolveSibling("cover-retreat"), "verified");
		for (int tick = 0; tick < 100; tick++) {
			if ("finished".equals(Files.readString(status))) {
				System.out.println("Expedition native cover passed: stayed behind stone and fled after it opened");
				return;
			}
			context.waitTicks(1);
		}
		throw new AssertionError("The controller did not see the retreat");
	}

	// gWWcHi: an unrelated nearby mob must not cancel a committed escape from magic damage.
	private static void probeEscape(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			BlockPos origin, Path status) throws IOException {
		server.runOnServer(mc -> basin(mc.getPlayerList().getPlayer(ownerId), origin.south(5), Blocks.AIR, 1));
		int threat = prepareThreat(server, ownerId, origin, 2);
		context.waitFor(client -> client.player.onGround() && client.level.getEntity(threat) != null);
		Files.writeString(status, "ready");
		context.waitFor(client -> client.player.getZ() > origin.getZ() + 1.5);
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			if (!owner.hurtServer(owner.level(), owner.level().damageSources().magic(), 4)) {
				throw new AssertionError("No magic damage during the escape");
			}
		});
		for (int tick = 0; tick < 100; tick++) {
			if ("finished".equals(Files.readString(status))) {
				var finish = server.computeOnServer(mc -> mc.getPlayerList().getPlayer(ownerId).position());
				if (finish.z < origin.getZ() + 5) throw new AssertionError("Escape stopped at " + finish);
				context.takeScreenshot("expedition-survival-pressure-escape");
				System.out.println("Expedition native pressure passed: finished the escape at " + finish);
				return;
			}
			context.waitTicks(1);
		}
		throw new AssertionError("The controller could not finish escaping");
	}

	private static void probePressure(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			BlockPos center, Path trace) throws IOException {
		var weakThreat = prepareThreat(server, ownerId, center, 3);
		context.waitTicks(10);
		server.runOnServer(mc -> mc.getPlayerList().getPlayer(ownerId).setHealth(5));
		context.waitFor(client -> client.player.getHealth() <= 5 && client.player.getX() < center.getX(), 40);
		verifyReflex(trace, "flight", weakThreat);
		System.out.println("Native combat pressure reflex | fled a close threat at low health");
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			owner.level().getEntity(weakThreat).discard();
			owner.setHealth(20);
		});
		context.waitTicks(65);
		BlockPos next = center.east(7);
		var threat = prepareThreat(server, ownerId, next, 2);
		context.waitFor(client -> client.level.getEntity(threat) instanceof LivingEntity enemy
				&& client.player.isWithinEntityInteractionRange(enemy, 0) && client.player.hasLineOfSight(enemy), 60);
		server.runOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			var enemy = (LivingEntity) owner.level().getEntity(threat);
			enemy.setHealth(enemy.getMaxHealth());
			enemy.invulnerableTime = 0;
			owner.setHealth(16);
		});
		context.waitTicks(30);
		verifyReflex(trace, "fight", threat);
		if (!server.computeOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			var enemy = owner.level().getEntity(threat);
			return enemy instanceof LivingEntity living && living.getHealth() < living.getMaxHealth();
		})) throw new AssertionError("The native fight did not damage the reachable threat");
		System.out.println("Native combat pressure reflex | fought a reachable threat while healthy");
	}

	private static void verifyReflex(Path trace, String response, int target) throws IOException {
		for (String line : Files.readAllLines(trace)) {
			var row = JsonParser.parseString(line).getAsJsonObject();
			if ("amygdala".equals(row.get("by").getAsString())
					&& response.equals(row.get("action").getAsString()) && row.get("target").getAsInt() == target) return;
		}
		throw new AssertionError("The native amygdala did not record " + response + " for the test threat");
	}

	private static int prepareThreat(TestServerContext server, UUID ownerId, BlockPos center, int distance) {
		return server.computeOnServer(mc -> {
			var owner = mc.getPlayerList().getPlayer(ownerId);
			basin(owner, center, Blocks.AIR, 1);
			for (int x = 3; x <= distance; x++) {
				owner.level().setBlockAndUpdate(center.east(x).below(), Blocks.STONE.defaultBlockState());
			}
			owner.clearFire();
			owner.level().setDayTime(18_000);
			owner.getFoodData().setFoodLevel(16);
			teleport(owner, center);
			var threat = Objects.requireNonNull(EntityType.ZOMBIE.create(owner.level(), EntitySpawnReason.TRIGGERED));
			threat.setNoAi(true);
			threat.setPos(center.getX() + distance + 0.5, center.getY(), center.getZ() + 0.5);
			owner.level().addFreshEntity(threat);
			return threat.getId();
		});
	}

	private static void startHazard(TestServerContext server, UUID ownerId, BlockPos target, Block hazard) {
		server.runOnServer(mc -> {
			var owner = Objects.requireNonNull(mc.getPlayerList().getPlayer(ownerId));
			owner.clearFire();
			owner.level().setBlockAndUpdate(target, hazard.defaultBlockState());
			if (hazard == Blocks.FIRE) owner.level().setBlockAndUpdate(target.east(), Blocks.WATER.defaultBlockState());
			teleport(owner, target);
		});
	}

	private static void teleport(ServerPlayer owner, BlockPos target) {
		owner.teleportTo(owner.level(), target.getX() + 0.5, target.getY(), target.getZ() + 0.5,
				Set.of(), 0, 0, false);
	}

	private static void basin(ServerPlayer owner, BlockPos center, Block hazard, int depth) {
		var level = owner.level();
		for (var pos : BlockPos.betweenClosed(center.offset(-2, -1, -2), center.offset(2, depth + 2, 2))) {
			boolean bottom = pos.getY() == center.getY() - 1;
			boolean fill = pos.getY() < center.getY() + depth
					&& Math.abs(pos.getX() - center.getX()) <= (depth > 1 ? 1 : 0)
					&& Math.abs(pos.getZ() - center.getZ()) <= (depth > 1 ? 1 : 0);
			boolean wall = depth > 1 && pos.getY() < center.getY() + depth && !fill;
			level.setBlockAndUpdate(pos, (bottom || wall ? Blocks.STONE : fill ? hazard : Blocks.AIR).defaultBlockState());
		}
	}
}

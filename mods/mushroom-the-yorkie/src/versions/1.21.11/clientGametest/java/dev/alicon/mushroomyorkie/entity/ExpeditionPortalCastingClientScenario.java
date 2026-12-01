package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;

final class ExpeditionPortalCastingClientScenario {
	private static final List<BlockPos> FRAME = List.of(
			new BlockPos(0, 0, 0), new BlockPos(0, 0, 1),
			new BlockPos(0, 1, -1), new BlockPos(0, 1, 2),
			new BlockPos(0, 2, -1), new BlockPos(0, 2, 2),
			new BlockPos(0, 3, -1), new BlockPos(0, 3, 2),
			new BlockPos(0, 4, 0), new BlockPos(0, 4, 1));

	private ExpeditionPortalCastingClientScenario() {
	}

	static void run(ClientGameTestContext ctx, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var base = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			owner.getInventory().add(new ItemStack(Items.WATER_BUCKET));
			owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.FLINT_AND_STEEL));
			return owner.blockPosition().above(16).immutable();
		});
		Set<BlockPos> cast = new HashSet<>();
		Set<BlockPos> temporary = new HashSet<>();
		for (int index = 0; index < FRAME.size(); index++) {
			var target = base.offset(FRAME.get(index));
			var mold = target.west(2);
			var stance = mold.north().above();
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				clearForm(level, temporary, cast);
				for (var floor : BlockPos.betweenClosed(mold.offset(-2, -1, -3), mold.offset(6, -1, 3))) {
					addForm(level, floor, temporary, cast);
				}
				for (var pos : BlockPos.betweenClosed(mold.offset(-2, 0, -3), mold.offset(6, 0, 3))) {
					int x = pos.getX() - mold.getX();
					if (pos.getZ() != mold.getZ() || (x != 0 && x != 2 && x != 4)) {
						addForm(level, pos, temporary, cast);
					}
				}
				level.setBlockAndUpdate(mold.east(4), Blocks.LAVA.defaultBlockState());
				temporary.add(mold.east(4));
				temporary.add(mold);
				temporary.add(target);
				owner.teleportTo(stance.getX() + 0.5, stance.getY(), stance.getZ() + 0.5);
			});
			ctx.waitFor(client -> client.player.blockPosition().equals(stance));
			Files.writeString(status.resolveSibling("casting-cell-" + index), line(mold));
			if (index == 0) Files.writeString(status, "ready");
			await(ctx, status, "cast-confirmed-" + index, 1200);
			server.runOnServer(minecraft -> {
				var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
				var level = minecraft.overworld();
				if (!level.getBlockState(target).is(Blocks.OBSIDIAN)
						|| level.getBlockState(mold.east(4)).is(Blocks.LAVA)
						|| owner.getInventory().countItem(Items.WATER_BUCKET) != 1
						|| owner.getInventory().countItem(Items.LAVA_BUCKET) != 0
						|| owner.getHealth() != owner.getMaxHealth() || owner.isCreative()) {
					throw new AssertionError("Expected an obsidian block cast from the reserved source and reuse of the single bucket");
				}
			});
			cast.add(target);
		}
		var opening = base.above();
		var approach = opening.west(3);
		var dogId = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			clearForm(level, temporary, cast);
			for (var support : BlockPos.betweenClosed(base.offset(-5, 0, -2), base.offset(3, 0, 3))) {
				if (!cast.contains(support)) level.setBlockAndUpdate(support, Blocks.STONE.defaultBlockState());
			}
			for (var pos : BlockPos.betweenClosed(opening.offset(-4, 0, 0), opening.offset(0, 2, 1))) {
				if (!cast.contains(pos)) level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			owner.teleportTo(approach.getX() + 0.5, approach.getY(), approach.getZ() + 0.5);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(approach.getX() + 0.5, approach.getY(), approach.getZ() + 1.5);
			level.addFreshEntity(dog);
			return dog.getUUID();
		});
		ctx.waitFor(client -> client.player.blockPosition().equals(approach));
		Files.writeString(status.resolveSibling("casting-companion"), dogId.toString());
		Files.writeString(status.resolveSibling("casting-final-opening"), line(opening));
		await(ctx, status, "cast-frame-lit", 600);
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			if (cast.size() != FRAME.size() || !cast.stream().allMatch(pos -> level.getBlockState(pos).is(Blocks.OBSIDIAN))
					|| !level.getBlockState(opening).is(Blocks.NETHER_PORTAL)) {
				throw new AssertionError("Expected the full native cast frame and its lit portal");
			}
		});
		ctx.takeScreenshot("expedition-survival-cast-portal-lit");
		Files.writeString(status.resolveSibling("cast-approved-crossing"), "true");
		await(ctx, status, "finished", 1000);
		server.runOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			if (!owner.level().dimension().equals(Level.NETHER) || !owner.isAlive() || owner.isCreative()
					|| owner.getInventory().countItem(Items.WATER_BUCKET) != 1
					|| !(owner.level().getEntity(dogId) instanceof MushroomYorkieEntity dog)
					|| !dog.isAlive() || !dog.belongsTo(owner)) {
				throw new AssertionError("Expected the Survival player, bucket and original living dog in the Nether");
			}
		});
		ctx.takeScreenshot("expedition-survival-cast-portal-nether");
		System.out.println("Native ten-block single-bucket frame and paired Nether crossing passed");
	}

	private static void addForm(ServerLevel level, BlockPos pos, Set<BlockPos> temporary, Set<BlockPos> cast) {
		if (cast.contains(pos)) return;
		level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
		temporary.add(pos.immutable());
	}

	private static void clearForm(ServerLevel level, Set<BlockPos> temporary, Set<BlockPos> cast) {
		for (var pos : temporary) {
			if (!cast.contains(pos)) level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		temporary.clear();
	}

	private static void await(ClientGameTestContext ctx, Path status, String wanted, int limit) throws IOException {
		for (int ticks = 0; ticks < limit; ticks += 4) {
			String result = Files.readString(status);
			if (wanted.equals(result)) return;
			if ("failed".equals(result)) break;
			ctx.waitTicks(4);
		}
		ctx.takeScreenshot("expedition-survival-cast-portal-failure");
		throw new AssertionError("Native casting controller did not reach " + wanted);
	}

	private static String line(BlockPos pos) {
		return pos.getX() + "," + pos.getY() + "," + pos.getZ();
	}
}

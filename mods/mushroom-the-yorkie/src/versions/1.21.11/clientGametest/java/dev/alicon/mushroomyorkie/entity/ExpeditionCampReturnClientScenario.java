package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.entity.ChestBlockEntity;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCampReturnClientScenario {
	private ExpeditionCampReturnClientScenario() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var bed = owner.blockPosition().above(16);
			for (BlockPos pos : BlockPos.betweenClosed(bed.offset(-5, -1, -4), bed.offset(20, -1, 4))) {
				level.setBlockAndUpdate(pos, Blocks.STONE.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(bed.offset(-5, 0, -4), bed.offset(20, 3, 4))) {
				level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
			}
			var state = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.WEST);
			level.setBlockAndUpdate(bed, state.setValue(BedBlock.PART, BedPart.FOOT));
			level.setBlockAndUpdate(bed.west(), state.setValue(BedBlock.PART, BedPart.HEAD));
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(2_000);
			level.setBlockAndUpdate(bed.east(2).north(2), Blocks.CRAFTING_TABLE.defaultBlockState());
			level.setBlockAndUpdate(bed.east(2).south(2), Blocks.CHEST.defaultBlockState());
			owner.getInventory().add(new ItemStack(Items.STONE_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
			owner.getInventory().add(new ItemStack(Items.COOKED_BEEF, 3));
			var start = bed.east(10);
			var playerPos = Vec3.atBottomCenterOf(start);
			owner.teleportTo(playerPos.x, playerPos.y, playerPos.z);
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(Vec3.atBottomCenterOf(bed.east(14)));
			// Hold the dog where he fell behind until his owner actually comes back for him.
			dog.setNoAi(true);
			level.addFreshEntity(dog);
			return new Fixture(bed, start, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.start()) && client.player.onGround()
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		var bed = fixture.bed();
		Files.writeString(status.resolveSibling("camp-return-fixture"),
				"{\"dog\":\"%s\",\"bed\":[%d,%d,%d]}".formatted(fixture.dog(), bed.getX(), bed.getY(), bed.getZ()));
		Files.writeString(status, "ready");
		boolean arrivedAlone = false;
		boolean returnedForDog = false;
		try {
			for (int tick = 0; tick < 700; tick += 2) {
				boolean repairStarted = arrivedAlone;
				var progress = server.computeOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!(minecraft.overworld().getEntity(fixture.dog()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.isOwnedBy(owner)) {
						throw new AssertionError("The original camp-return dog is missing");
					}
					boolean atCamp = Vec3.atBottomCenterOf(bed).distanceTo(owner.position()) <= 4.5;
					if (repairStarted && dog.isNoAi() && owner.distanceTo(dog) <= 6) dog.setNoAi(false);
					return new Progress(atCamp && owner.distanceTo(dog) > 8, !dog.isNoAi(),
							atCamp && owner.isAlive() && owner.distanceTo(dog) <= 6
									&& Vec3.atBottomCenterOf(bed).distanceTo(dog.position()) <= 8);
				});
				arrivedAlone |= progress.separatedAtCamp();
				returnedForDog |= progress.rejoined();
				String result = ExpeditionClientLifecycle.fixtureStatus(context, status);
				if ("finished".equals(result)) {
					if (!arrivedAlone || !returnedForDog || !progress.togetherAtCamp()) {
						throw new AssertionError("Expected the player to arrive alone, go back for Mushroom, and return together");
					}
					if (!server.computeOnServer(minecraft -> {
						var owner = minecraft.getPlayerList().getPlayer(ownerId);
						var chest = minecraft.overworld().getBlockEntity(bed.east(2).south(2));
						return chest instanceof ChestBlockEntity cache && cache.countItem(Items.STONE_PICKAXE) == 1
								&& cache.countItem(Items.COOKED_BEEF) == 1
								&& owner.getInventory().countItem(Items.IRON_PICKAXE) == 1
								&& owner.getInventory().countItem(Items.COOKED_BEEF) == 2;
					})) {
						throw new AssertionError("The server did not verify spare gear and food in the camp chest");
					}
					context.takeScreenshot("expedition-survival-camp-return");
					System.out.printf("Expedition native camp return and reserve passed: original dog=%s owner=%s%n", fixture.dog(), ownerId);
					return;
				}
				if ("failed".equals(result)) break;
				context.waitTicks(2);
			}
			throw new AssertionError(arrivedAlone && !returnedForDog
					? "The player reached camp alone and did not go back for Mushroom"
					: "The native camp return did not finish");
		} catch (AssertionError failure) {
			context.takeScreenshot("expedition-survival-camp-return-failure");
			throw failure;
		}
	}

	private record Fixture(BlockPos bed, BlockPos start, UUID dog, int runtimeId) {
	}

	private record Progress(boolean separatedAtCamp, boolean rejoined, boolean togetherAtCamp) {
	}
}

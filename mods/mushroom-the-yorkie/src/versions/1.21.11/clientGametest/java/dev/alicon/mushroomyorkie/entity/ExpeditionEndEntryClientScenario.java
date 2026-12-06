package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.block.ModBlocks;
import dev.alicon.mushroomyorkie.item.ModItems;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.stats.Stats;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.EndPortalFrameBlock;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.minecraft.world.level.levelgen.structure.pieces.StructurePieceType;
import net.minecraft.world.level.levelgen.structure.structures.StrongholdStructure;
import net.minecraft.world.phys.Vec3;
import net.minecraft.world.phys.HitResult;

final class ExpeditionEndEntryClientScenario {
	private ExpeditionEndEntryClientScenario() {
	}

	static void preparePortalRing(ServerLevel level, BlockPos center, boolean lit) {
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-6, -2, -6), center.offset(6, -1, 6))) {
			level.setBlockAndUpdate(pos, Blocks.STONE_BRICKS.defaultBlockState());
		}
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-6, 0, -6), center.offset(6, 3, 6))) {
			level.setBlockAndUpdate(pos, Blocks.AIR.defaultBlockState());
		}
		for (BlockPos pos : BlockPos.betweenClosed(center.offset(-1, -1, -1), center.offset(1, -1, 1))) {
			level.setBlockAndUpdate(pos, Blocks.LAVA.defaultBlockState());
		}
		for (Direction side : Direction.Plane.HORIZONTAL) {
			for (int offset = -1; offset <= 1; offset++) {
				var pos = center.relative(side, 2).relative(side.getClockWise(), offset);
				boolean missing = !lit && offset == 0 && (side == Direction.SOUTH || side == Direction.EAST);
				level.setBlockAndUpdate(pos, Blocks.END_PORTAL_FRAME.defaultBlockState()
						.setValue(EndPortalFrameBlock.FACING, side.getOpposite())
						.setValue(EndPortalFrameBlock.HAS_EYE, !missing));
			}
		}
		if (lit) {
			for (var pos : BlockPos.betweenClosed(center.offset(-1, 0, -1), center.offset(1, 0, 1))) {
				level.setBlockAndUpdate(pos, Blocks.END_PORTAL.defaultBlockState());
			}
		}
	}

	static ExpeditionEndCrystalClientScenario.GeneratedCamp prepareEndCamp(MinecraftServer server, UUID ownerId,
			ExpeditionBenchmarkStart start) {
		var arena = ExpeditionEndCrystalClientScenario.prepareGeneratedCamp(server, ownerId, false, false, false);
		var owner = server.getPlayerList().getPlayer(ownerId);
		var end = owner.level();
		var dog = (MushroomYorkieEntity) end.getEntity(arena.dogId());
		if (start == ExpeditionBenchmarkStart.END_SHELTER) {
			for (var tile : BlockPos.betweenClosed(arena.shelter().offset(-1, 2, -1), arena.shelter().offset(2, 2, 2))) {
				end.setBlockAndUpdate(tile, Blocks.AIR.defaultBlockState());
			}
			dog.setMushroomOrderedToSit(false);
		} else {
			var room = arena.start().below(5);
			for (var tile : BlockPos.betweenClosed(room.offset(-6, -1, -6), room.offset(6, 4, 6))) {
				boolean inside = Math.abs(tile.getX() - room.getX()) <= 2 && Math.abs(tile.getZ() - room.getZ()) <= 2
						&& tile.getY() >= room.getY() && tile.getY() <= room.getY() + 2;
				end.setBlockAndUpdate(tile, (inside ? Blocks.AIR : Blocks.END_STONE).defaultBlockState());
			}
			var dogSite = room.south().west();
			end.setBlockAndUpdate(dogSite.east(), ModBlocks.CAMP_MAT.defaultBlockState());
			dog.setPos(Vec3.atBottomCenterOf(dogSite));
			var landing = Vec3.atBottomCenterOf(room);
			owner.teleportTo(landing.x, landing.y, landing.z);
		}
		return arena;
	}

	static void runPreparedCamp(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.endCampRung()) {
			throw new AssertionError("The End camp rung needs its closed prepared save");
		}
		ExpeditionClientLifecycle.awaitPreparedGoal(context, server, ownerId, status, recovery, 7000,
				"Expedition native prepared End camp passed: " + start.id, (owner, dog) -> {
			var level = owner.level();
			if (level.dimension() != Level.END || !dog.isOrderedToSit()) return false;
			if (start == ExpeditionBenchmarkStart.END_SHELTER) {
				verifyCamp(owner, dog);
				return true;
			}
			var feet = owner.blockPosition();
			return level.getBlockState(feet.below()).is(Blocks.END_STONE)
					&& feet.getY() == level.getHeight(Heightmap.Types.MOTION_BLOCKING, feet.getX(), feet.getZ())
					&& dog.distanceTo(owner) >= 5 && owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.END_STONE)) > 0;
		});
	}

	static void runPreparedPortal(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.endPortalRung()) {
			throw new AssertionError("The End portal rung needs its closed prepared save");
		}
		var center = server.computeOnServer(minecraft -> minecraft.getPlayerList().getPlayer(ownerId).blockPosition().north(3));
		ExpeditionClientLifecycle.awaitPreparedGoal(context, server, ownerId, status, recovery, 2400,
				"Expedition native prepared End portal passed: " + start.id, (owner, dog) ->
					start == ExpeditionBenchmarkStart.END_CROSS ? owner.level().dimension() == Level.END
						: owner.level().dimension() == Level.OVERWORLD && owner.level().getBlockState(center).is(Blocks.END_PORTAL)
							&& owner.getInventory().countItem(Items.ENDER_EYE) == 0);
	}

	static void runPreparedStronghold(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			Path status, ExpeditionSaveRecovery recovery) throws IOException {
		var start = recovery == null ? null : recovery.benchmarkStart();
		if (start == null || !start.strongholdRung()) {
			throw new AssertionError("The stronghold rung needs its closed prepared save");
		}
		ExpeditionClientLifecycle.awaitPreparedGoal(context, server, ownerId, status, recovery, 16_000,
				"Expedition native prepared stronghold passed: " + start.id, (owner, dog) -> {
			var level = owner.level();
			var feet = owner.blockPosition();
			if (dog.distanceTo(owner) > 16) return false;
			if (start == ExpeditionBenchmarkStart.STRONGHOLD_ROOM) {
				return BlockPos.betweenClosedStream(feet.offset(-4, -2, -4), feet.offset(4, 2, 4))
						.anyMatch(position -> level.getBlockState(position).is(Blocks.END_PORTAL_FRAME));
			}
			var stronghold = level.findNearestMapStructure(StructureTags.EYE_OF_ENDER_LOCATED, feet, 100, false);
			return stronghold != null && Math.hypot(feet.getX() - stronghold.getX(), feet.getZ() - stronghold.getZ()) <= 12
					&& owner.getStats().getValue(Stats.ITEM_USED.get(Items.ENDER_EYE)) >= 2;
		});
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status,
			Consumer<UUID> watchCompanion, boolean generated, boolean shelter, boolean route) throws IOException {
		boolean startAbove = generated && "1".equals(System.getenv("MUSHROOM_EXPEDITION_START_ABOVE_STRONGHOLD"));
		var fixture = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var level = minecraft.overworld();
			if (generated) {
				if (shelter) {
					owner.getInventory().add(new ItemStack(ModItems.CAMP_MAT));
					owner.getInventory().add(new ItemStack(Items.COBBLESTONE, 32));
				}
				var stronghold = prepareGeneratedStronghold(level, owner, startAbove);
				watchCompanion.accept(stronghold.dogId());
				return stronghold;
			}
			var center = owner.blockPosition().above(6);
			var landing = center.south(3);
			preparePortalRing(level, center, false);
			owner.teleportTo(landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.BLAZE_ROD));
			owner.getInventory().add(new ItemStack(Items.ENDER_PEARL, 2));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(landing.getX() + 1.5, landing.getY(), landing.getZ() + 0.7);
			level.addFreshEntity(dog);
			watchCompanion.accept(dog.getUUID());
			return new Fixture(landing, center, dog.getUUID(), dog.getId());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.landing())
				&& client.player.getInventory().contains(stack -> stack.is(generated ? Items.ENDER_EYE : Items.ENDER_PEARL))
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		Files.writeString(status.resolveSibling("end-companion"), fixture.dogId().toString());
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		BlockPos surface = null;
		boolean returnedToCamp = false;
		for (int tick = 0; tick < (generated ? 8_000 : 1_800); tick += 5) {
			String result = Files.readString(status);
			if (route && surface == null && "surface".equals(result)) {
				surface = server.computeOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var pos = owner.blockPosition();
					var level = owner.level();
					if (!owner.isAlive() || !level.dimension().equals(Level.END)
							|| !level.getBlockState(pos.below()).is(Blocks.END_STONE)
							|| level.getHeight(Heightmap.Types.MOTION_BLOCKING, pos.getX(), pos.getZ()) != pos.getY()
							|| owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.END_STONE)) == 0
							|| !(level.getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.isOrderedToSit() || !dog.belongsTo(owner)
							|| dog.distanceTo(owner) < 5) {
						throw new AssertionError("Expected the player on the End island surface and original dog at camp");
					}
					return pos;
				});
				context.takeScreenshot("expedition-survival-end-camp-route-surface");
				Files.writeString(status.resolveSibling("native-end-surface"), fixture.dogId().toString());
			}
			if (route && surface != null && !returnedToCamp && "camp-returned".equals(result)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!owner.isAlive() || !owner.level().dimension().equals(Level.END)
							|| !(owner.level().getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.belongsTo(owner) || !dog.isOrderedToSit() || dog.distanceTo(owner) > 4) {
						throw new AssertionError("The player did not return to the original seated Mushroom at camp");
					}
					verifyCamp(owner, dog);
				});
				context.takeScreenshot("expedition-survival-end-camp-route-returned");
				Files.writeString(status.resolveSibling("native-end-camp-returned"), fixture.dogId().toString());
				returnedToCamp = true;
			}
			if ("finished".equals(result)) {
				if (route && !returnedToCamp) throw new AssertionError("Expected a verified trip to the End surface and back to camp");
				final BlockPos surfaceAt = surface;
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					if (!owner.isAlive() || !owner.level().dimension().equals(Level.END)
							|| !(owner.level().getEntity(fixture.dogId()) instanceof MushroomYorkieEntity dog)
							|| !dog.isAlive() || !dog.belongsTo(owner) || dog.isOrderedToSit() != (shelter && !route)
							|| !minecraft.overworld().getBlockState(fixture.center()).is(Blocks.END_PORTAL)
							|| (startAbove && owner.getStats().getValue(Stats.BLOCK_MINED.get(Blocks.STONE)) == 0)
							|| (generated ? owner.getInventory().countItem(Items.ENDER_EYE) >= 12
									: owner.getInventory().contains(stack -> stack.is(Items.ENDER_EYE) || stack.is(Items.ENDER_PEARL)
											|| stack.is(Items.BLAZE_POWDER) || stack.is(Items.BLAZE_ROD)))) {
						throw new AssertionError("Expected a completed vanilla portal and the same living dog in the End");
					}
					if (route && (dog.distanceTo(owner) > 5 || dog.blockPosition().getY() < surfaceAt.getY() - 1
							|| !owner.blockPosition().closerThan(surfaceAt, 2))) {
						throw new AssertionError("The original Mushroom did not follow his owner up the End staircase");
					}
					if (shelter && !route) verifyCamp(owner, dog);
				});
				context.takeScreenshot(route ? "expedition-survival-end-camp-route-recalled" : shelter ? "expedition-survival-end-camp"
						: generated ? "expedition-survival-generated-end-entry" : "expedition-survival-end-entry");
				String proof = route ? "Expedition native End camp route passed:"
						: shelter ? "Expedition native End camp passed:"
						: generated ? "Expedition native generated End entry passed:" : "Expedition native End entry passed:";
				System.out.printf("%s dog=%s owner=%s%n", proof, fixture.dogId(), ownerId);
				return;
			}
			if ("failed".equals(result)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The controller did not complete and cross the native End portal");
	}

	private static void verifyCamp(ServerPlayer owner, MushroomYorkieEntity dog) {
		var anchor = dog.expeditionCamp.anchor();
		var level = owner.level();
		var dogRoof = dog.blockPosition().above(2);
		if (anchor == null || !anchor.dimension().equals(Level.END)
				|| !level.getBlockState(anchor.pos()).is(ModBlocks.CAMP_MAT)
				|| !level.getBlockState(dogRoof).isFaceSturdy(level, dogRoof, Direction.DOWN)
				|| !level.getBlockState(anchor.pos().above(2)).isFaceSturdy(level, anchor.pos().above(2), Direction.DOWN)
				|| anchor.pos().distSqr(dog.blockPosition()) > 9
				|| owner.getStats().getValue(Stats.ITEM_USED.get(Items.COBBLESTONE)) == 0) {
			throw new AssertionError("Expected the original dog and its marked mat beneath player-built cover");
		}
	}

	static Fixture prepareGeneratedStronghold(ServerLevel level, ServerPlayer owner, boolean startAbove) {
		return prepareGeneratedStronghold(level, owner, startAbove, false);
	}

	static Fixture prepareGeneratedStronghold(ServerLevel level, ServerPlayer owner, boolean startAbove, boolean longApproach) {
		level.getGameRules().set(GameRules.SPAWN_MOBS, false, level.getServer());
		level.getGameRules().set(GameRules.SPAWNER_BLOCKS_WORK, false, level.getServer());
		var locate = Objects.requireNonNull(level.findNearestMapStructure(StructureTags.EYE_OF_ENDER_LOCATED,
				owner.blockPosition(), 100, false));
		var chunk = new ChunkPos(locate);
		level.getChunk(chunk.x, chunk.z);
		var structure = level.structureManager().startsForStructure(chunk, candidate -> candidate instanceof StrongholdStructure)
				.stream().findFirst().orElseThrow();
		var portalRoom = structure.getPieces().stream().filter(piece -> piece.getType() == StructurePieceType.STRONGHOLD_PORTAL_ROOM)
				.findFirst().orElseThrow().getBoundingBox();
		var center = portalCenter(level, portalRoom);
		var landing = structure.getPieces().stream()
				.filter(piece -> piece.getType() == StructurePieceType.STRONGHOLD_STRAIGHT
						|| piece.getType() == StructurePieceType.STRONGHOLD_CHEST_CORRIDOR
						|| piece.getType() == StructurePieceType.STRONGHOLD_FIVE_CROSSING)
				.map(piece -> dryLanding(level, piece.getBoundingBox())).filter(Objects::nonNull)
				.filter(pos -> longApproach ? concealedPracticeApproach(level, owner, pos, center)
						: Math.abs(pos.getY() - center.getY()) <= 6
						&& pos.distSqr(center) >= 16 * 16 && pos.distSqr(center) <= 38 * 38)
				.min(java.util.Comparator.comparingDouble(center::distSqr))
				.orElseThrow(() -> new AssertionError("No dry generated corridor approach to the portal room"));

		if (startAbove) {
			landing = landing.above(5);
			level.setBlockAndUpdate(landing.below(), Blocks.STONE.defaultBlockState());
			level.setBlockAndUpdate(landing, Blocks.AIR.defaultBlockState());
			level.setBlockAndUpdate(landing.above(), Blocks.AIR.defaultBlockState());
		}
		var playerPosition = Vec3.atBottomCenterOf(landing);
		owner.teleportTo(playerPosition.x, playerPosition.y, playerPosition.z);
		owner.getInventory().add(new ItemStack(Items.ENDER_EYE, 12));
		owner.getInventory().add(new ItemStack(Items.IRON_PICKAXE));
		owner.getInventory().add(new ItemStack(Items.IRON_SWORD));
		owner.getInventory().add(new ItemStack(Items.COOKED_MUTTON, 8));
		var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
		dog.claimFor(owner);
		dog.setPos(playerPosition);
		level.addFreshEntity(dog);
		System.out.printf("Expedition generated stronghold fixture: start=%s portal=%s distance=%.1f%n",
				landing, center, Math.sqrt(landing.distSqr(center)));
		return new Fixture(landing, center, dog.getUUID(), dog.getId());
	}

	private static boolean concealedPracticeApproach(ServerLevel level, ServerPlayer owner, BlockPos start, BlockPos center) {
		// The verifier succeeds from within four blocks on either horizontal axis of a frame.
		// Leave enough margin that even the shortest route to that scoring area still requires travel.
		double horizontal = Math.hypot(start.getX() - center.getX(), start.getZ() - center.getZ());
		if (horizontal < 36 || horizontal > 58 || Math.abs(start.getY() - center.getY()) > 10) return false;
		var eyes = Vec3.atBottomCenterOf(start).add(0, owner.getEyeHeight(), 0);
		var toward = Vec3.atBottomCenterOf(center).add(0, owner.getEyeHeight(), 0).subtract(eyes);
		var beforeRoom = eyes.add(toward.normalize().scale(toward.length() - 8));
		return level.clip(new ClipContext(eyes, beforeRoom, ClipContext.Block.COLLIDER,
				ClipContext.Fluid.NONE, owner)).getType() == HitResult.Type.BLOCK;
	}

	private static BlockPos dryLanding(ServerLevel level, BoundingBox room) {
		for (BlockPos tile : BlockPos.betweenClosed(new BlockPos(room.minX() + 1, room.minY() + 1, room.minZ() + 1),
				new BlockPos(room.maxX() - 1, room.maxY() - 2, room.maxZ() - 1))) {
			if (level.isEmptyBlock(tile) && level.isEmptyBlock(tile.above())
					&& level.getBlockState(tile.below()).isFaceSturdy(level, tile.below(), Direction.UP)) return tile.immutable();
		}
		return null;
	}

	private static BlockPos portalCenter(ServerLevel level, BoundingBox room) {
		for (BlockPos tile : BlockPos.betweenClosed(new BlockPos(room.minX() + 2, room.minY(), room.minZ() + 2),
				new BlockPos(room.maxX() - 2, room.maxY(), room.maxZ() - 2))) {
			boolean ring = true;
			for (Direction side : Direction.Plane.HORIZONTAL) {
				for (int offset = -1; offset <= 1; offset++) {
					ring &= level.getBlockState(tile.relative(side, 2).relative(side.getClockWise(), offset)).is(Blocks.END_PORTAL_FRAME);
				}
			}
			if (ring) return tile.immutable();
		}
		throw new AssertionError("No vanilla End portal frames in the generated portal room");
	}

	record Fixture(BlockPos landing, BlockPos center, UUID dogId, int runtimeId) {
	}
}

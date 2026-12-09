package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.HolderSet;
import net.minecraft.core.registries.Registries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.levelgen.structure.BuiltinStructures;

final class ExpeditionSideTripStart {
	private static final int[][] SIDES = {{1, 0}, {0, 1}, {-1, 0}, {0, -1}, {1, 1}, {-1, 1}, {-1, -1}, {1, -1}};

	private ExpeditionSideTripStart() {
	}

	static void nearVillage(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status)
			throws IOException {
		var origin = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var level = owner.level();
			var spawn = owner.blockPosition();
			var registry = level.registryAccess().lookupOrThrow(Registries.STRUCTURE);
			var villages = HolderSet.direct(registry.getOrThrow(BuiltinStructures.VILLAGE_PLAINS),
					registry.getOrThrow(BuiltinStructures.VILLAGE_TAIGA));
			var located = level.getChunkSource().getGenerator().findNearestMapStructure(level, villages, spawn, 96, false);
			var village = located == null ? level.findNearestMapStructure(StructureTags.VILLAGE, spawn, 128, false)
					: located.getFirst();
			if (village == null) return new Origin(spawn, null, "no generated village in the search area");
			for (int radius : new int[] {16, 24, 8, 32, 4}) {
				int startingSide = Math.floorMod(level.getSeed(), SIDES.length);
				for (int step = 0; step < SIDES.length; step++) {
					var side = SIDES[(startingSide + step) % SIDES.length];
					var column = village.offset(side[0] * radius, 0, side[1] * radius);
					// A village found by structure lookup need not have its full chunks loaded.
					var chunk = level.getChunk(column);
					int surface = chunk.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES,
							column.getX() & 15, column.getZ() & 15) + 1;
					var feet = column.atY(surface);
					if (dryNaturalGround(level, feet)) {
						owner.teleportTo(feet.getX() + 0.5, feet.getY(), feet.getZ() + 0.5);
						return new Origin(feet, village, null);
					}
				}
			}
			return new Origin(spawn, null, "no dry landing near village " + village.toShortString());
		});
		if (origin.village() != null) {
			context.waitFor(client -> client.player.blockPosition().equals(origin.player()) && client.player.onGround());
		}
		String receipt = origin.village() == null ? "wilderness " + origin.player().toShortString() + " — " + origin.fallback()
				: "village " + origin.village().toShortString() + " start " + origin.player().toShortString();
		Files.writeString(status.resolveSibling("side-trip-origin"), receipt);
		System.out.println("Expedition side trip origin: " + receipt);
	}

	private static boolean dryNaturalGround(ServerLevel level, BlockPos feet) {
		var floor = feet.below();
		var ground = level.getBlockState(floor);
		return (ground.is(Blocks.GRASS_BLOCK) || ground.is(Blocks.DIRT) || ground.is(Blocks.COARSE_DIRT)
				|| ground.is(Blocks.DIRT_PATH) || ground.is(Blocks.PODZOL) || ground.is(Blocks.STONE))
				&& ground.isFaceSturdy(level, floor, Direction.UP)
				&& level.getBlockState(feet).getCollisionShape(level, feet).isEmpty()
				&& level.getBlockState(feet.above()).getCollisionShape(level, feet.above()).isEmpty()
				&& level.getFluidState(feet).isEmpty() && level.getFluidState(feet.above()).isEmpty();
	}

	private record Origin(BlockPos player, BlockPos village, String fallback) { }
}

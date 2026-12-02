package dev.alicon.mushroomyorkie.entity;

import com.mojang.datafixers.util.Pair;
import dev.alicon.mushroomyorkie.MushroomStructureScentConfig;
import java.util.Optional;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Holder;
import net.minecraft.core.HolderGetter;
import net.minecraft.core.HolderSet;
import net.minecraft.core.SectionPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.levelgen.structure.Structure;

final class StructureScentLocator {
	private StructureScentLocator() {
	}

	static Optional<StructureScent> findNearest(ServerLevel level, BlockPos origin, MushroomStructureScentConfig config) {
		int searchChunkRadius = Math.max(1, config.maxDistanceBlocks() / 16);
		double minDistanceSqr = square(config.minDistanceBlocks());
		double maxDistanceSqr = square(config.maxDistanceBlocks());
		StructureScent nearest = null;
		double nearestDistanceSqr = Double.MAX_VALUE;

		for (StructureScentTarget target : StructureScentTarget.fromConfig(config.targets())) {
			if (!target.supportsDimension(level.dimension())) {
				continue;
			}
			BlockPos pos = findTarget(level, origin, searchChunkRadius, target, maxDistanceSqr);
			if (pos == null) {
				continue;
			}

			double distanceSqr = distanceSqr(origin, pos);
			if (distanceSqr >= minDistanceSqr && distanceSqr <= maxDistanceSqr && distanceSqr < nearestDistanceSqr) {
				nearest = new StructureScent(target, pos.immutable());
				nearestDistanceSqr = distanceSqr;
			}
		}

		return Optional.ofNullable(nearest);
	}

	private static BlockPos findTarget(ServerLevel level, BlockPos origin, int searchChunkRadius,
			StructureScentTarget target, double maxDistanceSqr) {
		if (target.tag() != null) {
			return level.findNearestMapStructure(target.tag(), origin, searchChunkRadius, false);
		}

		return findStructureKey(level, origin, searchChunkRadius, target, maxDistanceSqr);
	}

	private static BlockPos findStructureKey(ServerLevel level, BlockPos origin, int searchChunkRadius,
			StructureScentTarget target, double maxDistanceSqr) {
		ResourceKey<Structure> key = target.structureKey();
		Optional<? extends HolderGetter<Structure>> lookup = level.registryAccess().lookup(Registries.STRUCTURE);
		Optional<Holder.Reference<Structure>> holder = lookup.flatMap(getter -> getter.get(key));
		if (holder.isEmpty()) {
			return null;
		}

		Pair<BlockPos, Holder<Structure>> result = level.getChunkSource().getGenerator()
				.findNearestMapStructure(level, HolderSet.direct(holder.get()), origin, searchChunkRadius, false);
		if (result == null || target != StructureScentTarget.FORTRESS) {
			return result == null ? null : result.getFirst();
		}
		// The map locator supplies a chunk position with a nominal Y. Use generated fortress
		// geometry so a route above or below the fortress cannot count as an arrival.
		BlockPos located = result.getFirst();
		if (distanceSqr(origin, new BlockPos(located.getX(), origin.getY(), located.getZ())) > maxDistanceSqr) {
			return null;
		}
		ChunkPos chunkPos = new ChunkPos(located);
		var chunk = level.getChunk(chunkPos.x, chunkPos.z, ChunkStatus.STRUCTURE_STARTS);
		var start = level.structureManager().getStartForStructure(
				SectionPos.of(located), result.getSecond().value(), chunk);
		return start == null || !start.isValid() ? null : start.getPieces().getFirst().getLocatorPosition();
	}

	private static double distanceSqr(BlockPos first, BlockPos second) {
		double dx = first.getX() - second.getX();
		double dy = first.getY() - second.getY();
		double dz = first.getZ() - second.getZ();
		return dx * dx + dy * dy + dz * dz;
	}

	private static double square(int value) {
		return (double) value * value;
	}
}

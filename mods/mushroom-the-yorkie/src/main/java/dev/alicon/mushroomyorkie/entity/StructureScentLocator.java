package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomStructureScentConfig;
import java.util.Optional;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.HolderGetter;
import net.minecraft.core.HolderSet;
import net.minecraft.core.SectionPos;
import net.minecraft.core.registries.Registries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.chunk.ChunkGeneratorStructureState;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.minecraft.world.level.levelgen.structure.BuiltinStructures;
import net.minecraft.world.level.levelgen.structure.Structure;
import net.minecraft.world.level.levelgen.structure.StructurePiece;
import net.minecraft.world.level.levelgen.structure.placement.RandomSpreadStructurePlacement;
import net.minecraft.world.level.levelgen.structure.pieces.StructurePieceType;

final class StructureScentLocator {
	private StructureScentLocator() {
	}

	static Optional<StructureScent> findNearest(ServerLevel level, BlockPos origin, MushroomStructureScentConfig config) {
		Optional<? extends HolderGetter<Structure>> registry = level.registryAccess().lookup(Registries.STRUCTURE);
		if (registry.isEmpty()) return Optional.empty();
		double minDistanceSqr = square(config.minDistanceBlocks());
		double nearestDistanceSqr = square(config.maxDistanceBlocks());
		StructureScent nearest = null;

		for (StructureScentTarget target : StructureScentTarget.fromConfig(config.targets())) {
			if (target.isPortalRoom() || !target.supportsDimension(level.dimension())) continue;
			HolderSet<Structure> structures = candidates(registry.get(), target);
			if (structures == null || structures.size() == 0) continue;

			int radius = searchRadius(Math.sqrt(nearestDistanceSqr), level.getChunkSource().getGeneratorState(), structures);
			var located = level.getChunkSource().getGenerator()
					.findNearestMapStructure(level, structures, origin, radius, false);
			if (located == null || horizontalDistanceSqr(origin, located.getFirst()) > nearestDistanceSqr) continue;

			BlockPos pos = target.usesGeneratedHeight()
					? generatedPosition(level, located.getFirst(), located.getSecond().value()) : located.getFirst();
			if (pos == null) continue;
			double distanceSqr = horizontalDistanceSqr(origin, pos)
					+ (target.usesGeneratedHeight() ? square(origin.getY() - pos.getY()) : 0);
			if (distanceSqr >= minDistanceSqr && distanceSqr <= nearestDistanceSqr) {
				nearest = new StructureScent(target, pos.immutable());
				nearestDistanceSqr = distanceSqr;
			}
		}
		return Optional.ofNullable(nearest);
	}

	private static int searchRadius(double blocks, ChunkGeneratorStructureState state, HolderSet<Structure> structures) {
		// Vanilla visits rings of placement regions. Asking for 12 rings of 32-chunk regions
		// can spend seconds checking swamp huts thousands of blocks beyond scent range.
		// A tag can contain several variants. Cover the smallest region in the group.
		int spacing = structures.stream().flatMap(holder -> state.getPlacementsForStructure(holder).stream())
				.filter(RandomSpreadStructurePlacement.class::isInstance)
				.map(RandomSpreadStructurePlacement.class::cast)
				.mapToInt(RandomSpreadStructurePlacement::spacing).min().orElse(1);
		return placementRadius(blocks, spacing);
	}

	static int placementRadius(double blocks, int spacing) {
		return Math.max(1, (int) Math.ceil(blocks / (16.0D * spacing)));
	}

	static Optional<StructureScent> findPortalRoom(ServerLevel level, BlockPos origin) {
		if (!Level.OVERWORLD.equals(level.dimension())) return Optional.empty();
		var stronghold = level.registryAccess().lookup(Registries.STRUCTURE)
				.flatMap(registry -> registry.get(BuiltinStructures.STRONGHOLD));
		if (stronghold.isEmpty()) return Optional.empty();
		var start = level.structureManager().getStructureWithPieceAt(origin, stronghold.get().value());
		if (!start.isValid()) return Optional.empty();
		return start.getPieces().stream()
				.filter(piece -> piece.getType() == StructurePieceType.STRONGHOLD_PORTAL_ROOM)
				.findFirst()
				.map(piece -> new StructureScent(StructureScentTarget.STRONGHOLD_PORTAL_ROOM,
						portalRoomEntrance(piece), piece.getBoundingBox()));
	}

	static BlockPos portalRoomEntrance(StructurePiece piece) {
		BoundingBox box = piece.getBoundingBox();
		Direction direction = piece.getOrientation();
		// PortalRoom generates its doorway at local z=0. One block inside keeps the
		// destination away from the side lava channels and leaves the doorway clear.
		int x = box.minX() + (box.maxX() - box.minX()) / 2;
		int z = box.minZ() + (box.maxZ() - box.minZ()) / 2;
		if (direction == Direction.EAST) x = box.minX() + 1;
		if (direction == Direction.WEST) x = box.maxX() - 1;
		if (direction == Direction.SOUTH) z = box.minZ() + 1;
		if (direction == Direction.NORTH) z = box.maxZ() - 1;
		return new BlockPos(x, box.minY() + 1, z);
	}

	private static HolderSet<Structure> candidates(HolderGetter<Structure> registry, StructureScentTarget target) {
		if (target.tag() != null) return registry.get(target.tag()).orElse(null);
		return registry.get(target.structureKey()).<HolderSet<Structure>>map(HolderSet::direct).orElse(null);
	}

	private static BlockPos generatedPosition(ServerLevel level, BlockPos located, Structure structure) {
		ChunkPos chunk = new ChunkPos(located);
		var starts = level.getChunk(chunk.x, chunk.z, ChunkStatus.STRUCTURE_STARTS);
		var start = level.structureManager().getStartForStructure(SectionPos.of(located), structure, starts);
		return start == null || !start.isValid() ? null : start.getPieces().getFirst().getLocatorPosition();
	}

	static double horizontalDistanceSqr(BlockPos first, BlockPos second) {
		return square(first.getX() - second.getX()) + square(first.getZ() - second.getZ());
	}

	private static double square(int value) {
		return (double) value * value;
	}
}

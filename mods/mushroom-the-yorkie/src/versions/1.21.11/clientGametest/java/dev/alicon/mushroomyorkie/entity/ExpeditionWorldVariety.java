package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.Holder;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.biome.Biomes;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.AABB;

final class ExpeditionWorldVariety {
	private ExpeditionWorldVariety() {
	}

	static void prepare(ServerPlayer owner) {
		ServerLevel level = owner.level();
		String preset = System.getenv("MUSHROOM_EXPEDITION_CREATIVE_START");
		if (preset != null && !preset.isEmpty()) {
			setup(owner, level, preset);
			System.out.println("Expedition creative start: " + preset);
		}
		String biome = level.getBiome(owner.blockPosition()).unwrapKey()
				.map(key -> key.identifier().toString()).orElse("unknown");
		System.out.println("Expedition start biome: " + biome);
	}

	private static void setup(ServerPlayer owner, ServerLevel level, String preset) {
		BlockPos feet = owner.blockPosition();
		switch (preset) {
			case "night" -> level.setDayTime(13_500);
			case "rain" -> level.setWeatherParameters(0, 6_000, true, false);
			case "thunderstorm" -> level.setWeatherParameters(0, 6_000, true, true);
			case "low-food" -> {
				owner.getFoodData().setFoodLevel(5);
				owner.getFoodData().setSaturation(0);
			}
			case "near-village" -> nearVillage(owner, level, feet);
			case "cave" -> {
				var floor = groundedShelterFeet(level, feet);
				shelter(level, floor, false);
				owner.teleportTo(floor.getX() + 0.5, floor.getY(), floor.getZ() + 0.5);
			}
			case "hole" -> {
				var lip = groundedShelterFeet(level, feet);
				shelter(level, lip, true);
				owner.teleportTo(lip.getX() + 0.5, lip.getY() - 3, lip.getZ() + 0.5);
			}
			case "mobs-nearby" -> {
				level.setDayTime(14_000);
				var spider = EntityType.SPIDER.create(level, EntitySpawnReason.TRIGGERED);
				if (spider == null) throw new IllegalStateException("Could not spawn the creative spider");
				var nearby = level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, feet.offset(6, 0, 0));
				spider.setPos(nearby.getX() + 0.5, nearby.getY(), nearby.getZ() + 0.5);
				level.addFreshEntity(spider);
			}
			case "river-crossing" -> river(level, feet);
			case "ravine" -> ravine(owner, level, feet);
			case "mountain-climb" -> nearMountain(owner, level, feet);
			default -> throw new IllegalArgumentException("Unknown creative world start " + preset);
		}
	}

	// A biome or structure search can land beyond the loaded chunks. Read
	// the generated column before testing its footing and headroom.
	private static BlockPos drySurface(ServerLevel level, BlockPos column) {
		var chunk = level.getChunk(column);
		int y = chunk.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES,
				column.getX() & 15, column.getZ() & 15) + 1;
		var feet = new BlockPos(column.getX(), y, column.getZ());
		var floor = feet.below();
		var ground = chunk.getBlockState(floor);
		var step = chunk.getBlockState(feet);
		return ground.isFaceSturdy(level, floor, Direction.UP) && ground.getFluidState().isEmpty()
				&& (step.isAir() || step.is(Blocks.SNOW) && step.getCollisionShape(level, feet).isEmpty())
				&& chunk.getBlockState(feet.above()).isAir() ? feet : null;
	}

	private static void nearVillage(ServerPlayer owner, ServerLevel level, BlockPos feet) {
		var village = level.findNearestMapStructure(StructureTags.VILLAGE, feet, 24, false);
		if (village == null) throw new IllegalStateException("No village found for the creative start");
		for (var column : BlockPos.betweenClosed(village.offset(-12, 0, -12), village.offset(12, 0, 12))) {
			var landing = drySurface(level, column);
			if (landing != null) {
				owner.teleportTo(landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5);
				return;
			}
		}
		throw new IllegalStateException("No dry creative start near the village");
	}

	private static void nearMountain(ServerPlayer owner, ServerLevel level, BlockPos feet) {
		var found = level.findClosestBiome3d(ExpeditionWorldVariety::mountain, feet, 1_536, 48, 24);
		if (found == null) throw new IllegalStateException("No mountain found for the creative start");
		var peak = found.getFirst();
		BlockPos landing = null;
		for (var column : BlockPos.betweenClosed(peak.offset(-14, 0, -14), peak.offset(14, 0, 14))) {
			var surface = drySurface(level, column);
			if (surface != null && (landing == null || surface.getY() < landing.getY()) && mountain(level.getBiome(surface))) {
				landing = surface;
			}
		}
		if (landing == null) throw new IllegalStateException("No dry mountain slope near " + peak.toShortString());
		owner.teleportTo(landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5);
	}

	private static boolean mountain(Holder<Biome> biome) {
		return biome.is(Biomes.STONY_PEAKS) || biome.is(Biomes.JAGGED_PEAKS)
				|| biome.is(Biomes.FROZEN_PEAKS) || biome.is(Biomes.SNOWY_SLOPES);
	}

	// AAyam7: the spawn sat in a spruce canopy at y82, so the cave chamber floated there
	// with its only doorway about ten blocks up. A built start sits on the ground just
	// outside its door, whatever the spawn was standing on.
	private static BlockPos groundedShelterFeet(ServerLevel level, BlockPos feet) {
		var door = feet.offset(0, 0, 4);
		var chunk = level.getChunk(door);
		var ground = new BlockPos(door.getX(), chunk.getHeight(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES,
				door.getX() & 15, door.getZ() & 15), door.getZ());
		while (ground.getY() > level.getMinY()) {
			var state = chunk.getBlockState(ground);
			boolean passable = state.getCollisionShape(level, ground).isEmpty() && state.getFluidState().isEmpty();
			if (!passable && !state.is(BlockTags.LOGS) && !state.is(BlockTags.LEAVES)) break;
			ground = ground.below();
		}
		return new BlockPos(feet.getX(), ground.getY() + 1, feet.getZ());
	}

	private static void shelter(ServerLevel level, BlockPos feet, boolean hole) {
		int bottom = hole ? -4 : -1;
		int top = hole ? 0 : 3;
		var min = feet.offset(-2, bottom, -3);
		var max = feet.offset(2, top, 3);
		for (var block : BlockPos.betweenClosed(min, max)) {
			int x = block.getX() - feet.getX();
			int y = block.getY() - feet.getY();
			int z = block.getZ() - feet.getZ();
			boolean wall = Math.abs(x) == 2 || z == -3 || z == 3 && (hole || Math.abs(x) > 1);
			boolean solid = y == bottom || !hole && y == top || wall;
			level.setBlockAndUpdate(block, solid ? Blocks.STONE.defaultBlockState() : Blocks.AIR.defaultBlockState());
		}
		discardSetupDrops(level, min, max);
	}

	// Remove drops from construction before the first player input. In a ravine,
	// even the leaf litter at the old surface can fall onto the spawn.
	private static void discardSetupDrops(ServerLevel level, BlockPos min, BlockPos max) {
		var built = new AABB(min.getX(), min.getY(), min.getZ(), max.getX() + 1, max.getY() + 1, max.getZ() + 1);
		level.getEntitiesOfClass(ItemEntity.class, built).forEach(ItemEntity::discard);
	}

	private static void river(ServerLevel level, BlockPos feet) {
		var min = feet.offset(2, -3, -12);
		var max = feet.offset(8, 1, 12);
		for (var block : BlockPos.betweenClosed(min, max)) {
			int depth = block.getY() - feet.getY();
			var material = depth == -3 ? Blocks.GRAVEL : depth < 0 ? Blocks.WATER : Blocks.AIR;
			level.setBlockAndUpdate(block, material.defaultBlockState());
		}
		discardSetupDrops(level, min, max);
	}

	private static void ravine(ServerPlayer owner, ServerLevel level, BlockPos feet) {
		var min = feet.offset(-8, -8, -18);
		var max = feet.offset(8, 3, 18);
		for (var block : BlockPos.betweenClosed(min, max)) {
			int x = Math.abs(block.getX() - feet.getX());
			int z = block.getZ() - feet.getZ();
			int depth = block.getY() - feet.getY();
			int surface = x <= 2 ? -7 : Math.min(-1, -7 + 2 * (x - 2));
			// Leave gentler and steeper routes along the same ravine.
			if (x > 2 && z >= 7) surface = Math.min(-1, -7 + x - 2);
			var material = depth > surface ? Blocks.AIR
					: depth >= surface - 2 ? Blocks.DIRT : Blocks.STONE;
			level.setBlockAndUpdate(block, material.defaultBlockState());
		}
		discardSetupDrops(level, min, max);
		owner.teleportTo(feet.getX() + 0.5, feet.getY() - 6, feet.getZ() + 0.5);
	}

}

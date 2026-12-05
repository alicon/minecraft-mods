package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.StructureTags;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.levelgen.Heightmap;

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
			case "cave" -> shelter(level, feet, false);
			case "hole" -> {
				shelter(level, feet, true);
				owner.teleportTo(feet.getX() + 0.5, feet.getY() - 3, feet.getZ() + 0.5);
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
			case "mountain-climb", "desert", "island" -> {
				// The screened seed provides the terrain. Keep the generated world intact.
			}
			default -> throw new IllegalArgumentException("Unknown creative world start " + preset);
		}
	}

	private static void nearVillage(ServerPlayer owner, ServerLevel level, BlockPos feet) {
		var village = level.findNearestMapStructure(StructureTags.VILLAGE, feet, 24, false);
		if (village == null) throw new IllegalStateException("No village found for the creative start");
		for (var column : BlockPos.betweenClosed(village.offset(-12, 0, -12), village.offset(12, 0, 12))) {
			var landing = level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING_NO_LEAVES, column);
			if (level.getBlockState(landing).isAir() && level.getBlockState(landing.above()).isAir()
					&& level.getFluidState(landing.below()).isEmpty()) {
				owner.teleportTo(landing.getX() + 0.5, landing.getY(), landing.getZ() + 0.5);
				return;
			}
		}
		throw new IllegalStateException("No dry creative start near the village");
	}

	private static void shelter(ServerLevel level, BlockPos feet, boolean hole) {
		int bottom = hole ? -4 : -1;
		int top = hole ? 0 : 3;
		for (var block : BlockPos.betweenClosed(feet.offset(-2, bottom, -3), feet.offset(2, top, 3))) {
			int x = block.getX() - feet.getX();
			int y = block.getY() - feet.getY();
			int z = block.getZ() - feet.getZ();
			boolean wall = Math.abs(x) == 2 || z == -3 || z == 3 && (hole || Math.abs(x) > 1);
			boolean solid = y == bottom || !hole && y == top || wall;
			level.setBlockAndUpdate(block, solid ? Blocks.STONE.defaultBlockState() : Blocks.AIR.defaultBlockState());
		}
	}

	private static void river(ServerLevel level, BlockPos feet) {
		for (var block : BlockPos.betweenClosed(feet.offset(2, -3, -12), feet.offset(8, 1, 12))) {
			int depth = block.getY() - feet.getY();
			var material = depth == -3 ? Blocks.GRAVEL : depth < 0 ? Blocks.WATER : Blocks.AIR;
			level.setBlockAndUpdate(block, material.defaultBlockState());
		}
	}
}

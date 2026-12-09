package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomStructureScentConfig;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

final class StructureScentArrival {
	private static final int VILLAGE_ARRIVAL_SCAN_RADIUS = 48;
	private static final int VILLAGE_ARRIVAL_SCAN_STEP = 16;

	private StructureScentArrival() {
	}

	static boolean hasArrived(
			ServerLevel level,
			MushroomYorkieEntity yorkie,
			Player owner,
			StructureScent scent,
			MushroomStructureScentConfig config
	) {
		if (scent.room() != null) {
			return scent.room().isInside(yorkie.blockPosition()) && scent.room().isInside(owner.blockPosition())
					&& yorkie.distanceToSqr(owner) <= 36;
		}
		return withinReach(yorkie.blockPosition(), scent, config) || withinReach(owner.blockPosition(), scent, config)
				|| scent.target() == StructureScentTarget.VILLAGE
				&& (nearVillage(level, yorkie.blockPosition()) || nearVillage(level, owner.blockPosition()));
	}

	private static boolean withinReach(BlockPos pos, StructureScent scent, MushroomStructureScentConfig config) {
		if (scent.target().usesGeneratedHeight() && !scent.target().isSubsurface()) {
			return StructureScentPolicy.withinDistance(Vec3.atCenterOf(pos), scent.pos(),
					config.foundDistanceBlocks());
		}
		int radius = scent.target().isSubsurface() ? Math.min(8, config.foundDistanceBlocks()) : config.foundDistanceBlocks();
		return StructureScentLocator.horizontalDistanceSqr(pos, scent.pos()) <= (double) radius * radius;
	}

	private static boolean nearVillage(ServerLevel level, BlockPos origin) {
		if (level.isVillage(origin)) {
			return true;
		}

		for (int dx = -VILLAGE_ARRIVAL_SCAN_RADIUS; dx <= VILLAGE_ARRIVAL_SCAN_RADIUS; dx += VILLAGE_ARRIVAL_SCAN_STEP) {
			for (int dz = -VILLAGE_ARRIVAL_SCAN_RADIUS; dz <= VILLAGE_ARRIVAL_SCAN_RADIUS; dz += VILLAGE_ARRIVAL_SCAN_STEP) {
				for (int dy = -VILLAGE_ARRIVAL_SCAN_STEP; dy <= VILLAGE_ARRIVAL_SCAN_STEP; dy += VILLAGE_ARRIVAL_SCAN_STEP) {
					BlockPos pos = origin.offset(dx, dy, dz);
					if (level.hasChunk(pos.getX() >> 4, pos.getZ() >> 4) && level.isVillage(pos)) {
						return true;
					}
				}
			}
		}
		return false;
	}
}

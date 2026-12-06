package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;
import net.minecraft.world.level.levelgen.structure.BoundingBox;

record StructureScent(StructureScentTarget target, BlockPos pos, BoundingBox room) {
	StructureScent(StructureScentTarget target, BlockPos pos) {
		this(target, pos, null);
	}
}

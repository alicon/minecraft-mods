package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.BlockPos;

/** Read-only scent observation state exposed for tests and playtest-bridge inspection. */
final class StructureScentState {
	private boolean active;
	private String state = "idle";
	private String target;
	private BlockPos digSpot;

	void update(String state, StructureScent scent, BlockPos digSpot) {
		this.active = scent != null;
		this.state = state == null ? "idle" : state;
		this.target = scent == null ? null : scent.target().descriptionKey();
		this.digSpot = digSpot == null ? null : digSpot.immutable();
	}

	void clear() {
		this.active = false;
		this.state = "idle";
		this.target = null;
		this.digSpot = null;
	}

	boolean isActive() {
		return this.active;
	}

	String state() {
		return this.state;
	}

	String target() {
		return this.target;
	}

	BlockPos digSpot() {
		return this.digSpot;
	}
}

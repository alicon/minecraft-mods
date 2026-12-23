package dev.alicon.mushroomyorkie.entity;

import net.minecraft.core.GlobalPos;

final class MushroomCampState {
	static final String ANCHOR_KEY = "ExpeditionCamp";
	static final String HOLDING_KEY = "ExpeditionCampHold";

	private GlobalPos anchor;
	private boolean holding;
	// A single shelter hold can include several escapes. Only count movement the retreat goal actually started.
	private int shelterMoves;

	int shelterMoves() {
		return this.shelterMoves;
	}

	void recordShelterMove() {
		this.shelterMoves++;
	}

	GlobalPos anchor() {
		return this.anchor;
	}

	boolean holding() {
		return this.holding;
	}

	void mark(GlobalPos anchor) {
		this.anchor = anchor;
	}

	void setHolding(boolean holding) {
		this.holding = holding;
	}
}

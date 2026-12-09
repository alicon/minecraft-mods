package dev.alicon.mushroomyorkie;

import java.util.List;
import java.util.Set;
import java.util.stream.Stream;

/**
 * Gameplay tuning for Mushroom's structure-scent behavior; distances are blocks and timers are ticks.
 */
public record MushroomStructureScentConfig(
		boolean enabled,
		boolean messages,
		boolean debugMessages,
		boolean canLoseTrail,
		int minDistanceBlocks,
		int maxDistanceBlocks,
		int cooldownTicks,
		int leadAheadBlocks,
		int circleBackIntervalTicks,
		int circleBackTicks,
		int circleBackDistanceBlocks,
		int foundDistanceBlocks,
		int barkIntervalTicks,
		int recoveryTicks,
		int maxTrailRiseBlocks,
		List<String> targets
) {
	static final int DEFAULT_MIN_DISTANCE_BLOCKS = 80;
	static final int DEFAULT_MAX_DISTANCE_BLOCKS = 192;
	static final int DEFAULT_FOUND_DISTANCE_BLOCKS = 32;
	private static final List<String> LEGACY_DEFAULT_TARGETS = List.of(
			"village",
			"woodland_mansion",
			"pillager_outpost",
			"swamp_hut",
			"ruined_portal"
	);
	private static final List<String> FORTRESS_DEFAULT_TARGETS = Stream.concat(LEGACY_DEFAULT_TARGETS.stream(), Stream.of("fortress")).toList();
	static final List<String> DEFAULT_TARGETS = Stream.concat(FORTRESS_DEFAULT_TARGETS.stream(), Stream.of(
			"stronghold", "stronghold_portal_room", "ancient_city", "mineshaft", "desert_pyramid", "jungle_temple",
			"shipwreck", "buried_treasure", "trail_ruins", "ocean_ruin", "ocean_monument", "igloo", "trial_chambers",
			"bastion_remnant", "nether_fossil", "end_city"
	)).toList();
	private static final Set<String> SUPPORTED_TARGETS = Set.copyOf(DEFAULT_TARGETS);

	public MushroomStructureScentConfig {
		minDistanceBlocks = Math.max(32, minDistanceBlocks);
		maxDistanceBlocks = Math.max(minDistanceBlocks, maxDistanceBlocks);
		cooldownTicks = Math.max(200, cooldownTicks);
		leadAheadBlocks = Math.max(6, leadAheadBlocks);
		circleBackIntervalTicks = Math.max(40, circleBackIntervalTicks);
		circleBackTicks = Math.max(20, circleBackTicks);
		circleBackDistanceBlocks = Math.max(2, circleBackDistanceBlocks);
		foundDistanceBlocks = Math.max(16, foundDistanceBlocks);
		barkIntervalTicks = Math.max(20, barkIntervalTicks);
		recoveryTicks = Math.max(120, recoveryTicks);
		maxTrailRiseBlocks = Math.max(4, maxTrailRiseBlocks);
		targets = supportedTargets(targets);
	}

	static MushroomStructureScentConfig defaults() {
		return new MushroomStructureScentConfig(
				true,
				true,
				false,
				false,
				DEFAULT_MIN_DISTANCE_BLOCKS,
				DEFAULT_MAX_DISTANCE_BLOCKS,
				6_000,
				10,
				120,
				45,
				4,
				DEFAULT_FOUND_DISTANCE_BLOCKS,
				80,
				600,
				10,
				DEFAULT_TARGETS
		);
	}

	private static List<String> supportedTargets(List<String> targets) {
		if (targets == null || targets.isEmpty() || targets.equals(LEGACY_DEFAULT_TARGETS) || targets.equals(FORTRESS_DEFAULT_TARGETS)) {
			return DEFAULT_TARGETS;
		}

		List<String> filtered = targets.stream()
				.filter(SUPPORTED_TARGETS::contains)
				.toList();
		return filtered.isEmpty() ? DEFAULT_TARGETS : filtered;
	}
}

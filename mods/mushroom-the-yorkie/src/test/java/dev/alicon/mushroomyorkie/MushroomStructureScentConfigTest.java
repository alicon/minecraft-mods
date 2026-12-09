package dev.alicon.mushroomyorkie;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import org.junit.jupiter.api.Test;

final class MushroomStructureScentConfigTest {
	@Test
	void defaultsKeepTrailLossDisabledForKidPlaytesting() {
		assertFalse(MushroomStructureScentConfig.defaults().canLoseTrail());
	}

	@Test
	void defaultsOnlyScentNearbyDiscoveries() {
		MushroomStructureScentConfig config = MushroomStructureScentConfig.defaults();

		assertEquals(80, config.minDistanceBlocks());
		assertEquals(192, config.maxDistanceBlocks());
		assertEquals(32, config.foundDistanceBlocks());
		assertTrue(config.targets().containsAll(List.of("fortress", "stronghold", "stronghold_portal_room",
				"ancient_city", "mineshaft", "desert_pyramid", "jungle_temple", "shipwreck", "buried_treasure",
				"trail_ruins", "igloo", "bastion_remnant", "end_city", "trial_chambers")));
	}

	@Test
	void upgradesBothPreviouslyGeneratedTargetLists() {
		var file = new MushroomYorkieConfigFile();
		file.structureScentTargets = List.of("village", "woodland_mansion", "pillager_outpost", "swamp_hut", "ruined_portal");
		assertEquals(MushroomStructureScentConfig.defaults().targets(), file.toConfig().structureScent().targets());
		file.structureScentTargets = List.of("village", "woodland_mansion", "pillager_outpost", "swamp_hut", "ruined_portal", "fortress");
		assertEquals(MushroomStructureScentConfig.defaults().targets(), file.toConfig().structureScent().targets());
	}

	@Test
	void keepsCustomSelectionAndFiltersUnknownTargets() {
		MushroomStructureScentConfig config = new MushroomStructureScentConfig(
				true,
				true,
				false,
				true,
				128,
				4096,
				6_000,
				10,
				120,
				45,
				4,
				48,
				80,
				600,
				10,
				List.of("village", "trial_chambers", "not_a_structure")
		);

		assertEquals(List.of("village", "trial_chambers"), config.targets());
	}
}

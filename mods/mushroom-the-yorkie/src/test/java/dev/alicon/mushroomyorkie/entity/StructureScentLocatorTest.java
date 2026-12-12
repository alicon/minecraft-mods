package dev.alicon.mushroomyorkie.entity;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

final class StructureScentLocatorTest {
	@Test
	void defaultSearchVisitsNeighboringSwampHutRegionsWithoutScanningTwelveRings() {
		assertEquals(1, StructureScentLocator.placementRadius(192, 32));
		assertEquals(12, StructureScentLocator.placementRadius(192, 1));
	}

	@Test
	void includeRegionAcrossBoundaryAndRoundPartialRingsUp() {
		assertEquals(1, StructureScentLocator.placementRadius(1, 32));
		assertEquals(1, StructureScentLocator.placementRadius(512, 32));
		assertEquals(2, StructureScentLocator.placementRadius(512.01, 32));
		assertEquals(3, StructureScentLocator.placementRadius(320, 7));
	}
}

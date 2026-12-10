package dev.alicon.mushroomyorkie.entity;

import java.util.Arrays;
import java.util.List;
import net.minecraft.resources.ResourceKey;
import net.minecraft.tags.StructureTags;
import net.minecraft.tags.TagKey;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.levelgen.structure.BuiltinStructures;
import net.minecraft.world.level.levelgen.structure.Structure;

/** The default catalog groups variants that share one player-facing discovery. */
enum StructureScentTarget {
	VILLAGE("village", StructureTags.VILLAGE),
	WOODLAND_MANSION("woodland_mansion", BuiltinStructures.WOODLAND_MANSION),
	PILLAGER_OUTPOST("pillager_outpost", BuiltinStructures.PILLAGER_OUTPOST),
	SWAMP_HUT("swamp_hut", BuiltinStructures.SWAMP_HUT),
	RUINED_PORTAL("ruined_portal", StructureTags.RUINED_PORTAL, List.of(Level.OVERWORLD, Level.NETHER)),
	FORTRESS("fortress", BuiltinStructures.FORTRESS, Level.NETHER),
	STRONGHOLD("stronghold", BuiltinStructures.STRONGHOLD),
	STRONGHOLD_PORTAL_ROOM("stronghold_portal_room", BuiltinStructures.STRONGHOLD),
	ANCIENT_CITY("ancient_city", BuiltinStructures.ANCIENT_CITY),
	MINESHAFT("mineshaft", StructureTags.MINESHAFT),
	DESERT_PYRAMID("desert_pyramid", BuiltinStructures.DESERT_PYRAMID),
	JUNGLE_TEMPLE("jungle_temple", BuiltinStructures.JUNGLE_TEMPLE),
	SHIPWRECK("shipwreck", StructureTags.SHIPWRECK),
	BURIED_TREASURE("buried_treasure", BuiltinStructures.BURIED_TREASURE),
	TRAIL_RUINS("trail_ruins", BuiltinStructures.TRAIL_RUINS),
	OCEAN_RUIN("ocean_ruin", StructureTags.OCEAN_RUIN),
	OCEAN_MONUMENT("ocean_monument", BuiltinStructures.OCEAN_MONUMENT),
	IGLOO("igloo", BuiltinStructures.IGLOO),
	TRIAL_CHAMBERS("trial_chambers", BuiltinStructures.TRIAL_CHAMBERS),
	BASTION_REMNANT("bastion_remnant", BuiltinStructures.BASTION_REMNANT, Level.NETHER),
	NETHER_FOSSIL("nether_fossil", BuiltinStructures.NETHER_FOSSIL, Level.NETHER),
	END_CITY("end_city", BuiltinStructures.END_CITY, Level.END);

	private final String configName;
	private final TagKey<Structure> tag;
	private final ResourceKey<Structure> structureKey;
	private final List<ResourceKey<Level>> dimensions;

	StructureScentTarget(String configName, TagKey<Structure> tag) {
		this(configName, tag, List.of(Level.OVERWORLD));
	}

	StructureScentTarget(String configName, TagKey<Structure> tag, List<ResourceKey<Level>> dimensions) {
		this.configName = configName;
		this.tag = tag;
		this.structureKey = null;
		this.dimensions = dimensions;
	}

	StructureScentTarget(String configName, ResourceKey<Structure> structureKey) {
		this(configName, structureKey, Level.OVERWORLD);
	}

	StructureScentTarget(String configName, ResourceKey<Structure> structureKey, ResourceKey<Level> dimension) {
		this.configName = configName;
		this.tag = null;
		this.structureKey = structureKey;
		this.dimensions = List.of(dimension);
	}

	String descriptionKey() {
		return "structure.mushroom_yorkie." + this.configName;
	}

	TagKey<Structure> tag() {
		return this.tag;
	}

	ResourceKey<Structure> structureKey() {
		return this.structureKey;
	}

	boolean supportsDimension(ResourceKey<Level> dimension) {
		return this.dimensions.contains(dimension);
	}

	boolean isPortalRoom() {
		return this == STRONGHOLD_PORTAL_ROOM;
	}

	boolean isSubsurface() {
		return this == STRONGHOLD || this == ANCIENT_CITY || this == MINESHAFT || this == TRIAL_CHAMBERS;
	}

	boolean keepsOwnerClose() {
		return this.isPortalRoom() || this.isSubsurface();
	}

	boolean usesGeneratedHeight() {
		return this.isSubsurface() || this == FORTRESS || this == BASTION_REMNANT || this == NETHER_FOSSIL || this == END_CITY;
	}

	static List<StructureScentTarget> fromConfig(List<String> targetNames) {
		return Arrays.stream(values()).filter(target -> targetNames.contains(target.configName)).toList();
	}
}

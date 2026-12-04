package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** Stages one arm of the paired shelter experiment in an isolated archived End save. */
final class ExpeditionEndCampCalibration {
	private final boolean enclosed;
	private final String ladderHealth;
	private final JsonObject evidence = new JsonObject();
	private BlockPos entrance;
	private Vec3 dogStart;
	private double maxDisplacement;
	private float minimumHealth;
	private boolean originalDogMissing;

	private ExpeditionEndCampCalibration(boolean enclosed, String ladderHealth) {
		this.enclosed = enclosed;
		this.ladderHealth = ladderHealth;
	}

	static ExpeditionEndCampCalibration selected(boolean live) {
		String mode = System.getenv("MUSHROOM_EXPEDITION_END_CAMP_CALIBRATION");
		String health = System.getenv("MUSHROOM_EXPEDITION_END_LADDER_HEALTH");
		if (mode == null && health == null) return null;
		if (live) throw new AssertionError("End camp calibration requires a disposable archived replay");
		if (mode == null) throw new AssertionError("Select a shelter mode for an End ladder replay");
		if (health != null && !health.equals("quarter") && !health.equals("full")) {
			throw new AssertionError("Select quarter or full End ladder health");
		}
		return switch (mode) {
			case "roof-only" -> new ExpeditionEndCampCalibration(false, health);
			case "enclosed" -> new ExpeditionEndCampCalibration(true, health);
			default -> throw new AssertionError("Select roof-only or enclosed End camp calibration");
		};
	}

	String ladderHealth() {
		return ladderHealth;
	}

	void prepare(ServerLevel level, ServerPlayer owner, MushroomYorkieEntity dog, EnderDragon dragon) {
		BlockPos shelter = dog.blockPosition();
		dogStart = dog.position();
		minimumHealth = dog.getHealth();
		entrance = shelter.north();
		int roofBlocks = 0;
		var perimeter = new ArrayList<BlockPos>();
		for (int x = -1; x <= 2; x++) {
			for (int z = -1; z <= 2; z++) {
				if (level.getBlockState(shelter.offset(x, 2, z)).is(Blocks.OBSIDIAN)) roofBlocks++;
				if (x != -1 && x != 2 && z != -1 && z != 2) continue;
				for (int y = 0; y < 2; y++) {
					var pos = shelter.offset(x, y, z);
					if (!level.getBlockState(pos).isAir() || owner.getBoundingBox().intersects(new AABB(pos))
							|| dog.getBoundingBox().intersects(new AABB(pos))) {
						throw new AssertionError("The End calibration needs an open and unoccupied shelter perimeter at " + pos);
					}
					perimeter.add(pos);
				}
			}
		}
		var floor = level.getBlockState(shelter.below());
		if (roofBlocks != 16 || !floor.isFaceSturdy(level, shelter.below(), Direction.UP)
				|| !floor.getFluidState().isEmpty() || floor.is(Blocks.MAGMA_BLOCK) || dragon.getMaxHealth() != 200) {
			throw new AssertionError("The End calibration requires the original vanilla dragon and a dry obsidian-roof shelter");
		}
		if (level.getDragonFight().saveData().exitPortalLocation().stream().anyMatch(exit ->
				BlockPos.betweenClosedStream(exit.offset(-3, 0, -3), exit.offset(3, 1, 3))
						.anyMatch(pos -> level.getBlockState(pos).is(Blocks.END_PORTAL)))) {
			throw new AssertionError("The calibration archive already has an open End exit");
		}
		evidence.addProperty("archivedDragonHealth", dragon.getHealth());
		dragon.setHealth("quarter".equals(ladderHealth) ? dragon.getMaxHealth() / 4 : dragon.getMaxHealth());
		if (enclosed) {
			for (var pos : perimeter) {
				level.setBlockAndUpdate(pos, Blocks.OBSIDIAN.defaultBlockState());
				if (!level.getBlockState(pos).is(Blocks.OBSIDIAN)) {
					throw new AssertionError("The End calibration perimeter did not close at " + pos);
				}
			}
		}
		evidence.addProperty("mode", enclosed ? "enclosed" : "roof-only");
		if (ladderHealth != null) evidence.addProperty("ladderHealth", ladderHealth);
		evidence.addProperty("startingDragonHealth", dragon.getHealth());
		evidence.addProperty("originalDragon", dragon.getUUID().toString());
		evidence.addProperty("originalDog", dog.getUUID().toString());
		evidence.addProperty("owner", owner.getUUID().toString());
		evidence.addProperty("startingOwnerHealth", owner.getHealth());
		evidence.addProperty("startingDogHealth", minimumHealth);
		evidence.addProperty("startingDogSitting", dog.isOrderedToSit());
		evidence.add("startingInventory", ExpeditionCampaignCheckpoint.inventory(owner));
		evidence.add("startingOwnerBlock", position(owner.blockPosition()));
		evidence.addProperty("roofBlocks", roofBlocks);
		evidence.addProperty("perimeterBlocks", enclosed ? perimeter.size() : 0);
		evidence.addProperty("entranceClosedDuringFight", enclosed);
		evidence.add("shelter", position(shelter));
		evidence.add("entrance", position(entrance));
	}

	void observe(ServerLevel level, UUID dogId) {
		if (!(level.getEntity(dogId) instanceof MushroomYorkieEntity dog) || !dog.isAlive()) {
			originalDogMissing = true;
			return;
		}
		minimumHealth = Math.min(minimumHealth, dog.getHealth());
		double displacement = dog.position().distanceTo(dogStart);
		if (displacement > 0.5 && !evidence.has("firstDisplacement")) {
			var first = new JsonObject();
			first.addProperty("tick", level.getGameTime());
			first.addProperty("distance", displacement);
			first.addProperty("sitting", dog.isOrderedToSit());
			evidence.add("firstDisplacement", first);
		}
		maxDisplacement = Math.max(maxDisplacement, displacement);
	}

	void openAfterVictory(ServerLevel level) {
		if (enclosed) {
			level.setBlockAndUpdate(entrance, Blocks.AIR.defaultBlockState());
			level.setBlockAndUpdate(entrance.above(), Blocks.AIR.defaultBlockState());
		}
	}

	void write(Path path, boolean victory) throws IOException {
		evidence.addProperty("minimumDogHealth", minimumHealth);
		evidence.addProperty("maximumDogDisplacement", maxDisplacement);
		evidence.addProperty("originalDogMissingOrDead", originalDogMissing);
		evidence.addProperty("nativeVictory", victory);
		Files.writeString(path, evidence.toString() + "\n");
	}

	private static JsonArray position(BlockPos pos) {
		var result = new JsonArray();
		result.add(pos.getX());
		result.add(pos.getY());
		result.add(pos.getZ());
		return result;
	}
}

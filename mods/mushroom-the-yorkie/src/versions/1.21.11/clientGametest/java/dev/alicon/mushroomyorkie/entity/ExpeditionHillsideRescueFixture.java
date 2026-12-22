package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.Objects;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.monster.zombie.Zombie;
import net.minecraft.world.level.block.Blocks;

/** Restores the pre-contact geometry on a disposable copy of the public d07bRq start. */
final class ExpeditionHillsideRescueFixture {
	private static final long SEED = 2503847965108370924L;
	private static final UUID DOG = UUID.fromString("370c743d-bd57-472c-aa91-d1b5668d18bb");
	private static final BlockPos STEP = new BlockPos(-1589, 78, 266);
	private static final double PURSUER_Z = 264.87;

	private ExpeditionHillsideRescueFixture() {
	}

	static void stage(ClientGameTestContext context, TestServerContext server, UUID ownerId,
			ExpeditionSaveRecovery recovery, Path report) throws IOException {
		if (recovery.benchmarkStart() != ExpeditionBenchmarkStart.STRONGHOLD_FIND || !DOG.equals(recovery.dog())
				|| "1".equals(System.getenv("MUSHROOM_EXPEDITION_PRIVATE_RUN"))) {
			throw new AssertionError("The hillside rescue fixture needs the original d07bRq prepared start");
		}
		var zombieId = server.computeOnServer(minecraft -> {
			var owner = Objects.requireNonNull(minecraft.getPlayerList().getPlayer(ownerId));
			var level = minecraft.overworld();
			if (level.getSeed() != SEED || owner.level() != level || owner.isCreative()
					|| !(level.getEntity(DOG) instanceof MushroomYorkieEntity dog) || !dog.isAlive()
					|| !dog.belongsTo(owner) || !level.getBlockState(STEP).is(Blocks.DIRT)) {
				throw new AssertionError("The public hillside save did not retain its dirt step and original living Mushroom");
			}
			owner.teleportTo(-1587.65, 77, 264.32);
			dog.setPos(-1588.96, 81, 266.68);
			// Hold the ledge for setup. Following the idle owner would bring the dog back downhill before release.
			dog.setOrderedToSit(true);
			var zombie = Objects.requireNonNull(EntityType.ZOMBIE.create(level, EntitySpawnReason.TRIGGERED));
			zombie.setPos(-1588.58, 79, PURSUER_Z);
			zombie.setPersistenceRequired();
			level.addFreshEntity(zombie);
			return zombie.getUUID();
		});
		// Set the retaliation memory after a tick so the native goal sees a new target timestamp.
		// Damaging the zombie during setup knocks it downhill and changes the route under test.
		context.waitTicks(1);
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			if (!(level.getEntity(DOG) instanceof MushroomYorkieEntity dog)
					|| !(level.getEntity(zombieId) instanceof Zombie zombie)) {
				throw new AssertionError("The staged hillside actors were missing before pursuit");
			}
			zombie.setLastHurtByMob(dog);
			zombie.setTarget(dog);
		});
		for (int tick = 0; tick < 40; tick++) {
			var witness = server.computeOnServer(minecraft -> {
				var level = minecraft.overworld();
				if (!(level.getEntity(DOG) instanceof MushroomYorkieEntity dog) || !dog.isAlive()
						|| !(level.getEntity(zombieId) instanceof Zombie zombie) || !zombie.isAlive()) return null;
				var entry = new JsonObject();
				entry.addProperty("dog", DOG.toString());
				entry.addProperty("pursuer", zombieId.toString());
				entry.addProperty("tick", level.getGameTime());
				entry.addProperty("targetingDog", zombie.getTarget() == dog);
				entry.addProperty("dogY", dog.getY());
				entry.addProperty("pursuerY", zombie.getY());
				entry.addProperty("pursuerZ", zombie.getZ());
				entry.addProperty("distance", zombie.distanceTo(dog));
				var heightGap = dog.getY() - zombie.getY();
				var stepState = level.getBlockState(STEP);
				if (zombie.getTarget() != dog || zombie.getZ() <= PURSUER_Z + 0.35
						|| heightGap < 1 || heightGap > 3 || zombie.distanceTo(dog) > 6
						|| !stepState.is(Blocks.DIRT)) return entry;
				var step = new JsonArray();
				step.add(STEP.getX());
				step.add(STEP.getY());
				step.add(STEP.getZ());
				entry.add("step", step);
				entry.addProperty("block", BuiltInRegistries.BLOCK.getKey(stepState.getBlock()).toString());
				dog.setOrderedToSit(false);
				return entry;
			});
			if (witness != null) {
				if (witness.has("step")) {
					Files.writeString(report.resolve("hillside-pursuit.json"), witness.toString());
					return;
				}
				if (tick % 5 == 0) Files.writeString(report.resolve("hillside-pre-contact.jsonl"), witness + "\n",
						StandardOpenOption.CREATE, StandardOpenOption.APPEND);
			}
			context.waitTicks(1);
		}
		throw new AssertionError("The mobile zombie did not pursue the original dog uphill within 40 ticks");
	}
}

package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.server.MinecraftServer;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.entity.EntityTypeTest;
import net.minecraft.world.level.gamerules.GameRules;

/** dLdV6M: final quarry steps and open bed approach, translated from (218,66,167). */
final class ExpeditionEndermanApproach {
	private static final Map<MinecraftServer, Runnable> ACTIVE = new HashMap<>();

	static {
		ServerTickEvents.END_SERVER_TICK.register(server -> {
			var sample = ACTIVE.get(server);
			if (sample != null) sample.run();
		});
		ServerLifecycleEvents.SERVER_STOPPED.register(ACTIVE::remove);
	}

	private boolean slept;
	private boolean provoked;
	private boolean close;

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var witness = new ExpeditionEndermanApproach();
		var start = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var site = owner.blockPosition().above(8);
			level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
			level.setDayTime(13_300);
			for (int x = -6; x <= 6; x++) {
				for (int z = -11; z <= 5; z++) {
					int floor = x == -1 && z == 1 ? -3 : x == -2 && z >= 0 ? -2 : -1;
					for (int y = -3; y <= 5; y++) {
						level.setBlockAndUpdate(site.offset(x, y, z), (y <= floor ? Blocks.STONE : Blocks.AIR).defaultBlockState());
					}
				}
			}
			var foot = site.offset(1, 0, -6);
			var bed = Blocks.WHITE_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.NORTH);
			level.setBlock(foot, bed.setValue(BedBlock.PART, BedPart.FOOT), Block.UPDATE_CLIENTS);
			level.setBlock(foot.north(), bed.setValue(BedBlock.PART, BedPart.HEAD), Block.UPDATE_CLIENTS);
			level.setBlockAndUpdate(site.offset(1, 0, -4), Blocks.CRAFTING_TABLE.defaultBlockState());
			var exit = site.offset(-1, -2, 1);
			owner.teleportTo(exit.getX() + 0.5, exit.getY(), exit.getZ() + 0.5);
			owner.getInventory().add(new ItemStack(Items.WOODEN_SWORD));
			owner.getInventory().add(new ItemStack(Items.MUTTON, 9));
			var mob = EntityType.ENDERMAN.create(level, EntitySpawnReason.TRIGGERED);
			mob.setPos(site.getX() - 0.5, site.getY(), site.getZ() - 2.5);
			mob.setPersistenceRequired();
			level.addFreshEntity(mob);
			ACTIVE.put(minecraft, () -> {
				if (witness.slept) return;
				witness.slept = owner.isSleeping();
				witness.close |= owner.distanceTo(mob) <= 3.5 && owner.hasLineOfSight(mob);
				witness.provoked |= mob.isCreepy() || mob.getTarget() == owner || mob.getHealth() < mob.getMaxHealth();
				// Monsters inside the sleep exclusion box block even a calm night.
				// After the close pass, have the mob walk on past the quarry.
				if (witness.close && !witness.provoked && !witness.slept && owner.blockPosition().closerThan(foot, 2)
						&& mob.getZ() < site.getZ() + 3 && level.getGameTime() % 10 == 0) {
					mob.getNavigation().moveTo(site.getX() + 3.5, site.getY(), site.getZ() + 4.5, 1.0);
				}
				var hit = mob.getLastDamageSource();
				var hurt = owner.getLastDamageSource();
				System.out.println("Enderman approach tick=" + level.getGameTime() + " pitch=" + owner.getXRot()
						+ " distance=" + owner.distanceTo(mob) + " angry=" + mob.isCreepy()
						+ " targeted=" + (mob.getTarget() == owner) + " mobHealth=" + mob.getHealth()
						+ " mobHitBy=" + (hit == null ? "none" : hit.getEntity())
						+ " ownerHitBy=" + (hurt == null ? "none" : hurt.getEntity()));
			});
			return exit;
		});
		context.waitFor(client -> client.player.blockPosition().equals(start));
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 1600; tick += 5) {
			String state = Files.readString(status);
			if ("finished".equals(state)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var dogs = minecraft.overworld().getEntities(EntityTypeTest.forClass(MushroomYorkieEntity.class),
							dog -> dog.isAlive() && dog.belongsTo(owner));
					if (!witness.close || witness.provoked || !witness.slept || !owner.isAlive() || dogs.size() != 1) {
						throw new AssertionError("Expected neutral approach, sleep and adoption. close=" + witness.close
								+ " provoked=" + witness.provoked + " slept=" + witness.slept + " dogs=" + dogs.size());
					}
				});
				context.takeScreenshot("enderman-approach");
				System.out.println("Expedition native neutral Enderman approach passed: slept and adopted");
				return;
			}
			if ("failed".equals(state)) break;
			context.waitTicks(5);
		}
		throw new AssertionError("Neutral Enderman approach did not finish");
	}
}

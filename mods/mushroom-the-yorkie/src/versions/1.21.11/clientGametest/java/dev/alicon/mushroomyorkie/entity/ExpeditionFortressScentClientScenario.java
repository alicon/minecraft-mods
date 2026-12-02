package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import java.util.Arrays;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.core.HolderSet;
import net.minecraft.core.registries.Registries;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.structure.BuiltinStructures;

final class ExpeditionFortressScentClientScenario {
	private static final long SEED = 3863396599730152388L;

	private ExpeditionFortressScentClientScenario() {
	}

	static void verify(ClientGameTestContext context) {
		var started = new AtomicBoolean();
		ClientReceiveMessageEvents.GAME.register((message, overlay) -> {
			if (overlay && message.getContents() instanceof TranslatableContents notice
					&& notice.getKey().equals("message.mushroom_yorkie.scent_start")
					&& Arrays.stream(notice.getArgs()).anyMatch(arg -> arg instanceof Component subject
							&& subject.getContents() instanceof TranslatableContents name
							&& name.getKey().equals("structure.mushroom_yorkie.fortress"))) {
				started.set(true);
			}
		});
		try (var world = context.worldBuilder().setUseConsistentSettings(false).adjustSettings(settings -> {
			settings.setSeed(Long.toString(SEED));
			settings.setDifficulty(Difficulty.NORMAL);
		}).create()) {
			var server = world.getServer();
			var fixture = server.computeOnServer(minecraft -> {
				var level = Objects.requireNonNull(minecraft.getLevel(Level.NETHER));
				level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
				var owner = minecraft.getPlayerList().getPlayers().getFirst();
				var fortress = level.registryAccess().lookupOrThrow(Registries.STRUCTURE).getOrThrow(BuiltinStructures.FORTRESS);
				var located = level.getChunkSource().getGenerator().findNearestMapStructure(
						level, HolderSet.direct(fortress), new BlockPos(0, 64, 0), 28, false);
				if (located == null) throw new AssertionError("The fixture seed did not generate a nearby fortress");
				var entrance = new BlockPos(located.getFirst().getX() - 112, 95, located.getFirst().getZ());
				var scent = StructureScentLocator.findNearest(level, entrance, MushroomTheYorkie.structureScentConfig())
						.orElseThrow(() -> new AssertionError("The generated Nether fortress was not detected"));
				if (scent.target() != StructureScentTarget.FORTRESS || scent.pos().getY() <= 0 || scent.pos().getX() <= entrance.getX()) {
					throw new AssertionError("Expected a fortress piece east of the owner at its generated height: " + scent);
				}
				for (BlockPos pos : BlockPos.betweenClosed(entrance.offset(-3, -1, -5), entrance.offset(27, 3, 5))) {
					level.setBlockAndUpdate(pos, (pos.getY() == entrance.getY() - 1 || pos.getY() == entrance.getY() + 3
							? Blocks.NETHERRACK : Blocks.AIR).defaultBlockState());
				}
				owner.teleportTo(level, entrance.getX() + 0.5, entrance.getY(), entrance.getZ() + 0.5, Set.of(), -90, 0, false);
				var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
				dog.setPos(owner.getX(), owner.getY(), owner.getZ());
				dog.tame(owner);
				dog.setOrderedToSit(true);
				level.addFreshEntity(dog);
				return new Fixture(entrance, dog.getUUID());
			});
			world.getClientWorld().waitForChunksRender();
			context.waitTicks(20);
			if (started.get()) throw new AssertionError("A sitting Mushroom started a fortress scent");
			server.runOnServer(minecraft -> {
				var dog = (MushroomYorkieEntity) minecraft.getLevel(Level.NETHER).getEntity(fixture.dogId());
				dog.setOrderedToSit(false);
			});
			for (int tick = 0; tick < 100 && !started.get(); tick++) context.waitTick();
			if (!started.get()) throw new AssertionError("The client did not receive Mushroom's fortress scent notice");
			context.takeScreenshot("expedition-nether-fortress-scent");
			for (int tick = 0; tick < 80; tick++) {
				if (server.computeOnServer(minecraft -> {
					var dog = (MushroomYorkieEntity) minecraft.getLevel(Level.NETHER).getEntity(fixture.dogId());
					return dog != null && dog.isAlive() && dog.getX() - fixture.entrance().getX() > 4
							&& Math.abs(dog.getY() - fixture.entrance().getY()) < 1;
				})) {
					System.out.printf("Expedition fortress scent passed: seed=%d original dog=%s followed local Nether footing%n",
							SEED, fixture.dogId());
					return;
				}
				context.waitTick();
			}
			throw new AssertionError("Mushroom did not lead the owner toward the fortress under the roof");
		}
	}

	private record Fixture(BlockPos entrance, UUID dogId) {
	}
}

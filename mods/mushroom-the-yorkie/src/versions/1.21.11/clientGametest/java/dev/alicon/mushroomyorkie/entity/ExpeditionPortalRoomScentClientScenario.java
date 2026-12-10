package dev.alicon.mushroomyorkie.entity;

import dev.alicon.mushroomyorkie.MushroomTheYorkie;
import java.util.Arrays;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.world.Difficulty;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.gamerules.GameRules;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionPortalRoomScentClientScenario {
	// The public ljeYBC seed gives us a generated stronghold and a real frame at this elevation.
	private static final long SEED = 398345453187735836L;
	private static final BlockPos RING = new BlockPos(1015, 28, 1567);
	private static final String ROOM_NAME = "structure.mushroom_yorkie.stronghold_portal_room";

	private ExpeditionPortalRoomScentClientScenario() {
	}

	static void verify(ClientGameTestContext context) {
		var started = new AtomicBoolean();
		var following = new AtomicBoolean();
		var arrived = new AtomicBoolean();
		ClientReceiveMessageEvents.GAME.register((message, overlay) -> {
			if (!overlay || !(message.getContents() instanceof TranslatableContents notice)) return;
			boolean identifiesRoom = Arrays.stream(notice.getArgs()).anyMatch(arg -> arg instanceof Component subject
					&& subject.getContents() instanceof TranslatableContents name && name.getKey().equals(ROOM_NAME));
			if (notice.getKey().equals("message.mushroom_yorkie.scent_start")) {
				System.out.println("Portal scent smoke saw start: " + message.getString());
				if (identifiesRoom) started.set(true);
			}
			if (started.get() && (notice.getKey().equals("message.mushroom_yorkie.scent_follow")
					|| notice.getKey().equals("message.mushroom_yorkie.scent_waiting"))) following.set(true);
			if (identifiesRoom && notice.getKey().equals("message.mushroom_yorkie.scent_arrived")) arrived.set(true);
		});
		try (var world = context.worldBuilder().setUseConsistentSettings(false).adjustSettings(settings -> {
			settings.setSeed(Long.toString(SEED));
			settings.setDifficulty(Difficulty.NORMAL);
		}).create()) {
			var server = world.getServer();
			var fixture = server.computeOnServer(minecraft -> {
				var level = minecraft.overworld();
				level.getGameRules().set(GameRules.SPAWN_MOBS, false, minecraft);
				level.getGameRules().set(GameRules.ADVANCE_TIME, false, minecraft);
				level.setDayTime(6_000);
				var center = new ChunkPos(RING);
				for (int dx = -1; dx <= 1; dx++) {
					for (int dz = -1; dz <= 1; dz++) level.getChunk(center.x + dx, center.z + dz);
				}
				var room = StructureScentLocator.findPortalRoom(level, RING)
						.orElseThrow(() -> new AssertionError("The seed did not generate the expected portal room"));
				if (!BlockPos.betweenClosedStream(RING.offset(-4, -2, -4), RING.offset(4, 2, 4))
						.anyMatch(pos -> level.getBlockState(pos).is(Blocks.END_PORTAL_FRAME))) {
					throw new AssertionError("The generated room did not contain a real portal frame");
				}
				if (StructureScentLocator.findPortalRoom(level, RING.above(20)).isPresent()) {
					throw new AssertionError("Detected the portal room from outside the stronghold");
				}
				var player = minecraft.getPlayerList().getPlayers().getFirst();
				var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
				dog.tame(player);
				BlockPos begin = null;
				int dryCorridorCells = 0;
				for (BlockPos cursor : BlockPos.betweenClosed(room.pos().offset(-8, -2, -8), room.pos().offset(8, 2, 8))) {
					var pos = cursor.immutable();
					double distance = pos.distSqr(room.pos());
					if (distance < 25 || distance > 81 || room.room().isInside(pos)
							|| !level.getBlockState(pos).isAir() || !level.getBlockState(pos.above()).isAir()
							|| !level.getBlockState(pos.below()).isFaceSturdy(level, pos.below(), Direction.UP)
							|| StructureScentLocator.findPortalRoom(level, pos).filter(scent -> scent.pos().equals(room.pos())).isEmpty()) continue;
					dryCorridorCells++;
					dog.setPos(Vec3.atBottomCenterOf(pos));
					dog.setOnGround(true);
					var path = dog.getNavigation().createPath(room.pos(), 0);
					if (path != null && path.canReach() && StructureScentTerrain.safeGroundPath(path)) {
						begin = pos;
						break;
					}
				}
				if (begin == null) throw new AssertionError("No native path to " + room.pos() + " from "
						+ dryCorridorCells + " dry corridor cells, entrance=" + level.getBlockState(room.pos())
						+ ", support=" + level.getBlockState(room.pos().below()));
				var start = Vec3.atBottomCenterOf(begin);
				player.teleportTo(level, start.x, start.y, start.z, Set.of(), 0, 0, false);
				dog.setPos(start);
				dog.setOrderedToSit(true);
				level.addFreshEntity(dog);
				return new Fixture(begin, room, dog.getUUID(), dog.getHealth());
			});
			world.getClientWorld().waitForChunksRender();
			context.waitTicks(30);
			if (started.get()) throw new AssertionError("Sitting Mushroom began a portal room lead");
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = minecraft.getPlayerList().getPlayers().getFirst();
				var away = Vec3.atBottomCenterOf(level.getHeightmapPos(Heightmap.Types.MOTION_BLOCKING, fixture.begin()));
				owner.teleportTo(level, away.x, away.y, away.z, Set.of(), 0, 0, false);
				((MushroomYorkieEntity) level.getEntity(fixture.dogId())).setOrderedToSit(false);
			});
			context.waitTicks(10);
			if (started.get()) throw new AssertionError("Mushroom began the lead with his owner out of reach");
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var owner = minecraft.getPlayerList().getPlayers().getFirst();
				var start = Vec3.atBottomCenterOf(fixture.begin());
				owner.teleportTo(level, start.x, start.y, start.z, Set.of(), 0, 0, false);
				// While the owner stood on the surface, vanilla follow-owner may have teleported Mushroom up to him.
				// Bring him back to the corridor too, so the lead starts where the room is in scent range.
				var dog = (MushroomYorkieEntity) level.getEntity(fixture.dogId());
				dog.snapTo(start.x, start.y, start.z, dog.getYRot(), dog.getXRot());
				dog.setDeltaMovement(Vec3.ZERO);
				dog.setOrderedToSit(true);
				dog.setInSittingPose(true);
				dog.getNavigation().stop();
				dog.setOnGround(true);
			});

			// The away phase can start another scent after vanilla teleports the dog. Give
			// that goal a server tick to stop before testing a new lead in the corridor.
			context.waitTicks(5);
			server.runOnServer(minecraft -> {
				var dog = (MushroomYorkieEntity) minecraft.overworld().getEntity(fixture.dogId());
				dog.setOrderedToSit(false);
				dog.setInSittingPose(false);
			});
			for (int tick = 0; tick < 240 && !following.get(); tick++) context.waitTick();
			if (!following.get()) {
				String dogState = server.computeOnServer(minecraft -> {
					var level = minecraft.overworld();
					var dog = (MushroomYorkieEntity) level.getEntity(fixture.dogId());
					var owner = minecraft.getPlayerList().getPlayers().getFirst();
					return dog == null ? "dog missing" : "position=" + dog.blockPosition()
							+ " expectedStart=" + fixture.begin() + " entrance=" + fixture.room().pos()
							+ " owner=" + owner.blockPosition() + " ownerDistance=" + dog.distanceTo(owner)
							+ " roomEnabled=" + MushroomTheYorkie.structureScentConfig().targets().contains("stronghold_portal_room")
							+ " notices=" + MushroomTheYorkie.structureScentConfig().messages()
							+ " dayTime=" + level.getDayTime() + " health=" + dog.getHealth()
							+ " sitting=" + dog.isOrderedToSit() + " hasRoom="
							+ StructureScentLocator.findPortalRoom(level, dog.blockPosition()).isPresent()
							+ " eligible=" + StructureScentEligibility.canSniff(level, dog, MushroomTheYorkie.structureScentConfig());
				});
				throw new AssertionError("No portal room follow prompt, started=" + started.get() + ", " + dogState);
			}
			for (int tick = 0; tick < 160; tick++) {
				boolean inRoom = server.computeOnServer(minecraft -> {
					var level = minecraft.overworld();
					var dog = (MushroomYorkieEntity) level.getEntity(fixture.dogId());
					if (dog == null || !dog.isAlive() || dog.getHealth() < fixture.health()) return false;
					var owner = minecraft.getPlayerList().getPlayers().getFirst();
					if (dog.distanceTo(owner) > 6.0D) throw new AssertionError("Mushroom outran the owner on the portal-room lead");
					if (fixture.room().room().isInside(dog.blockPosition())) return true;
					if (dog.onGround() && dog.distanceTo(owner) > 3.0D) {
						// In this smoke fixture the owner follows the dog's open route up to the room boundary.
						Vec3 step = dog.position();
						owner.teleportTo(level, step.x, step.y, step.z, Set.of(), 0, 0, false);
					}
					return false;
				});
				if (inRoom) {
					if (arrived.get()) throw new AssertionError("Mushroom announced arrival while his owner was still outside");
					server.runOnServer(minecraft -> {
						var level = minecraft.overworld();
						var owner = minecraft.getPlayerList().getPlayers().getFirst();
						var target = Vec3.atBottomCenterOf(fixture.room().pos());
						owner.teleportTo(level, target.x, target.y, target.z, Set.of(), 0, 0, false);
					});
					for (int wait = 0; wait < 40 && !arrived.get(); wait++) context.waitTick();
					if (!arrived.get()) throw new AssertionError("No translated find notice when owner caught up in the portal room");
					System.out.printf("Expedition portal room scent passed: seed=%d same dog=%s start=%s entrance=%s%n",
							SEED, fixture.dogId(), fixture.begin(), fixture.room().pos());
					return;
				}
				context.waitTick();
			}
			throw new AssertionError("Mushroom did not lead into the generated portal room safely");
		}
	}

	private record Fixture(BlockPos begin, StructureScent room, UUID dogId, float health) {
	}
}

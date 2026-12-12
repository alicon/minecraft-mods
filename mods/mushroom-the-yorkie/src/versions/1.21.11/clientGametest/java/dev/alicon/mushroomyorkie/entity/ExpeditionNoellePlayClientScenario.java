package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.entity.event.v1.ServerLivingEntityEvents;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.world.entity.EntitySpawnReason;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.animal.wolf.Wolf;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;

/**
 * #876: a sunny meadow where the controller plays with Mushroom like an 8-year-old (expedition-noelle-play.mjs).
 * Passes when the original Mushroom is alive, still hers and close by at the end. A name-tagged sheep grazes nearby
 * so the friendly-fire monitor (M8) can catch Mushroom going after a pet during the chaos.
 */
final class ExpeditionNoellePlayClientScenario {
	private static final double CLOSE_ENOUGH = 10;
	private static final String PLAYMATE_TAG = "expedition-noelle-playmate";

	static {
		// A wild predator must not kill the fixture's pet before companion play can be tested.
		ServerLivingEntityEvents.ALLOW_DAMAGE.register((victim, source, amount) -> {
			if (victim.getTags().contains(PLAYMATE_TAG)
					&& source.getEntity() instanceof Wolf wolf && !wolf.isTame()) {
				System.out.println("Expedition Noelle playmate protected from a wild wolf");
				return false;
			}
			return true;
		});
	}

	private ExpeditionNoellePlayClientScenario() {
	}

	static void run(ClientGameTestContext context, TestServerContext server, UUID ownerId, Path status) throws IOException {
		var profile = Objects.requireNonNullElse(System.getenv("MUSHROOM_EXPEDITION_NOELLE_PROFILE"), "command-spam");
		var fixture = server.computeOnServer(minecraft -> {
			var level = minecraft.overworld();
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			var start = owner.blockPosition();
			// Leave room for a companion on both sides of the 40-block walk. The first
			// loop around Cupcake reaches eight blocks west before the sheep even moves.
			int margin = 16;
			var meadowMin = start.offset(-margin, 0, -margin);
			var meadowMax = start.east(40).offset(margin, 0, margin);
			int meadowY = start.getY() + 7;
			// Pick the height before changing terrain. A fixed lift from a cave spawn can put the meadow below flowing water.
			for (BlockPos column : BlockPos.betweenClosed(meadowMin.offset(-1, 0, -1), meadowMax.offset(1, 0, 1))) {
				meadowY = Math.max(meadowY, level.getHeight(Heightmap.Types.WORLD_SURFACE, column.getX(), column.getZ()) + 1);
			}
			var home = start.atY(meadowY);
			// A flat meadow with room for the 40-block wander and the run to the next spot.
			for (BlockPos pos : BlockPos.betweenClosed(meadowMin.atY(meadowY - 1), meadowMax.atY(meadowY - 1))) {
				level.setBlockAndUpdate(pos, Blocks.GRASS_BLOCK.defaultBlockState());
			}
			// A two-deep pond 18-24 blocks east for the pond-swim profile (expedition-noelle-play.mjs POND).
			for (BlockPos pos : BlockPos.betweenClosed(home.offset(18, -3, -3), home.offset(24, -3, 3))) {
				level.setBlockAndUpdate(pos, Blocks.DIRT.defaultBlockState());
			}
			for (BlockPos pos : BlockPos.betweenClosed(home.offset(18, -2, -3), home.offset(24, -1, 3))) {
				level.setBlockAndUpdate(pos, Blocks.WATER.defaultBlockState());
			}
			level.setDayTime(1_000);
			owner.teleportTo(home.getX() + 0.5, home.getY(), home.getZ() + 0.5);
			owner.getInventory().setItem(3, new ItemStack(Items.MUTTON, 6));
			var dog = Objects.requireNonNull(ModEntities.MUSHROOM_YORKIE.create(level, EntitySpawnReason.TRIGGERED));
			dog.claimFor(owner);
			dog.setPos(Vec3.atBottomCenterOf(home.east(2)));
			level.addFreshEntity(dog);
			var sheep = Objects.requireNonNull(EntityType.SHEEP.create(level, EntitySpawnReason.TRIGGERED));
			sheep.setCustomName(Component.literal("Cupcake"));
			sheep.addTag(PLAYMATE_TAG);
			sheep.setPos(Vec3.atBottomCenterOf(home.west(5).north(4)));
			level.addFreshEntity(sheep);
			return new Fixture(home, dog.getUUID(), dog.getId(), sheep.getUUID());
		});
		context.waitFor(client -> client.player.blockPosition().equals(fixture.home())
				&& client.level.getEntity(fixture.runtimeId()) instanceof MushroomYorkieEntity);
		Files.writeString(status.resolveSibling("noelle-companion"), fixture.dogId().toString());
		boolean liveView = ExpeditionClientLifecycle.enableLiveView(status);
		Files.writeString(status, "ready");
		for (int tick = 0; tick < 9_000; tick += 5) {
			String result = Files.readString(status);
			if ("finished".equals(result)) {
				server.runOnServer(minecraft -> {
					var owner = minecraft.getPlayerList().getPlayer(ownerId);
					var dog = (MushroomYorkieEntity) minecraft.overworld().getEntity(fixture.dogId());
					if (dog == null || !dog.isAlive() || !dog.isOwnedBy(owner)) {
						throw new AssertionError("Noelle's original Mushroom is gone or no longer hers after playing");
					}
					double distance = Math.sqrt(dog.distanceToSqr(owner));
					if (distance > CLOSE_ENOUGH) {
						throw new AssertionError("Mushroom ended " + Math.round(distance) + " blocks from Noelle after playing");
					}
					var sheep = minecraft.overworld().getEntity(fixture.sheepId());
					if (sheep == null || !sheep.isAlive()) throw new AssertionError("Cupcake the sheep did not survive playtime");
					System.out.printf("Expedition native Noelle play passed: profile=%s dog=%s health=%.1f distance=%.1f%n",
							profile, dog.getUUID(), dog.getHealth(), distance);
				});
				context.takeScreenshot("expedition-survival-noelle-play");
				return;
			}
			if ("failed".equals(result)) break;
			if (liveView) ExpeditionCampaignCheckpoint.captureProgress(context, status.getParent());
			context.waitTicks(5);
		}
		throw new AssertionError("The controller did not finish Noelle play (" + profile + ")");
	}

	private record Fixture(BlockPos home, UUID dogId, int runtimeId, UUID sheepId) {
	}
}

package dev.alicon.mushroomyorkie.entity;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.client.sounds.SoundEventListener;
import net.minecraft.commands.arguments.EntityAnchorArgument;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.world.entity.animal.wolf.WolfSoundVariants;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

final class ExpeditionTrailWarningClientScenario {
	private static final BlockPos BANK = new BlockPos(16, 250, 16);
	private static final String WARNING = "message.mushroom_yorkie.trail_unsafe";

	private ExpeditionTrailWarningClientScenario() {
	}

	static void crossAndWiden(ClientGameTestContext context, TestServerContext server, UUID ownerId, UUID dogId) {
		var farBank = BANK.east(6);
		var lookBack = Vec3.atBottomCenterOf(BANK);
		server.runOnServer(minecraft -> {
			var level = minecraft.overworld();
			level.setDayTime(1_000);
			for (int step = -1; step <= 6; step++) {
				for (int shoulder = -1; shoulder <= 1; shoulder++) {
					if (step < 2 || step > 4 || shoulder == 0) {
						level.setBlockAndUpdate(BANK.offset(step, -1, shoulder), Blocks.STONE.defaultBlockState());
					}
				}
			}
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			owner.teleportTo(BANK.getX() + 0.5, BANK.getY(), BANK.getZ() + 0.5);
			var mushroom = (MushroomYorkieEntity) level.getEntity(dogId);
			mushroom.setNoAi(true);
			mushroom.teleportTo(lookBack.x, lookBack.y, lookBack.z);
		});
		context.waitFor(client -> client.player.blockPosition().equals(BANK)
				&& client.level.getBlockState(farBank.below()).is(Blocks.STONE));
		context.runOnClient(client -> client.player.lookAt(EntityAnchorArgument.Anchor.EYES,
				Vec3.atBottomCenterOf(farBank).add(0, client.player.getEyeHeight(), 0)));
		var input = context.getInput();
		input.holdKey(options -> options.keyUp);
		try {
			context.waitFor(client -> client.player.getX() >= farBank.getX() + 0.1, 60);
		} finally {
			input.releaseKey(options -> options.keyUp);
		}
		context.runOnClient(client -> {
			client.player.lookAt(EntityAnchorArgument.Anchor.EYES, lookBack);
			client.gui.getChat().clearMessages(false);
			client.getToastManager().clear();
		});

		var listening = new AtomicBoolean(true);
		var notices = new AtomicInteger();
		ClientReceiveMessageEvents.GAME.register((message, overlay) -> {
			if (listening.get() && overlay && message.getContents() instanceof TranslatableContents translated
					&& translated.getKey().equals(WARNING)) {
				notices.incrementAndGet();
			}
		});
		var barks = new AtomicInteger();
		var bark = SoundEvents.WOLF_SOUNDS.get(WolfSoundVariants.SoundSet.CUTE).ambientSound().value().location();
		SoundEventListener soundListener = (sound, sounds, range) -> {
			if (bark.equals(sound.getIdentifier()) && Math.abs(sound.getX() - BANK.getX()) <= 3
					&& Math.abs(sound.getY() - BANK.getY()) <= 1 && Math.abs(sound.getZ() - BANK.getZ()) <= 1) {
				barks.incrementAndGet();
			}
		};
		context.runOnClient(client -> client.getSoundManager().addListener(soundListener));
		try {
			server.runOnServer(minecraft -> ((MushroomYorkieEntity) minecraft.overworld().getEntity(dogId)).setNoAi(false));
			context.waitFor(client -> notices.get() > 0 && barks.get() > 0, 120);
			context.takeScreenshot("expedition-trail-warning");
			context.waitTicks(65);
			if (notices.get() != 1 || barks.get() != 1) {
				throw new AssertionError("Expected one action-bar warning and one bark at the same crossing, saw "
						+ notices.get() + " and " + barks.get());
			}
			server.runOnServer(minecraft -> {
				var level = minecraft.overworld();
				var dog = (MushroomYorkieEntity) level.getEntity(dogId);
				if (dog == null || !dog.isAlive() || dog.getY() < BANK.getY() || dog.getX() >= BANK.getX() + 2) {
					throw new AssertionError("Mushroom did not stay on the safe bank");
				}
				for (int step = 2; step <= 4; step++) {
					level.setBlockAndUpdate(BANK.offset(step, -1, -1), Blocks.STONE.defaultBlockState());
					level.setBlockAndUpdate(BANK.offset(step, -1, 1), Blocks.STONE.defaultBlockState());
				}
			});
			context.waitFor(client -> client.level.getEntitiesOfClass(MushroomYorkieEntity.class,
					client.player.getBoundingBox().inflate(2.0)).stream()
					.anyMatch(dog -> dog.getUUID().equals(dogId) && dog.distanceToSqr(client.player) <= 4.0), 120);
			ExpeditionTravelClientGameTest.assertDog(server, ownerId, dogId, Level.OVERWORLD, Level.OVERWORLD, false);
			context.takeScreenshot("expedition-trail-widened");
			System.out.printf("Expedition trail passed: dog=%s warning notices=%d barks=%d%n", dogId, notices.get(), barks.get());
		} finally {
			listening.set(false);
			context.runOnClient(client -> client.getSoundManager().removeListener(soundListener));
		}
	}
}

package dev.alicon.mushroomyorkie.entity;

import net.fabricmc.fabric.api.client.gametest.v1.FabricClientGameTest;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.gamerules.GameRules;

/** Loads and cancels a path in the same synchronized client used by expedition QA. */
public final class ExpeditionBaritoneClientGameTest implements FabricClientGameTest {
	@Override
	public void runTest(ClientGameTestContext context) {
		context.runOnClient(client -> ExpeditionSound.install(null));
		if (!Boolean.getBoolean("mushroom.expedition.baritoneSmoke")) {
			return;
		}
		String version = FabricLoader.getInstance().getModContainer("baritone")
				.orElseThrow(() -> new AssertionError("Baritone was not loaded in the expedition client"))
				.getMetadata().getVersion().getFriendlyString();
		if (!version.equals("1.17.0")) {
			throw new AssertionError("Expected Baritone v1.17.0, got " + version);
		}
		boolean previousPause = context.computeOnClient(client -> client.options.pauseOnLostFocus);
		context.runOnClient(client -> client.options.pauseOnLostFocus = false);
		var builder = context.worldBuilder().adjustSettings(settings -> {
			settings.setName(ExpeditionBaritoneBridgeScenario.SAVE_NAME);
			settings.getGameRules().set(GameRules.BLOCK_DROPS, true, null);
			settings.getGameRules().set(GameRules.RESPAWN_RADIUS, 0, null);
		});
		try (var world = builder.create()) {
			world.getClientWorld().waitForChunksRender();
			context.runOnClient(client -> verifyCancellation(client.player.blockPosition()));
			if (Boolean.getBoolean("playtest.bridge.baritone")) {
				new ExpeditionBaritoneBridgeScenario(context).run(world);
			}
		} finally {
			context.runOnClient(client -> client.options.pauseOnLostFocus = previousPause);
		}
		System.out.println("Expedition Baritone smoke | Fabric " + version
				+ " SHA-256 " + System.getProperty("mushroom.expedition.baritoneSha256") + " | path started and cancelled");
	}

	private static void verifyCancellation(BlockPos start) {
		try {
			Class<?> baritoneApi = Class.forName("baritone.api.BaritoneAPI");
			Class<?> providerApi = Class.forName("baritone.api.IBaritoneProvider");
			Class<?> baritoneType = Class.forName("baritone.api.IBaritone");
			Class<?> customGoalType = Class.forName("baritone.api.process.ICustomGoalProcess");
			Class<?> goalType = Class.forName("baritone.api.pathing.goals.Goal");
			Class<?> inputType = Class.forName("baritone.api.utils.input.Input");
			Class<?> inputHandler = Class.forName("baritone.api.utils.IInputOverrideHandler");
			Object provider = baritoneApi.getMethod("getProvider").invoke(null);
			Object baritone = providerApi.getMethod("getPrimaryBaritone").invoke(provider);
			Object customGoal = baritoneType.getMethod("getCustomGoalProcess").invoke(baritone);
			Object pathing = baritoneType.getMethod("getPathingBehavior").invoke(baritone);
			Object input = baritoneType.getMethod("getInputOverrideHandler").invoke(baritone);
			Object goal = Class.forName("baritone.api.pathing.goals.GoalBlock")
					.getConstructor(int.class, int.class, int.class)
					.newInstance(start.getX() + 12, start.getY(), start.getZ());
			try {
				customGoalType.getMethod("setGoalAndPath", goalType).invoke(customGoal, goal);
				if (!Boolean.TRUE.equals(customGoalType.getMethod("isActive").invoke(customGoal))) {
					throw new AssertionError("Baritone did not activate the requested path");
				}
				inputHandler.getMethod("setInputForceState", inputType, boolean.class)
						.invoke(input, inputType.getField("MOVE_FORWARD").get(null), true);
			} finally {
				try {
					Class.forName("baritone.api.behavior.IPathingBehavior").getMethod("forceCancel").invoke(pathing);
				} finally {
					inputHandler.getMethod("clearAllKeys").invoke(input);
				}
			}
			if (Boolean.TRUE.equals(customGoalType.getMethod("isActive").invoke(customGoal))) {
				throw new AssertionError("Baritone still owns the custom goal after cancellation");
			}
			for (Object key : inputType.getEnumConstants()) {
				if (Boolean.TRUE.equals(inputHandler.getMethod("isInputForcedDown", inputType).invoke(input, key))) {
					throw new AssertionError("Baritone still owns " + key + " after cancellation");
				}
			}
		} catch (ReflectiveOperationException failure) {
			throw new AssertionError("Could not use the pinned Baritone client API", failure);
		}
	}

	static boolean freeLook() {
		return (Boolean) freeLookSetting(null);
	}

	static void setFreeLook(boolean value) {
		freeLookSetting(value);
	}

	private static Object freeLookSetting(Boolean value) {
		try {
			Object settings = Class.forName("baritone.api.BaritoneAPI").getMethod("getSettings").invoke(null);
			Object freeLook = settings.getClass().getField("freeLook").get(settings);
			var current = freeLook.getClass().getField("value");
			if (value != null) current.set(freeLook, value);
			return current.get(freeLook);
		} catch (ReflectiveOperationException failure) {
			throw new AssertionError("Could not access the pinned Baritone freeLook setting", failure);
		}
	}
}

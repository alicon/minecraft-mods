package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonObject;
import java.util.SplittableRandom;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Difficulty;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/** Public practice conditions drawn independently of strategy and arm order. */
record ExpeditionDojoStart(long seed, int offset, int yaw, int time, String weather,
		int extraFood, int health, int hunger, Difficulty difficulty, int mobAdjustment, String nearby) {
	static ExpeditionDojoStart draw(long sessionSeed, int arena, int level) {
		long seed = (sessionSeed * 1_000_003L + arena) ^ (level * 0x9e3779b97f4a7c15L);
		return new ExpeditionDojoStart(seed, draw(seed, "offset", 3) - 1, 45 * draw(seed, "facing", 8),
				new int[] {1_000, 6_000, 12_000, 14_000}[draw(seed, "time", 4)],
				new String[] {"clear", "rain", "thunderstorm"}[draw(seed, "weather", 3)],
				new int[] {0, 1, 3}[draw(seed, "inventory", 3)],
				new int[] {10, 15, 20}[draw(seed, "health", 3)],
				new int[] {8, 14, 20}[draw(seed, "hunger", 3)],
				new Difficulty[] {Difficulty.EASY, Difficulty.NORMAL, Difficulty.HARD}[draw(seed, "difficulty", 3)],
				draw(seed, "mob_density", 3) - 1,
				new String[] {"open", "ruin", "cave"}[draw(seed, "nearby", 3)]);
	}

	private static int draw(long seed, String axis, int count) {
		return new SplittableRandom(seed ^ (long) axis.hashCode() * 0x9e3779b97f4a7c15L).nextInt(count);
	}

	void world(MinecraftServer server) {
		var world = server.overworld();
		server.setDifficulty(difficulty, true);
		world.setDayTime(time);
		boolean rain = !weather.equals("clear");
		boolean thunder = weather.equals("thunderstorm");
		world.setWeatherParameters(rain ? 0 : 6_000, rain ? 6_000 : 0, rain, thunder);
		// Start at the new weather instead of letting the previous arm's rain fade into this one.
		world.setRainLevel(rain ? 1 : 0);
		world.setThunderLevel(thunder ? 1 : 0);
	}

	JsonObject player(ServerPlayer owner, String drill) {
		// Keep the whole player hitbox within even a one-block start.
		double x = offset * 0.18;
		owner.teleportTo(owner.getX() + x, owner.getY(), owner.getZ());
		owner.setYRot(yaw);
		owner.setYHeadRot(yaw);
		owner.setXRot(0);
		boolean hungerDrill = drill.equals("eat") || drill.equals("survive");
		if (!hungerDrill) owner.getFoodData().setFoodLevel(hunger);
		owner.getFoodData().setSaturation(0);
		if (!drill.equals("retreat")) owner.setHealth(Math.min(owner.getMaxHealth(), health));
		int food = hungerDrill ? 0 : extraFood;
		if (food > 0) owner.getInventory().add(new ItemStack(Items.APPLE, food));
		var row = new JsonObject();
		row.addProperty("seed", Long.toString(seed));
		row.addProperty("offset", x);
		row.addProperty("facing", yaw);
		row.addProperty("time", time);
		row.addProperty("weather", weather);
		row.addProperty("extra_food", food);
		row.addProperty("health", owner.getHealth());
		row.addProperty("hunger", owner.getFoodData().getFoodLevel());
		row.addProperty("difficulty", difficulty.getKey());
		return row;
	}
}

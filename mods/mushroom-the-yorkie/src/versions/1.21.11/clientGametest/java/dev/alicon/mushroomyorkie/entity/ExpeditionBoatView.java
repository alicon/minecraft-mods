package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import net.fabricmc.fabric.api.client.gametest.v1.context.ClientGameTestContext;
import net.minecraft.world.entity.vehicle.boat.AbstractBoat;

/** Client observations for the ordinary Survival boat controls. */
final class ExpeditionBoatView {
	private ExpeditionBoatView() {}

	static void sample(ClientGameTestContext context, Path status) throws IOException {
		Path request = status.resolveSibling("boat-observation-request");
		if (!Files.isRegularFile(request)) return;
		String[] query;
		try {
			query = Files.readString(request).split(" ");
		} catch (NoSuchFileException ended) {
			return;
		}
		if (query.length != 2 || !query[0].matches("[0-9]+")) return;
		int id = Integer.parseInt(query[0]);
		JsonObject view = context.computeOnClient(client -> {
			var result = new JsonObject();
			result.addProperty("request", query[1]);
			var player = client.player;
			var level = client.level;
			if (player == null || level == null) return result;
			if (player.getVehicle() != null) result.addProperty("riding", player.getVehicle().getStringUUID());
			if (!(level.getEntity(id) instanceof AbstractBoat boat)) return result;
			result.addProperty("boat", boat.getStringUUID());
			result.addProperty("yaw", boat.getYRot());
			result.addProperty("x", boat.getX());
			result.addProperty("z", boat.getZ());
			var driver = boat.getControllingPassenger();
			result.addProperty("driving", driver == player);
			var passengers = new JsonArray();
			for (var passenger : boat.getPassengers()) passengers.add(passenger.getStringUUID());
			result.add("passengers", passengers);
			return result;
		});
		Path temporary = status.resolveSibling("boat-observation.tmp");
		Files.writeString(temporary, view.toString());
		Files.move(temporary, status.resolveSibling("boat-observation.json"), StandardCopyOption.REPLACE_EXISTING,
				StandardCopyOption.ATOMIC_MOVE);
	}
}

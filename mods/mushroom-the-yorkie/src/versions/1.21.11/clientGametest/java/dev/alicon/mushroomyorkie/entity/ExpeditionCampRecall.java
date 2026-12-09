package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import net.fabricmc.fabric.api.client.gametest.v1.context.TestServerContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.Vec3;

final class ExpeditionCampRecall {
	private final Path request;
	private final Path proof;
	private String attempt;
	private String state;
	private Vec3 settlingAt;
	private Vec3 seatedAt;
	private Vec3 ownerAtStay;
	private Vec3 recallFrom;

	ExpeditionCampRecall(Path report) {
		this.request = report.resolve("camp-recall-request");
		this.proof = report.resolve("native-camp-recall");
	}

	void observe(TestServerContext server, UUID ownerId, UUID originalDog) throws IOException {
		if (originalDog == null || !Files.isRegularFile(this.request)) return;
		String[] requested = Files.readString(this.request).split(" ", 2);
		if (requested.length != 2 || requested[1].isBlank()) throw new IOException("Expected a camp recall attempt ID");
		if (!requested[1].equals(this.attempt)) {
			if (!originalDog.toString().equals(requested[0])) {
				throw new IOException("The recall request did not identify the original Mushroom");
			}
			this.attempt = requested[1];
			this.state = null;
			this.settlingAt = null;
			this.seatedAt = null;
			this.ownerAtStay = null;
			this.recallFrom = null;
		}
		if ("followed".equals(this.state) || !originalDog.toString().equals(requested[0])) return;
		String next = server.computeOnServer(minecraft -> {
			var owner = minecraft.getPlayerList().getPlayer(ownerId);
			if (owner == null || !owner.isAlive() || owner.level().dimension() != Level.OVERWORLD
					|| !(owner.level().getEntity(originalDog) instanceof MushroomYorkieEntity dog)
					|| !dog.isAlive() || !dog.belongsTo(owner)) return null;
			if (this.state == null) return dog.isOrderedToSit() ? null : "ready";
			double distance = dog.distanceTo(owner);
			return switch (this.state) {
				case "ready" -> {
					if (!dog.isOrderedToSit() || !dog.onGround()) {
						this.settlingAt = null;
						yield null;
					}
					// A sit order can take effect during a hop. Start the stay check
					// after Mushroom has landed and held the same position.
					var grounded = dog.position();
					if (this.settlingAt == null || grounded.distanceToSqr(this.settlingAt) > 0.0025) {
						this.settlingAt = grounded;
						yield null;
					}
					this.seatedAt = grounded;
					this.ownerAtStay = owner.position();
					yield "seated";
				}
				case "seated" -> {
					if (!dog.isOrderedToSit() || distance < 2.25 || dog.position().distanceTo(this.seatedAt) > 0.7
							|| owner.position().distanceTo(this.ownerAtStay) < 1.5) yield null;
					yield "waiting-at-distance";
				}
				case "waiting-at-distance" -> {
					if (dog.isOrderedToSit()) yield null;
					if (this.recallFrom == null) this.recallFrom = owner.position();
					yield distance <= 2.3 && owner.position().distanceTo(this.recallFrom) <= 0.7
						&& dog.position().distanceTo(this.seatedAt) >= 0.75 ? "followed" : null;
				}
				default -> null;
			};
		});
		if (next != null) {
			this.state = next;
			Files.writeString(this.proof, this.attempt + " " + next);
			System.out.printf("Expedition camp recall: dog=%s owner=%s result=%s%n", originalDog, ownerId, next);
		}
	}
}

package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.rendering.v1.hud.HudElementRegistry;
import net.minecraft.client.Minecraft;
import net.minecraft.client.CameraType;
import net.minecraft.client.gui.GuiGraphics;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import net.minecraft.util.FormattedCharSequence;

final class ExpeditionDebugHud {
	private static final int MAX_BYTES = 2048;

	static void install(Path report, boolean showOverlay) {
		var view = new AtomicReference<List<String>>(List.of());
		String lane = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_LANE",
				System.getProperty("os.name").startsWith("Mac") ? "Mac" : System.getProperty("os.name"));
		String stage = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_SEGMENT",
				System.getenv().getOrDefault("MUSHROOM_EXPEDITION_STAGE", "Expedition"));
		boolean dojo = stage.equals("dojo") || stage.startsWith("dojo-");
		boolean dojoWatch = dojo && !"0".equals(System.getenv("MUSHROOM_DOJO_WATCH"));
		if (dojoWatch && System.getProperty("os.name").startsWith("Mac")
				&& "follow".equals(System.getenv("MUSHROOM_DOJO_CAMERA"))) {
			Minecraft.getInstance().options.setCameraType(CameraType.THIRD_PERSON_BACK);
			System.out.println("Dojo spectator camera: follow");
		}
		var splash = new AtomicReference<DojoSplash>();
		var caption = new AtomicReference<Caption>();
		var title = new AtomicReference<>(title(lane, stage, "Starting"));
		Minecraft.getInstance().getWindow().setTitle(title.get());
		var reader = Executors.newSingleThreadScheduledExecutor(task -> {
			var thread = new Thread(task, "mushroom-expedition-debug-view");
			thread.setDaemon(true);
			return thread;
		});
		reader.scheduleWithFixedDelay(() -> {
			read(report.resolve("debug-view.json"), view);
			readThought(report.resolve("thought-view.json"), dojoWatch ? null : title, caption);
			if (dojoWatch) {
				readDojo(report.resolve("dojo-watch.json"), lane, title, splash);
			}
		}, 0, dojoWatch ? 400 : 1000, TimeUnit.MILLISECONDS);
		var layout = new Layout();
		HudElementRegistry.addLast(Identifier.fromNamespaceAndPath("mushroom_yorkie", "expedition_debug"), (graphics, ticks) -> {
			var client = Minecraft.getInstance();
			var currentTitle = title.get();
			if (!currentTitle.equals(layout.title) || layout.level != client.level) {
				client.getWindow().setTitle(currentTitle);
				layout.title = currentTitle;
				layout.level = client.level;
			}
			if (!showOverlay || dojo && !dojoWatch) return;
			if (client.level == null || client.options.hideGui) return;
			int width = Math.max(1, Math.min(300, client.getWindow().getGuiScaledWidth() - 16));
			var source = view.get();
			if (width != layout.width || !source.equals(layout.source)) {
				layout.width = width;
				layout.source = source;
				var lines = new ArrayList<FormattedCharSequence>();
				for (int index = 0; index < source.size(); index++) {
					// Every line may wrap once, so a long driver intent or thought is read, not cut off.
					lines.addAll(client.font.split(Component.literal(source.get(index)), width).stream()
							.limit(2).toList());
				}
				layout.lines = List.copyOf(lines);
			}
			int y = 8;
			for (var line : layout.lines) {
				graphics.drawString(client.font, line, 8, y, 0xfffaf4df, true);
				y += 12;
			}
			var thought = caption.get();
			if (thought != null && System.currentTimeMillis() < thought.expiresAt()) {
				int captionWidth = Math.max(1, Math.min(280, client.getWindow().getGuiScaledWidth() * 3 / 5 - 16));
				if (!thought.equals(layout.caption) || captionWidth != layout.captionWidth) {
					layout.caption = thought;
					layout.captionWidth = captionWidth;
					layout.captionLines = client.font.split(Component.literal(thought.text()), captionWidth)
							.stream().limit(2).toList();
				}
				for (var line : layout.captionLines) {
					graphics.drawString(client.font, line, 8, y, 0xffffe3a6, true);
					y += 11;
				}
			}
			if (dojoWatch && splash.get() != null) splash.get().draw(client, graphics);
		});
		System.out.println("Expedition debug HUD setting: " + (showOverlay ? "on" : "off"));
		if (showOverlay) System.out.println("Expedition debug HUD enabled");
		if ("1".equals(System.getenv("MUSHROOM_EXPEDITION_HUD_SAMPLE_FPS"))) {
			var samples = new FrameSamples();
			ClientTickEvents.END_CLIENT_TICK.register(samples::observe);
		}
	}

	private static final class FrameSamples {
		long nextSample;

		void observe(Minecraft client) {
			if (client.level == null || client.player == null || client.screen != null) return;
			long now = System.nanoTime();
			if (now < nextSample) return;
			nextSample = now + TimeUnit.SECONDS.toNanos(1);
			System.out.printf("Expedition frame cadence: tick=%d fps=%d%n", client.level.getGameTime(), client.getFps());
		}
	}

	private static final class Layout {
		int width;
		int captionWidth;
		String title = "";
		net.minecraft.client.multiplayer.ClientLevel level;
		List<String> source = List.of();
		List<FormattedCharSequence> lines = List.of();
		Caption caption;
		List<FormattedCharSequence> captionLines = List.of();
	}

	private record Caption(String text, long expiresAt) {}

	private record DojoSplash(String text, long at) {
		private static final int DURATION_MS = 2400;
		private static final int[] COLORS = {0xffffd54f, 0xffff78a4, 0xff7cdfff, 0xffb1ff7c};

		void draw(Minecraft client, GuiGraphics graphics) {
			long elapsed = System.currentTimeMillis() - at;
			if (elapsed < 0 || elapsed > DURATION_MS) return;
			float phase = elapsed / (float) DURATION_MS;
			int x = client.getWindow().getGuiScaledWidth() / 2;
			int y = client.getWindow().getGuiScaledHeight() / 4;
			int half = Math.max(65, client.font.width(text) / 2 + 14);
			graphics.fill(x - half, y - 7, x + half, y + 17, 0xe624172c);
			graphics.drawCenteredString(client.font, text, x, y, 0xffffec86);
			// Screen-space fireworks keep the celebration off the server and out of world physics.
			for (int spark = 0; spark < 18; spark++) {
				double angle = spark * Math.PI * 2 / 18;
				float radius = (22 + 64 * phase) * (spark % 2 == 0 ? 1 : 0.72f);
				int sx = x + (int) (Math.cos(angle) * radius);
				int sy = y + (int) (Math.sin(angle) * radius + phase * phase * 23);
				int color = COLORS[spark % COLORS.length];
				graphics.fill(sx, sy, sx + 3, sy + 3, color);
			}
		}
	}

	private static void readDojo(Path path, String lane, AtomicReference<String> title,
			AtomicReference<DojoSplash> splash) {
		try (var input = Files.newInputStream(path)) {
			byte[] bytes = input.readNBytes(MAX_BYTES + 1);
			if (bytes.length > MAX_BYTES) return;
			JsonObject dojo = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8)).getAsJsonObject();
			title.set(title(lane, dojo.get("title").getAsString(), dojo.get("belt").getAsString() + " belt"));
			if (dojo.get("award") != null && dojo.get("award").isJsonObject()) {
				var award = dojo.getAsJsonObject("award");
				String text = award.get("text").getAsString();
				if (text.length() <= 36) splash.set(new DojoSplash(text, Instant.parse(award.get("at").getAsString()).toEpochMilli()));
			}
		} catch (IOException | JsonParseException | IllegalStateException | UnsupportedOperationException
				| NullPointerException | DateTimeParseException ignored) {
			// A try can start before its first presentation record.
		}
	}

	private static void readThought(Path path, AtomicReference<String> title, AtomicReference<Caption> caption) {
		try (var input = Files.newInputStream(path)) {
			byte[] bytes = input.readNBytes(MAX_BYTES + 1);
			if (bytes.length > MAX_BYTES) return;
			var value = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
			if (!value.isJsonObject()) return;
			var object = value.getAsJsonObject();
			var narration = object.get("narration");
			JsonObject info = narration != null && narration.isJsonObject() ? narration.getAsJsonObject() : null;
			if (info != null && info.has("source") && info.has("line") && info.has("expiresAt")) {
				String label = "Avatar".equals(info.get("source").getAsString()) ? "Says · " : "Mushroom · ";
				caption.set(new Caption(label + info.get("line").getAsString(), info.get("expiresAt").getAsLong()));
			} else {
				caption.set(null);
			}
			if (title != null && object.has("lane") && object.has("stage") && object.has("objective")) {
				var goal = object.get("objective").getAsString();
				title.set(title(object.get("lane").getAsString(), object.get("stage").getAsString(), goal));
			}
		} catch (IOException | JsonParseException | IllegalStateException | UnsupportedOperationException
				| NumberFormatException ignored) {
			// A report can exist before the controller publishes its first goal.
		}
	}

	private static String title(String lane, String stage, String goal) {
		if (goal.length() > 88) goal = goal.substring(0, 85) + "…";
		return "Mushroom QA · " + lane + " · " + stage + " · " + goal;
	}

	private static void read(Path path, AtomicReference<List<String>> view) {
		try (var input = Files.newInputStream(path)) {
			byte[] bytes = input.readNBytes(MAX_BYTES + 1);
			if (bytes.length > MAX_BYTES) return;
			var value = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
			if (!value.isJsonArray() || value.getAsJsonArray().size() > 5) return;
			var lines = new ArrayList<String>();
			for (var line : value.getAsJsonArray()) {
				if (!line.isJsonPrimitive() || !line.getAsJsonPrimitive().isString()) return;
				String text = line.getAsString();
				if (!text.startsWith("Avatar · ") && !text.startsWith("Mushroom · ")) lines.add(text);
			}
			view.set(List.copyOf(lines));
		} catch (IOException | JsonParseException ignored) {
			// Startup and transient Windows file sharing can precede a complete view.
		}
	}
}

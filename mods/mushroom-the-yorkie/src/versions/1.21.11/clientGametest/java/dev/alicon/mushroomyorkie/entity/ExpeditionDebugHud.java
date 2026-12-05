package dev.alicon.mushroomyorkie.entity;

import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import net.fabricmc.fabric.api.client.rendering.v1.hud.HudElementRegistry;
import net.minecraft.client.Minecraft;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import net.minecraft.util.FormattedCharSequence;

final class ExpeditionDebugHud {
	private static final int MAX_BYTES = 2048;

	static void install(Path report, boolean showOverlay) {
		var view = new AtomicReference<List<String>>(List.of());
		String run = report.getFileName().toString().replaceFirst("^expedition-survival\\.", "");
		String lane = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_LANE", System.getProperty("os.name"));
		String stage = System.getenv().getOrDefault("MUSHROOM_EXPEDITION_SEGMENT",
				System.getenv().getOrDefault("MUSHROOM_EXPEDITION_STAGE", "Survival"));
		var title = new AtomicReference<>(windowTitle(lane, stage, run));
		var watcher = new AtomicReference<>("");
		var reader = Executors.newSingleThreadScheduledExecutor(task -> {
			var thread = new Thread(task, "mushroom-expedition-debug-view");
			thread.setDaemon(true);
			return thread;
		});
		reader.scheduleWithFixedDelay(() -> {
			read(report.resolve("debug-view.json"), view);
			readTitle(report.resolve("thought-view.json"), title, run);
			try (var input = Files.newInputStream(report.resolve("watcher-hud.txt"))) {
				byte[] bytes = input.readNBytes(MAX_BYTES + 1);
				if (bytes.length <= MAX_BYTES) watcher.set(new String(bytes, StandardCharsets.UTF_8).strip());
			} catch (IOException ignored) {
				// The watcher is optional and publishes only occasional captions.
			}
		}, 0, 2, TimeUnit.SECONDS);
		var layout = new Layout();
		HudElementRegistry.addLast(Identifier.fromNamespaceAndPath("mushroom_yorkie", "expedition_debug"), (graphics, ticks) -> {
			var client = Minecraft.getInstance();
			var currentTitle = title.get();
			if (!currentTitle.isBlank() && !currentTitle.equals(layout.title)) {
				client.getWindow().setTitle(currentTitle);
				layout.title = currentTitle;
			}
			if (client.level == null || client.options.hideGui) return;
			int width = Math.max(1, Math.min(300, client.getWindow().getGuiScaledWidth() - 16));
			var source = showOverlay ? view.get() : List.<String>of();
			if (width != layout.width || !source.equals(layout.source)) {
				layout.width = width;
				layout.source = source;
				layout.lines = source.stream().flatMap(line -> client.font.split(Component.literal(line), width).stream())
						.limit(7).toList();
			}
			int y = 8;
			for (var line : layout.lines) {
				graphics.drawString(client.font, line, 8, y, 0xfffaf4df, true);
				y += 12;
			}
			var caption = watcher.get();
			if (!caption.isBlank()) {
				var visible = client.font.split(Component.literal(caption), width);
				if (!visible.isEmpty()) graphics.drawString(client.font, visible.getFirst(), 8, y, 0xfffaf4df, true);
			}
		});
		if (showOverlay) System.out.println("Expedition debug HUD enabled");
	}

	private static final class Layout {
		int width;
		String title = "";
		List<String> source = List.of();
		List<FormattedCharSequence> lines = List.of();
	}

	private static String windowTitle(String lane, String stage, String run) {
		return "Mushroom QA · " + lane + " · " + stage + " · " + run;
	}

	private static void readTitle(Path path, AtomicReference<String> title, String run) {
		try (var input = Files.newInputStream(path)) {
			byte[] bytes = input.readNBytes(MAX_BYTES + 1);
			if (bytes.length > MAX_BYTES) return;
			var value = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
			if (!value.isJsonObject()) return;
			var object = value.getAsJsonObject();
			if (!object.has("lane") || !object.has("stage") || !object.has("objective")) return;
			var goal = object.get("objective").getAsString();
			if (goal.length() > 88) goal = goal.substring(0, 85) + "…";
			title.set(windowTitle(object.get("lane").getAsString(), object.get("stage").getAsString(), run)
					+ " · " + goal);
		} catch (IOException | JsonParseException | IllegalStateException | UnsupportedOperationException ignored) {
			// A report can exist before the controller publishes its first goal.
		}
	}

	private static void read(Path path, AtomicReference<List<String>> view) {
		try (var input = Files.newInputStream(path)) {
			byte[] bytes = input.readNBytes(MAX_BYTES + 1);
			if (bytes.length > MAX_BYTES) return;
			var value = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8));
			if (!value.isJsonArray() || value.getAsJsonArray().size() > 4) return;
			var lines = new ArrayList<String>();
			for (var line : value.getAsJsonArray()) {
				if (!line.isJsonPrimitive() || !line.getAsJsonPrimitive().isString()) return;
				lines.add(line.getAsString());
			}
			view.set(List.copyOf(lines));
		} catch (IOException | JsonParseException ignored) {
			// Startup and transient Windows file sharing can precede a complete view.
		}
	}
}

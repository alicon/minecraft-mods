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

	static void install(Path report) {
		var view = new AtomicReference<List<String>>(List.of());
		var reader = Executors.newSingleThreadScheduledExecutor(task -> {
			var thread = new Thread(task, "mushroom-expedition-debug-view");
			thread.setDaemon(true);
			return thread;
		});
		reader.scheduleWithFixedDelay(() -> read(report.resolve("debug-view.json"), view), 0, 2, TimeUnit.SECONDS);
		var layout = new Layout();
		HudElementRegistry.addLast(Identifier.fromNamespaceAndPath("mushroom_yorkie", "expedition_debug"), (graphics, ticks) -> {
			var client = Minecraft.getInstance();
			if (client.level == null || client.options.hideGui) return;
			int width = Math.max(1, client.getWindow().getGuiScaledWidth() - 16);
			var source = view.get();
			if (width != layout.width || !source.equals(layout.source)) {
				layout.width = width;
				layout.source = source;
				layout.lines = source.stream().flatMap(line -> client.font.split(Component.literal(line), width).stream()).toList();
			}
			int y = 8;
			for (var line : layout.lines) {
				graphics.drawString(client.font, line, 8, y, 0xfffaf4df, true);
				y += 12;
			}
		});
		System.out.println("Expedition debug HUD enabled");
	}

	private static final class Layout {
		int width;
		List<String> source = List.of();
		List<FormattedCharSequence> lines = List.of();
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

package dev.alicon.mushroomyorkie.entity;

import java.nio.file.Files;
import java.nio.file.Path;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.sounds.SoundSource;

/** Mutes the test game while the owner's "Mute Test Games" switch is on: the file MushroomQA/mute-games exists. */
final class ExpeditionSound {
	private static final int CHECK_EVERY_TICKS = 20;

	private ExpeditionSound() {
	}

	static void install(Path report) {
		Path flag = muteFlag(report);
		if (flag == null) return;
		int[] ticks = {0};
		Boolean[] muted = {null};
		ClientTickEvents.END_CLIENT_TICK.register(client -> {
			if (ticks[0]++ % CHECK_EVERY_TICKS != 0) return;
			boolean wanted = Files.exists(flag);
			if (muted[0] != null && muted[0] == wanted) return;
			client.options.getSoundSourceOptionInstance(SoundSource.MASTER).set(wanted ? 0.0 : 1.0);
			muted[0] = wanted;
		});
	}

	/** MushroomQA/mute-games beside the run's report, on any host layout. */
	static Path muteFlag(Path report) {
		for (Path folder = report == null ? null : report.toAbsolutePath(); folder != null; folder = folder.getParent()) {
			if (folder.getFileName() != null && folder.getFileName().toString().equals("MushroomQA")) {
				return folder.resolve("mute-games");
			}
		}
		return null;
	}
}

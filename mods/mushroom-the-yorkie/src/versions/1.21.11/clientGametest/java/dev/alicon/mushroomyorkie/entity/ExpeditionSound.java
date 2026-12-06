package dev.alicon.mushroomyorkie.entity;

import java.nio.file.Files;
import java.nio.file.Path;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.sounds.SoundSource;

/**
 * Mutes every test game while the owner's "Mute Test Games" switch is on: the file MushroomQA/mute-games exists.
 * Installed once per game at the start of every client test, so fixture builders, smokes and trials all obey it.
 */
final class ExpeditionSound {
	private static final int CHECK_EVERY_TICKS = 20;
	private static boolean installed;

	static synchronized void install(Path report) {
		if (installed) return;
		Path flag = muteFlag(report);
		if (flag == null) return;
		installed = true;
		int[] ticks = {0};
		Boolean[] muted = {null};
		ClientTickEvents.END_CLIENT_TICK.register(client -> {
			if (ticks[0]++ % CHECK_EVERY_TICKS != 0) return;
			boolean wanted = Files.exists(flag);
			if (muted[0] != null && muted[0] == wanted) return;
			var volume = client.options.getSoundSourceOptionInstance(SoundSource.MASTER);
			volume.set(wanted ? 0.0 : 1.0);
			System.out.println("Expedition test-game master volume: " + volume.get());
			muted[0] = wanted;
		});
	}

	/** MushroomQA/mute-games beside the run's report, else in the host's standard MushroomQA folder. */
	static Path muteFlag(Path report) {
		for (Path folder = report == null ? null : report.toAbsolutePath(); folder != null; folder = folder.getParent()) {
			if (folder.getFileName() != null && folder.getFileName().toString().equals("MushroomQA")) {
				return folder.resolve("mute-games");
			}
		}
		Path home = Path.of(System.getProperty("user.home"));
		Path mac = home.resolve("Library/Application Support/MushroomQA");
		if (Files.isDirectory(mac)) return mac.resolve("mute-games");
		Path linux = home.resolve(".local/share/MushroomQA");
		if (Files.isDirectory(linux)) return linux.resolve("mute-games");
		return null;
	}
}

package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Map;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;

/** Exposes scent action bars seen by the native expedition player. */
final class ExpeditionScentNotice {
	private static final String NOTICE_PREFIX = "message.mushroom_yorkie.scent_";
	private static final Map<String, String> NOTICE_FILES = Map.of(
			"structure.mushroom_yorkie.ruined_portal", "portal-scent-notice",
			"structure.mushroom_yorkie.village", "village-scent-notice",
			"structure.mushroom_yorkie.fortress", "fortress-scent-notice"
	);
	private final Path status;
	private String tracking;

	private ExpeditionScentNotice(Path status) {
		this.status = status;
	}

	static void watch(Path status) {
		var watcher = new ExpeditionScentNotice(status);
		ClientReceiveMessageEvents.GAME.register((message, overlay) -> {
			if (overlay && message.getContents() instanceof TranslatableContents content) {
				watcher.observe(content);
			}
		});
	}

	private void observe(TranslatableContents content) {
		String key = content.getKey();
		if (key.equals("message.mushroom_yorkie.camp_retreat") || key.equals("message.mushroom_yorkie.camp_recalled")) {
			recordCampNotice(key);
			return;
		}
		if (!key.startsWith(NOTICE_PREFIX)) return;
		String previous = this.tracking;
		String event = key.substring(NOTICE_PREFIX.length());
		switch (event) {
			case "start" -> this.tracking = Arrays.stream(content.getArgs())
					.filter(arg -> arg instanceof Component component
							&& component.getContents() instanceof TranslatableContents target
							&& target.getKey().startsWith("structure.mushroom_yorkie."))
					.map(arg -> ((TranslatableContents) ((Component) arg).getContents()).getKey())
					.findFirst().orElse(null);
			case "arrived" -> this.tracking = null;
			case "lost", "rejoining" -> { }
			case "follow", "waiting", "recovered", "dig_wall" -> { }
			default -> { return; }
		}
		try {
			if (event.equals("arrived") && previous != null) {
				// The harness reads this to trust where Mushroom says he found something (#619).
				Files.writeString(this.status.resolveSibling("scent-arrived-notice"),
						System.currentTimeMillis() + "\n" + previous);
			}
			Path follow = this.status.resolveSibling("scent-follow-notice");
			if (event.equals("follow") || event.equals("waiting")) {
				Files.writeString(follow, System.currentTimeMillis() + "\n"
						+ (this.tracking == null ? "" : this.tracking));
			} else {
				Files.deleteIfExists(follow);
			}
			Path digWall = this.status.resolveSibling("scent-dig-wall-notice");
			if (event.equals("dig_wall")) {
				var args = content.getArgs();
				if (args.length == 6 && args[1] instanceof Component target
						&& target.getContents() instanceof TranslatableContents structure
						&& args[2] instanceof String dog && args[3] instanceof Number x
						&& args[4] instanceof Number y && args[5] instanceof Number z) {
					Files.writeString(digWall, System.currentTimeMillis() + "\n" + structure.getKey() + "\n"
							+ dog + "\n" + x.intValue() + "," + y.intValue() + "," + z.intValue());
				} else {
					Files.writeString(digWall, System.currentTimeMillis() + "\n"
							+ (this.tracking == null ? "" : this.tracking));
				}
			} else {
				Files.deleteIfExists(digWall);
			}
			boolean interrupted = event.equals("lost") || event.equals("rejoining");
			if (previous != null && NOTICE_FILES.containsKey(previous)
					&& (interrupted || !previous.equals(this.tracking))) {
				Files.deleteIfExists(this.status.resolveSibling(NOTICE_FILES.get(previous)));
			}
			if (!interrupted && this.tracking != null && NOTICE_FILES.containsKey(this.tracking)) {
				Path notice = this.status.resolveSibling(NOTICE_FILES.get(this.tracking));
				Files.writeString(notice, Long.toString(System.currentTimeMillis()));
				if (key.endsWith("start")) System.out.printf("Expedition client saw Mushroom's %s%n", notice.getFileName());
			}
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}

	private void recordCampNotice(String key) {
		Path notice = this.status.resolveSibling("camp-retreat-notice");
		try {
			if (key.endsWith("camp_retreat")) {
				Files.writeString(notice, Long.toString(System.currentTimeMillis()));
			} else {
				Files.deleteIfExists(notice);
			}
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}
}

package dev.alicon.mushroomyorkie.entity;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import net.fabricmc.fabric.api.client.message.v1.ClientReceiveMessageEvents;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;

/** Exposes the ruin-scent action bar seen by the native expedition player. */
final class ExpeditionPortalScentNotice {
	private static final String NOTICE_PREFIX = "message.mushroom_yorkie.scent_";
	private static final String RUIN = "structure.mushroom_yorkie.ruined_portal";
	private final Path notice;
	private boolean trackingRuin;

	private ExpeditionPortalScentNotice(Path notice) {
		this.notice = notice;
	}

	static void watch(Path status) {
		var watcher = new ExpeditionPortalScentNotice(status.resolveSibling("portal-scent-notice"));
		ClientReceiveMessageEvents.GAME.register((message, overlay) -> {
			if (overlay && message.getContents() instanceof TranslatableContents content) {
				watcher.observe(content);
			}
		});
	}

	private void observe(TranslatableContents content) {
		String key = content.getKey();
		if (!key.startsWith(NOTICE_PREFIX)) return;
		switch (key.substring(NOTICE_PREFIX.length())) {
			case "start" -> this.trackingRuin = Arrays.stream(content.getArgs())
					.anyMatch(arg -> arg instanceof Component component
							&& component.getContents() instanceof TranslatableContents target
							&& target.getKey().equals(RUIN));
			case "arrived", "lost", "rejoining" -> this.trackingRuin = false;
			case "follow", "waiting" -> { }
			default -> { return; }
		}
		try {
			if (this.trackingRuin) {
				Files.writeString(this.notice, Long.toString(System.currentTimeMillis()));
				if (key.endsWith("start")) System.out.println("Expedition client saw Mushroom's ruin scent notice");
			} else {
				Files.deleteIfExists(this.notice);
			}
		} catch (IOException failure) {
			throw new UncheckedIOException(failure);
		}
	}
}

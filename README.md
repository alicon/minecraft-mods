# Minecraft Mods

Minecraft projects with Java Fabric mods and Bedrock add-ons.

## Mods

- **NARwhal Together**: family-focused multiplayer helpers. Current feature: press `G` to teleport to the next online player.
- **Mushroom the Yorkie**: a tiny pointy-eared Yorkie companion with pet needs, treats, bowls, toys, a softly lit doghouse for sleeping, squirrel chases, lost-dog recovery, and tame/follow/sit behavior.
- **Cops and Robbers**: police cruisers, fire trucks, cops, robbers, bank tellers, and placeable bank/police station kits.

See the [supported versions and device test results](docs/COMPATIBILITY.md#support-matrix) for each mod.

## Layout

```text
mods/
  narwhal-together/
    src/
  mushroom-the-yorkie/
    src/
  cops-and-robbers/
    src/
gradle/
  fabric-mod.gradle
```

Each Java mod has its own `fabric.mod.json`, Java package, assets, and JAR. Shared Fabric/Loom/Modrinth build setup lives in `gradle/fabric-mod.gradle`. Each Bedrock add-on has its own linked packs under the mod's `bedrock/` folder.

## Requirements

- Minecraft Java Edition 1.21.11 by default
- NARwhal Together and Mushroom the Yorkie also support Minecraft Java Edition 1.21.1
- Fabric Loader 0.19.3 or newer for 1.21.11, or 0.16.14 or newer for 1.21.1
- Fabric API for the selected Minecraft version
- Java 21 or newer

## Build

```shell
./gradlew build
```

Distributable jars are written under the active Minecraft target:

```text
build/mods/narwhal-together/<minecraft-version>/libs/narwhal-together-<version>.jar
build/mods/mushroom-the-yorkie/<minecraft-version>/libs/mushroom-the-yorkie-<version>.jar
build/mods/cops-and-robbers/<minecraft-version>/libs/cops-and-robbers-<version>.jar
```

## Bedrock add-ons

Find published `.mcaddon` files under the release's **Assets**. Each release lists the Minecraft versions, devices, and ways to join that were tested. [GitHub Releases](https://github.com/alicon/minecraft-mods/releases)

- [Mushroom the Yorkie](mods/mushroom-the-yorkie/bedrock/README.md) · [Bedrock 0.1.19 prerelease](https://github.com/alicon/minecraft-mods/releases/tag/mushroom-the-yorkie-bedrock-v0.1.19)
- [Cops and Robbers](mods/cops-and-robbers/bedrock/README.md)
- [NARwhal Together](mods/narwhal-together/bedrock/README.md)

## Verification

```shell
./gradlew check
./gradlew check -Ptarget_minecraft_version=1.21.1
```

This runs unit tests plus repo quality gates for layout, metadata links, formatting, file size, versioned-source layout, release notes, forbidden client imports, public API docs, and Javadocs.

## Per-Mod Builds

```shell
./gradlew :narwhal-together:build
./gradlew :mushroom-the-yorkie:build
./gradlew :cops-and-robbers:build
```

## Mushroom Config

Mushroom the Yorkie writes a config file at first launch:

```text
config/mushroom_yorkie.json
```

The main option is `wakeUpSpawnMode`:

- `respawn`: after a successful night in bed, a player gets Mushroom if they do not already have a loaded owned Mushroom; a loaded Mushroom lost from his owner for a full Minecraft day can also return to the bed instead of staying missing.
- `extreme`: each player gets Mushroom only once after sleeping; if he dies, that player does not get another one.

## Engineering Standards

This repo prioritizes maintainability: shared configuration, reusable domain logic, separation of concerns, documented public APIs, and automated tests before manual testing. See [Engineering Principles](docs/ENGINEERING.md).

Helpful process docs:

- [Development Environment](docs/DEVELOPMENT.md)
- [Testing](docs/TESTING.md)
- [Compatibility Policy](docs/COMPATIBILITY.md)
- [Reference Codebases](docs/REFERENCE_CODEBASES.md)
- [Release Guide](docs/RELEASING.md)

## License

These mods are available under the [MIT License](LICENSE).

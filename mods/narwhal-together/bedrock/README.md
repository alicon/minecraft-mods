# NARwhal Together for Bedrock

## Install for a world

Open the `.mcaddon` in Minecraft for Windows, iPhone, or iPad. Activate **NARwhal Together (Behavior)** in the world's Behavior Packs and check that **NARwhal Together (Resources)** is active. Make a test world first. The planned Switch path is to join a Bedrock multiplayer world or Realm that already has both packs active.

## Regroup during play

1. Craft a **Regroup Charm** at a crafting table with one paper and one copper ingot. The same recipe replaces a lost charm. Creative players can get one from the item inventory.
2. Select the charm in the hotbar, aim away from blocks you can interact with, and press the normal Use button. On touch, use the **Regroup** action while holding the charm.
3. Wait two seconds between successful uses. Each use goes to the next online player in alphabetical order, skipping spectators and wrapping to the first name. The charm stays in your hotbar.

Regroup looks for clear, solid ground beside the other player, searching up to three blocks in each horizontal direction and two blocks up or down. If there's no safe landing where they are, wait for them to move. The same feature uses `G` or the configured Controlify shortcut on Java. Bedrock uses its built-in controller inventory and crafting controls.

## Build and test

```shell
python3 scripts/build-bedrock-addon.py narwhal-together
npm --prefix tools/bedrock ci
npm --prefix tools/bedrock run check
python3 scripts/smoke-narwhal-bedrock.py /path/to/bedrock-server.zip build/bedrock/narwhal-together-bedrock-0.1.0.mcaddon
```

The disposable server test reopens a saved charm and exercises native use with simulated Survival players. Pass `--upgrade-from` with an older archive to test a pack upgrade in the same save. Controller, touch, crafting menus, and Realm delivery need client playtests. [Device controls](https://github.com/alicon/minecraft-mods/issues/139) · [Multiplayer regroup](https://github.com/alicon/minecraft-mods/issues/140)

### Two-client Survival upgrade

Rebuild the 0.1.0 archive from repository commit `44fe52406` and the 0.1.1 archive from `e8972f222d65514876f61cb452bfdfb034e24cc1`. The 0.1.0 SHA-256 is `3c3b893cbe47393bac8f449729acc18ce2b71ff1db98e419e30f7769abb9cfbd`. Use the server, companion add-ons and protocol client from the replay below. Run in the same private QA network and use a new evidence directory.

```shell
python3 scripts/smoke-bedrock-joined-regroup.py /path/to/bedrock-server.zip \
  /path/to/narwhal-together-bedrock-0.1.1.mcaddon \
  /path/to/cops-and-robbers-bedrock-0.1.4.mcaddon \
  /path/to/mushroom-the-yorkie-bedrock-0.1.29.mcaddon \
  /tmp/regroup-bedrock-client /path/to/new/upgrade-evidence --craft \
  --upgrade-from /path/to/narwhal-together-bedrock-0.1.0.mcaddon
```

The guest crafts the charm at a workbench and uses it to join the host. The server then saves and loads 0.1.1 in the same world. Both original players rejoin, and the guest uses their saved charm again. `joined-regroup.json` records both server pack versions, the ingredient counts, and the independent clients' feedback.

### Two-client Regroup from a cruiser

This replay pins the following three archives on Linux Bedrock Dedicated Server **1.26.70.3**.

| Pack | SHA-256 |
| --- | --- |
| [NARwhal Together 0.1.1 draft](https://github.com/alicon/minecraft-mods/releases/tag/untagged-28f152b9288db56300cb) | `7815589ac603eb5c1767b993b825e8aa652878e3954a937f42f507bc8a81bec5` |
| [Cops and Robbers 0.1.4 draft](https://github.com/alicon/minecraft-mods/releases/tag/untagged-5bb83fe7c6ce045ae28a) | `5e72e97782909ab0b93947d18a86ff34d2ac5ad25642bf4243d49e66437ff2fe` |
| [Mushroom the Yorkie 0.1.29 release](https://github.com/alicon/minecraft-mods/releases/tag/mushroom-the-yorkie-bedrock-v0.1.29) | `b8a98a2aa1c5fc5bc31c3a0b9b85bc9af8732f97dd0a4465e029654b11c23798` |

Run inside the disposable Linux QA network with loopback and the existing dummy ICE interface, using a new evidence directory.

```shell
go build -C tools/playtest-harness/bedrock -o /tmp/regroup-bedrock-client .
python3 scripts/smoke-bedrock-joined-regroup.py /path/to/bedrock-server.zip \
  /path/to/narwhal-together-bedrock-0.1.1.mcaddon \
  /path/to/cops-and-robbers-bedrock-0.1.4.mcaddon \
  /path/to/mushroom-the-yorkie-bedrock-0.1.29.mcaddon \
  /tmp/regroup-bedrock-client /path/to/new/ride-evidence --ride
```

Two non-operator Survival protocol clients join the same world. The guest boards the original cruiser and uses the charm while riding. Both visits verify that the guest dismounts and regroups beside the host with the charm. The same cruiser and host-owned Mushroom must survive a clean restart. Look for `NARWHAL_JOINED_PASS` and the two visits in `joined-regroup.json`. This test covers server behavior and protocol input. Retail controller, touch and Realm checks remain part of the device playtest.

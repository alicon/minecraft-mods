# Nintendo Switch Bedrock playtests

This driver controls Minecraft on a retail docked Switch. The Mac sends
SwitchNet reports to the ESP32-S3 over Wi-Fi. The Switch receives USB controller
input from the ESP32. A Raspberry Pi reads the dock HDMI feed through the
capture card and streams frames over SSH. The runner uses macOS Vision to
recognize the English client UI and keeps reviewable screenshots locally.

## Check the rig and the local client

Leave the Switch at the Minecraft title or local Worlds menu. The rig check
records a fresh HDMI frame, responds to a visible controller assignment prompt,
and verifies a native HOME round trip before sampling neutral USB reports.
It reserves the shared input lock only for the duration of the check.

```sh
python3 tools/playtest-harness/switch/rig_probe.py \
  --controller-host ESP32_LAN_ADDRESS --capture-host CAPTURE_SSH_HOST \
  --seconds 45 --report-dir build/playtest-reports/switch-rig
```

Two fresh black HDMI frames can trigger up to two short HOME attempts. Missing
or unreadable evidence produces a blocked report. HDMI and USB evidence are
recorded independently. A menu heartbeat stays a menu observation in Multiverse.

For the local single-player gate, install Pillow and use a named disposable
copy reachable in the top rows of Worlds. The native driver reads the selected
row inside its focus outline before pressing Play. It verifies inventory and
the selected Save & Quit button on both joins.

```sh
python3 tools/playtest-harness/switch/local_smoke.py \
  --controller-host ESP32_LAN_ADDRESS --capture-host CAPTURE_SSH_HOST \
  --observed-client-version SWITCH_BUILD --world "Exact Disposable Copy" \
  --report-dir build/playtest-reports/switch-local
```

## Start a run

Keep the docked Switch awake and launch Minecraft under the intended Nintendo
profile. Use a disposable QA world with a safe spawn for the test player.
Joining a Realm starts gameplay immediately, including mob AI and damage.
Start at Minecraft's title or Play menu, or leave Minecraft selected on
HOME with the app already launched. Give the Mac SSH access to the HDMI Pi. The
Pi needs FFmpeg and its UVC capture device at `/dev/video0` in 720p MJPEG mode. Use the local address
of the controller. This rig uses SwitchNet slot 2. Keep the ESP32's native USB
connection in the dock.

```sh
python3 tools/playtest-harness/switch/realm_smoke.py \
  --controller-host ESP32_LAN_ADDRESS --capture-host CAPTURE_SSH_HOST \
  --realm "Realm name" --world "Exact active world label" --account GAMERTAG \
  --report-dir build/playtest-reports/switch-realm-001
```

The default is two separate joins. Use `--joins 1` for a short smoke test and
`--join-timeout` if an initial pack download needs more time. The controller
lock covers all worktrees on the Mac. The runner recognizes controller-order
and required-pack prompts, checks the expected Realm and active world before
joining, opens the inventory, exits to the Play menu, and returns to HOME.
It releases its controller slot on success, timeout or interruption.

Each run writes `report.json`, screenshots, and `capture.log`. Report the actual
client build, route, verified world, and observed checks. A timeout with a
loading or unreadable screen is a blocked run. The rendered client decides
what can be observed. A version in the Realm's world label identifies the
selected world and does not on its own verify a pack checksum.
On the QA Mac, completed runs publish a short Switch checkpoint in
`~/Library/Application Support/MushroomQA/hourly-review/switch-checkpoint.json`
for Astra. It includes the exact route, client version when observed and the
steps reached. Keep full reports and screenshots local. A staged check has no
fresh-Survival campaign milestone.

The smoke mode accepts explicitly reviewed OCR variants with `--world-ocr`
and `--account-ocr`. Record the corresponding screenshot when adding a variant.
Check the intended numeric build before using a variant. Disposable fixture mode
requires exact on-screen world and account labels.
For a smoke check when Minecraft is already open to Play, `--from-play-tabs`
can skip returning to the title. Use this option without `--account` after
confirming the profile yourself.

## Stage a disposable Field Guide check

Build the candidate and export a fresh world with the repo's Bedrock Dedicated
Server fixture builder on its supported Linux host.

```sh
python3 scripts/build-bedrock-addon.py mushroom-the-yorkie
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-switch-field-guide build/playtest-reports/mushroom-switch-guide.mcworld
shasum -a 256 ADDON.mcaddon build/playtest-reports/mushroom-switch-guide.mcworld
```

Import this archive on a supported Bedrock client with Realm owner access.
Use a disposable Realm or an authorized QA slot whose original world was
downloaded and verified first. Select `Mushroom Switch Guide QA` as the active
world. The fixture starts a fresh player on a clear platform with the Field
Guide in slot one. It records preparation once and leaves the inventory in
place on rejoin.

Run the command above with `--world "Mushroom Switch Guide QA" --disposable
--guide-text "Paws earned" --account GAMERTAG`. The runner verifies that the
player's native Use input opens the Guide on both joins. Record the original
pack and fixture archive hashes from staging with the result. The fixture
proves opening and retaining the Guide. Companion state needs a companion
scenario with its own evidence.

## Two independent players

Use the same builder's `--export-expedition-client-lead` option for the
`Mushroom Lead Handoff QA` fixture. Join with the Switch and an independently
controlled Windows Bedrock client signed into a different Microsoft account.
The guest should be a Realm member in Survival. Verify both gamertags on each
client and save both clients' views. Drive the lead handoff through ordinary
controls and capture the fixture's `MUSHROOM_LEAD_HANDOFF_VERIFIED` evidence.
Keep the owner connected while the guest leaves and rejoins to record
`MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED`. Verify both players reconnect after
Save & Quit with `MUSHROOM_LEAD_REOPEN_VERIFIED`. Record which player held or walked
Mushroom, which client observed the change, and the result after rejoining.
The ESP32 firmware has two controller slots. A separate Windows client
exercises an independent Realm connection. See the [firmware notes](firmware/README.md)
for the verified setup and slot coverage.

## Driver checks

```sh
python3 -m unittest discover -s tools/playtest-harness/switch -v
```

Useful setup evidence includes an up-to-date screenshot at the failed state,
pack information when shown, and the capture log. Keep local screenshots,
credentials, Realm backups and exported saves out of Git.

### Pin the disposable LAN server

Install `lane_server.sh`, `lane_media.py`, `lane_addon.py` and the shared
`scripts/bedrock_smoke.py` in the guest's
`~/.local/share/MushroomQA/switch-lane/` before enabling the Mac runner.
Keep the reviewed templates and companion probe in place. The existing SSH
launcher handles both causeway templates and all companion scenarios.

Each LAN scenario selects `addons/mushroom-<sha256>.mcaddon` in the Mac
supervisor directory. The client sends the checked bytes at the start of the
existing server connection. The guest checks their length and digest and
installs both packs into the new disposable copy, preserving the test probe.
The Mac records `requested_addon_sha256` before connecting and only records
`addon_sha256` when the guest reports the matching installation. An older
guest, missing archive or bad transfer stops the trial before the LAN join.

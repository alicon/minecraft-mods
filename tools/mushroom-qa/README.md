# Minecraft QA supervisor

The Mac LaunchAgent checks the Java pool and native device runners every 30 seconds. Java worker lifecycles, checkpoint retries, and memory limits continue to belong to `mushroom-pool`. The Switch runner owns its hardware lease, scenario rotation, recovery, and device evidence. A native Bedrock app that is open at a menu does not count as an unattended runner.

Run `python3 tools/mushroom-qa/install.py` on the Mac. The installed service and its status live in `~/Library/Application Support/MushroomQA/meta-supervisor`. Read `status.json` for available capacity, blockers, dispatch attempts, native observations, and time since the Java frontier advanced. Use `supervisor.py --preview` for a read-only dispatch check. Put a file named `paused` in that directory to suspend top-level dispatch requests. The game-specific runners retain their own pause controls.

## Mac companion and menu bar

Open **Mushroom QA** from Applications or choose **Settings…** from the Yorkie menu. The **Show menu bar icon** switch controls the icon independently of the web app and test runners. The Yorkie’s dot shows the highest-priority status across the fleet and web service. Settings also offers the Multiverse web controls.

Run `python3 tools/mushroom-qa/install-menu.py --dmg ~/Downloads/Mushroom\ QA.dmg` to build the companion’s disk image. Drag the app to Applications and open it. The image includes the companion for Apple silicon and Intel Macs running macOS 13 or later. It uses the local Mushroom QA installation for the runners and Multiverse services. The build is signed for local use and has no Developer ID notarization. For managed Mac installs, run `python3 tools/mushroom-qa/install-menu.py` to update the app and start the menu companion at login through launchd.

**Start Multiverse at login** changes the web app’s next-login behavior. Start and Stop apply to the current session and leave the gameplay runners and telemetry collection active. The companion reads the local supervisor status even while the site is stopped.

The coordinator and the menu app start through per-user LaunchAgents in `~/Library/LaunchAgents`. After a reboot, macOS loads them when this account signs in. The Mac must be awake. The coordinator runs the installed Python program every 30 seconds and wakes a runner when it sees a stale heartbeat or an open worker slot. The Java pool, Switch, and Mac Bedrock jobs own their gameplay and retry schedules. The menu starts and stops the LAN server, Access origin, and tunnel together. Turning off the login option moves those three launch plists to `MushroomQA/menu-bar/web-agent-plists`; the menu can still start them on demand.

To connect a new native runner, add a named entry to `config.json` under `adapters`. Specify its LaunchAgent `job`, a `status_file` relative to MushroomQA, and optionally `pause_file` and `stale_seconds`. The adapter publishes `status`, `reason`, and `observed_at` as an ISO timestamp, with optional `run` and `scenario`. The adapter owns its clients and disposable saves. A stale heartbeat triggers a bounded wake-up of the adapter, and an already running device adapter keeps its lease. Add a unique lowercase `control_id` and a `pause_file` named `paused` within MushroomQA to include the adapter in the operator API. Its runner should check that marker before starting a test.

## Mac retail Bedrock

Run `python3 tools/mushroom-qa/mac-bedrock/install.py --help` for the fixture, profile, and build arguments. Use a disposable `.mcworld` with both embedded mod packs and select the matching signed-in QA profile and release build in Blockintosh. The installer creates a local world named **Mushroom Mac QA**. Grant **Mushroom Mac QA.app** Accessibility and Screen & System Audio Recording in macOS Privacy & Security. The helper captures only the verified Minecraft window. Its checks do not record audio.

The LaunchAgent waits for 90 seconds of desktop idle time before testing and yields when it sees recent keyboard or mouse input. It checks the live client build, profile, and open save before sending in-world input. If Minecraft is closed, it uses the signed-in Blockintosh Play flow and verifies the profile and build before starting it. The check resets its own world from the fixture, confirms movement and inventory through the rendered client, then saves and verifies that the same coordinates return on reopen. It reports bounded retries and saves receipts under `MushroomQA/mac-bedrock/evidence/`. Multiverse imports those receipts and exposes pause, resume, and safe restart through the normal runner controls.

### Background Bedrock gameplay

The **Windows · Bedrock server** runner exercises the Mushroom add-on using
simulated players on Dad's Beast WSL. It uses fresh disposable worlds and
rotates companion follow, guest interference, feeding, and fetch. The Mac
LaunchAgent can dispatch while its desktop is being used. Runner Control
shows the latest state and supports pause, resume, and safe restart. Exact
case, seed, pinned bundle digest, and console output are kept under
`MushroomQA/background-bedrock/evidence`.

On the Mac, package the intended Mushroom add-on and install it with
`python3 tools/mushroom-qa/background-bedrock/install.py ADDON.mcaddon`.
The installer uses the existing Dad's Beast SSH connection. Its Ubuntu
WSL account needs the pinned official BDS 1.26.66.1 archive in
`~/.cache/mushroomqa/bedrock-server-1.26.66.1.zip`. Rendered menus and
retail-client behavior are covered by the device-specific runners.

`providers.py research` accepts a prompt on stdin and prefers Codex. `providers.py hourly` prefers Antigravity Carbon. The `guidance` and `implementation` profiles prefer Codex Astra at high effort and Codex Sol at low effort, respectively. Profiles can fall back during quota, timeout, and response failures. These command-line profiles return advice. Routine launch, retry, pause, and ownership decisions stay in code.

Configure another provider under `providers` with an `argv` array. The adapter reads the prompt from stdin and returns its answer on stdout. Set `prompt_argument` to true for a CLI that takes the prompt as its last argument. Add its name to the ordered list for its role in `profiles`. The existing hourly reviewer can call `advise(meta_directory, 'hourly', prompt, required_headings)` and keep deterministic triage available if model calls fail.

## Gameplay experimentation

Each game or mod supplies scenario setup, a gameplay driver or policy, and assertions based on observed outcomes. Creative, Survival, device, and multiplayer scenarios can share a runner when they use the same ownership and status contract. A strategy model can choose a focused experiment. An implementation model can work on the gameplay driver in an isolated candidate checkout, with its own disposable world and pinned build. Run the candidate and compare independent evidence before promoting it. The control API handles lifecycle on the installed version while that development proceeds.

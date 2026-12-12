# Persistent retail Switch QA

The QA application requests one disposable scenario every 12 seconds through its Switch experiment phase. The on-demand Mac job `com.alicon.mushroom-switch-supervisor` has no timer. A request leaves a running game alone. It runs independently of Codex while the Mac is awake and the QA user's session is logged in.

Set `information_value` to `true` in the installed configuration to use the #197 knowledge store for admission. Each companion scenario keeps a fixed variation for its fixture. A changed pack, verifier, Minecraft version or fixture starts new evidence. The lane skips a settled fingerprint and can take one heartbeat every four hours. A known failure waits for changed inputs. Pinned comparison requests keep their bounded sample plan. An HDMI or controller interruption consumes an attempt without changing the gameplay statistics.

The local scenario opens the named retail Switch QA copy, proves inventory and coordinate-changing movement over HDMI, then confirms Save & Quit. The LAN scenario clones the reviewed causeway template, joins it from the physical Switch and tracks the first verified companion's identity, route and health through read-only server samples in both directions. The Mac retains the screenshots, input outcomes, and LAN service logs. The Linux guest keeps a rolling set of recent scratch world copies.

## Operation

New companion scenarios run before repeated checks. Set `min_interval_seconds` to leave a passing check idle between runs. A failure still has its own bounded retry, with its outcome and evidence preserved. A reviewed configuration change starts a fresh cooldown for that scenario revision. For the Switch, schedule lower-frequency controls and bridge regressions around short cases that deliberately start with an interesting Mushroom interaction already in reach.

The companion scenarios reuse the reviewed candidate add-on and a fresh disposable LAN world. A missed Use gets one retry only while the server still shows the same held item, food count, dog health, sit state, and interaction count. The runner verifies the original target again before retrying and adjusts the camera toward the body if an empty-hand release missed a seated dog. They exercise a feeding interaction and an empty-hand stay/follow interaction with retail controller input. The installed `companion-probe.js` is sourced from `scripts/fixtures/mushroom-bedrock-switch-companion.js`. It stages the player and dog once, then reports read-only observations. Each run records its variation seed. The feeding case varies injury severity, and the stay case varies how far the owner walks away. Product assertions check the original dog and the observed interaction result.

The installed files and logs live in `~/Library/Application Support/MushroomQA/switch-supervisor`. The launch definition lives in `~/Library/LaunchAgents/com.alicon.mushroom-switch-supervisor.plist`. Keep `ProcessType` set to `Interactive` for the controller. The installer retires the old timer between games and saves its definition in `meta-supervisor/standalone-switch.plist`. Without it, launchd throttles the job as background work, which delays the 120 Hz controller stream. SwitchNet drops a session after 1.5 s without a packet, and the patched firmware then detaches USB, so Minecraft shows "Game controller required" mid-run. Measured from launchd on the rig, with the ESP32's `udp_last_packet_age_ms` sampled at 5 Hz for 4 minutes: background gave p99 216 ms and max 427 ms; Interactive gave p99 25 ms and max 42 ms (#449). The LAN route uses the existing Lima guest, Pi discovery relay and Mac Bedrock proxy. A LAN failure backs off independently. The Mac starts its proxy after the disposable server reports ready. If the world never appears in the proxy advertisement, the supervisor opens one fresh proxy session and keeps both logs. A verified NetherNet prompt before the first HUD triggers one retry through the identified disposable world listing. When every scheduled case is cooling down, the supervisor reuses the verified local copy for native movement and inventory coverage. A case that has never passed remains subject to its normal retry. A scheduled local or causeway regression becomes higher priority after five minutes overdue so recurring companion cases cannot starve it. When the console shows a verified expired host or NetherNet connection failure, the supervisor first uses the visible Back to menu action and gives Minecraft time to finish loading. If the verified disconnect dialog stays open, the runner holds one controller connection through the USB handshake and native HOME recovery. It checks the focused Minecraft Close Software control, reopens Minecraft, and verifies the previous profile by its visible avatar before confirming the picker. The supervisor retains the last verified avatar for up to 15 minutes so an interrupted relaunch can resume at the native profile picker. It only continues testing at a verified Minecraft title or Worlds menu. When configured, `qa_account` also verifies the signed-in multiplayer name on the title after a relaunch.

Each Mac proxy launch uses the current IPv4 route to the SwitchNet controller for signaling, discovery and client media. Keep the controller on the Switch LAN. The proxy configuration supplies the ports and the VM upstreams. The Windows retail relay uses the same LAN address for media in both directions.

For an A/B causeway run, `causeway` copies the reviewed baseline template and `causeway-candidate` copies a separate candidate template. Both use the same native route and save checks. Set `lan.addon_sha256` to the digest of the package installed in the selected template so each receipt identifies its build.

The retail LAN lane uses UDP 7551 for NetherNet discovery in its Lima guest. If the guest is starting or another server owns that socket, the supervisor keeps the LAN case queued and runs the verified local world until discovery is ready. Headless Bedrock smoke tests use dynamically allocated RakNet ports. The script-driven smoke fixtures need no network clients, and native Switch fixtures explicitly use NetherNet.

The retail Switch VM uses `lane_vm.yaml` under the persistent `LIMA_HOME` at `~/Library/Application Support/MushroomQA/lima`. The `switch-qa` instance starts under Lima's `io.lima-vm.autostart.switch-qa` LaunchAgent at login and restarts after an unexpected host-agent exit. Set that LaunchAgent's `ProcessType` to `Interactive` too (`plutil -replace ProcessType -string Interactive`, then `launchctl bootout` and `bootstrap`); `limactl start-at-login` writes `Background`, so re-apply it whenever Lima regenerates the plist. The host agent forwards the server's SSH session and the game traffic into the guest. As background work it ran at scheduler priority 4 while Mac Java trials ran at 31, and under that load it went silent long enough for SSH's 16 s keepalive to end the server with the Switch already in the world: 3 of the last 5 joins on Dec 5 ended with `Timeout, server 127.0.0.1 not responding` right after `Player connected` (#449). Its loopback SSH endpoint is port 50643. The supervisor uses a pinned host key and a key restricted to the disposable server launcher. Provision the two reviewed world templates, the pinned Bedrock server and packs, `companion-probe.js`, `lane_server.sh` and `lane_media.py` in the guest's `~/.local/share/MushroomQA/switch-lane`. The instance directory holds the launchd and Lima logs.

The `retail-lead-rejoin` scenario (`kind: retail-pair`) tests the Windows retail host against the physical Switch over the same relay. Install the retail scenario files beside the supervisor. Configure `retail_pair` with the pinned fixture archive and SHA-256, the exact reference-world name in the dedicated Windows profile, both registered accounts, the host's trusted LAN address, the layout-capable OCR binary and `lanprobe`. Give it the reviewed Switch LAN configuration as `relay`. The Windows QA SSH helper must reach the signed-in Windows desktop session. The existing Switch rig lock and a separate Windows host lease protect the two clients.

The supervisor creates a fresh copy and opens it with native Windows input. The guest tries direct discovery near the top of Worlds before using the relay. A verified NetherNet connection failure or a focused world that stays unopened allows one retry on the same disposable world with a native Switch relaunch and a fresh advertisement. Set `aim_feedback` for an archive built with the fixture's lead action bar. The action bar gives the runner the current view ray and lead phase so it can aim both clients through their normal controls. Set `invert_host_look_y` if the registered Windows profile uses inverted vertical look. During the handoff, the Windows QA helper opens each command channel over the same authenticated connection so native input can follow its observed frame promptly. If a channel fails, cleanup checks whether its command reached Windows before taking a new screenshot. When the first Switch A press leaves the retail row focused, the runner moves off and rechecks the exact row before the next press. The tether-post fixture also shows the native fence and knot targets. The owner can tie the original dog to the post, the guest can take over and walk him, and the guest can release him by breaking the knot. The marked walking route guides the guest toward a safe waypoint. The fixture measures the original dog’s displacement before it advances to release. The action bar reports handoff and rejoin only when the fixture verifies both outcomes. Each client has its own frame for those assertions. Full Windows storage is reported directly from the volume or native warning, and exiting after that warning cannot count as Save & Quit. The job ledger requires the matching frame hashes, both Save & Quit receipts, and Windows client exit before counting the attempt. Test copies remain available for diagnosis.

If the client returns to Worlds before entering the disposable LAN world, the
runner tries the verified listing once more. A fresh server disconnect and a
confirmed Worlds screen can trigger that retry before the full join timeout.
If Guardian requests Microsoft authentication on the first join, the runner
reopens Minecraft on the same profile and waits for sign-in before that retry.
A second Guardian response ends the join as blocked.
If a verified server accepts the Switch but Minecraft stays on Loading, the
runner saves the first logs, stops the disposable server and retries once on a
fresh copy with the original test seed after a clean shutdown.

Request manual use by creating the `paused` file in the supervisor directory. Wait until `status.json` reports `held` and no process holds the sibling `switch-input.lock`. Remove `paused` to resume. Other QA drivers may claim the shared `switch-input.lock` directly. The supervisor defers without consuming a retry when another driver holds it.

## Status and evidence

- Install `lane_media.py` beside `lane_server.sh` in the QA Linux guest. The helper binds the disposable server's guest-address UDP media ports on guest loopback so Lima can forward them to the Mac. The BDS log records each mapped port as `MUSHROOM_SWITCH_MEDIA_FORWARD`.
- `status.json` contains `status`, `reason`, `observed_at` and, while applicable, `run`, `scenario` and `retry_at`. Times in `retry_at` use Unix seconds.
- `rotation.json` holds `next` and each case's latest run, outcome, reason, failure count and next retry. Failed and blocked scenarios use a 30-second to 15-minute backoff. A passing result resets that scenario's backoff. Shared console failures use the separate `rig` entry with a one-minute retry and preserve both scenarios' backoff history. `failure_scope: "rig"` on a status or receipt identifies the shared retry.
- The shared `switch-session.json` identifies the PID, run and latest console observation. It is valid only while the same PID holds `switch-input.lock` and the native observation remains fresh. Verified input extends active play for eight seconds while HDMI still shows the in-world state.
- Each `switch-evidence/supervised-…` directory contains `report.json` and `lane-result.json`. A product assertion yields `failed`. A hardware, connection or world-selection failure yields `blocked` with the reason and a frame when available.
- During console recovery, the supervisor can dismiss the Nintendo eShop 2622-1502 dialog with B once the controller is connected and HDMI confirms the dialog. If using Back to menu from Minecraft's NetherNet disconnect brings the eShop dialog back, the supervisor checks that the disconnect is still visible before relaunching. It requires Minecraft's title or Worlds before it starts a scenario.
- When the installed verifier changes, the app can use the archived late-pickup receipt from a previously qualified rescue to start a fresh baseline, candidate and guard comparison on the same fixture. It uses the newly verified timing after those native runs qualify it.


The companion rotation also supports `companion-rescue`. This case takes the
player and original injured Mushroom across a narrow ice shelf to recover
dropped cooked supplies. The test stages the terrain and inventory, observes
the companion from the server, and uses the retail Switch for feeding,
steering, and collecting the supplies. The exit fence keeps Mushroom in reach
while the client loads and opens after the first verified meal. The run records
the dropped item's position, pickup, player movement, and the dog's last position
if he times out. If feeding leaves the camera facing away from the ledge, the
runner uses calibrated turns and checks the new heading before starting the
walking attempts. The seed varies starting health and the spare tool.

## Native comparisons requested by Mushroom QA

The app can queue a dry causeway comparison in `switch-supervisor/native-comparisons`.
The Switch supervisor executes each request under the same scheduler and rig locks as
ordinary play. It uses its configured disposable causeway slots. The app records the
console version, Switch verifier and OCR digests, the common configuration digest,
and the declared baseline and candidate pack digests. A completed native receipt is
reused after a coordinator restart. An interrupted run without a receipt is withheld.

The round-trip comparison starts on the west bank and requires the baseline to
reproduce a following timeout on either leg. The candidate and a fresh-world repeat
must complete both directions in the same order with the original
dog at full health. Each counted run must verify Save & Quit and a clean server stop.
An infrastructure failure or a different starting bank withholds the comparison.
The comparison is evidence for a Bedrock product change and does not authorize an
add-on deployment or modify the regular rotation.

The application can propose a controller-only rescue timing change from a
native timeout whose server trace subsequently records the original player's
supply pickup. Through the usual hardware lease it replays the original seed
with the existing timing, then tries up to 30 server ticks of settling on that
seed and a second seed. Settling uses read-only observations and sends no
extra controller input. The dog, inventory, health and cleanup checks are
unchanged. An interrupted aiming setup gets one retry after clean exit.
The guest records the digest of the exact fixture script staged for each run.
The source run, baseline, candidate, and second-seed check must share that
digest. The selected timing applies only when the next world's fixture still
matches. Two matching controller timeouts on distinct seeds
restore the previous timing. Product failures remain visible as product
failures. The app stores the release and its native provenance in
`switch-supervisor/rescue-controller-release.json`.

## Verify a 24-hour run

Run `python3 lane_soak.py <supervisor-directory> <evidence-directory>` to audit the current streak. The audit recognizes a live case when its PID holds the Switch lock and its dispatch, HDMI observation, or LAN startup log is fresh. A dispatch can cover the first 30 seconds before HDMI reports the new run. The command counts through the latest completed receipt and reports the previous interruption. It requires both local and LAN gameplay during the streak. Hardware and harness blocks, operator holds, missing receipts, failed cleanup, and gaps beyond 30 seconds between scheduled cases reset the streak. A confirmed product failure with native movement and verified cleanup still counts as a test.

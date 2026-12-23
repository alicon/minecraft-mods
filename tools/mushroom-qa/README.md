# Minecraft QA supervisor

Mushroom QA owns a persistent Mac LaunchAgent that checks the Java pool and native device runners every 30 seconds. It also starts the evidence-driven incident worker when the coordinator is healthy. Java worker lifecycles, checkpoint retries, and memory limits belong to `mushroom-pool`. The Switch runner owns its hardware lease, scenario rotation, recovery, and device evidence.

The application requests a Java pool check every 90 seconds, a Mac retail Bedrock check every 30 seconds, a background Bedrock server check every 15 seconds and a Switch check every 12 seconds. All four jobs are available on demand through launchd. The installer removes their timers between runs and keeps the original property lists in the supervisor directory. A Java dispatch hold still allows pool health observations. Pausing the entire application stops all four schedules. The application records the launch request in `last_exit`. Verify the work in `dads-beast/pool-state.json`, `mac-bedrock/status.json`, `background-bedrock/status.json` or `switch-supervisor/status.json`.

Run `python3 tools/mushroom-qa/install.py` on the Mac. The service records its heartbeat and worker processes in `~/Library/Application Support/MushroomQA/meta-supervisor/application-status.json`. Read `status.json` for capacity, blockers, dispatch attempts, native observations, and time since the Java frontier advanced. Use `supervisor.py --preview` for a read-only dispatch check.

## Mac companion and menu bar

Open **Mushroom QA** from Applications or choose **Settings…** from the Yorkie menu. The **Show menu bar icon** switch controls the icon independently of the web app and test runners. The Yorkie’s dot shows the highest-priority status across the fleet and web service. Settings also offers the Multiverse web controls.

In **Settings → Chief of Staff**, select **Codex**, then **gpt-6.3-astra** and **persistent** effort for long-running work. Changing a setting relaunches the chief. Selecting another Codex model resets persistent effort to **Default**. Worker settings stay separate.

Run `python3 tools/mushroom-qa/install-menu.py --dmg ~/Downloads/Mushroom\ QA.dmg` to build the companion’s disk image. Drag the app to Applications and open it. The image includes the companion for Apple silicon and Intel Macs running macOS 13 or later. It uses the local Mushroom QA installation for the runners and Multiverse services. The build is signed for local use and has no Developer ID notarization. For managed Mac installs, run `python3 tools/mushroom-qa/install-menu.py` to update the app and start the menu companion at login through launchd.

**Start Multiverse at login** changes the web app’s next-login behavior. Start and Stop apply to the current session and leave the gameplay runners and telemetry collection active. The companion reads the local supervisor status even while the site is stopped.

Opening Mushroom QA connects to the service or starts it if needed. Both use per-user LaunchAgents in `~/Library/LaunchAgents`. After a reboot, macOS loads them when this account signs in and the Mac is awake. **Pause QA loop** suspends new automatic dispatch and investigations while current work finishes. This setting persists across login and app restarts. **Start QA loop** releases the application's pause and preserves individual device holds. The same controls are available through `application.py disable` and `application.py enable` in the installed service directory.

The web controls start and stop the LAN server, Access origin, and tunnel together. Turning off the web login option moves those three launch plists to `MushroomQA/menu-bar/web-agent-plists`. The menu can still start them on demand.

To connect a new native runner, add a named entry to `config.json` under `adapters`. Specify its LaunchAgent `job`, a `status_file` relative to MushroomQA, and optionally `pause_file` and `stale_seconds`. The adapter publishes `status`, `reason`, and `observed_at` as an ISO timestamp, with optional `run` and `scenario`. The adapter owns its clients and disposable saves. A stale heartbeat triggers a bounded wake-up of the adapter, and an already running device adapter keeps its lease. Add a unique lowercase `control_id` and a `pause_file` named `paused` within MushroomQA to include the adapter in the operator API. Its runner should check that marker before starting a test.

## Private Bedrock teammate sessions

From a source checkout on the Mac, start an explicit QA session using a Linux `bedrock-visit` built from that checkout and a Mushroom add-on. Set the owner to the offline test profile that will join the private job. The foreground command holds the ordinary Linux and Background Bedrock leases and waits behind release work. Use a second terminal or the coordinator's subprocess API to read status and stop.

```sh
python3 tools/mushroom-qa/application.py teammate start --owner PoppyGuest \
  --owner-id 47a9ed12-565a-47d7-8750-11d7c8283936 --helper /path/to/linux-bedrock-visit \
  --addon /path/to/mushroom.mcaddon --seconds 900 --lumber
python3 tools/mushroom-qa/application.py teammate status
python3 tools/mushroom-qa/application.py teammate stop
```

The Mac coordinator admits one launch at a time. An operator pause on the application or Background Bedrock holds pending starts. The temporary worker unit hosts one fresh private world and ends on an operator stop or its time limit. Status and native shutdown evidence are under `MushroomQA/bedrock-teammate`. Each separately controlled owner client must join from the private job's network.

Add `--admission-seconds 600` to keep one explicit request eligible during a longer worker queue. Release work keeps first claim, and the pending request can still be stopped from a second terminal.

The Mac menu shows **Private Bedrock QA** after an operator explicitly approves a checkout, offline test profile, and local assets in `MushroomQA/menu-bar/private-teammate.json`. Starting asks for confirmation of that profile and the approved file contents, then uses the same foreground coordinator in a background subprocess. An approved protocol client must share the private Linux job network to join. The test world is reachable only inside that job.

```json
{
  "enabled": true,
  "checkout": "/absolute/path/to/minecraft-mods",
  "owner": "PoppyGuest",
  "owner_uuid": "47a9ed12-565a-47d7-8750-11d7c8283936",
  "helper": "/absolute/path/to/linux-bedrock-visit",
  "addon": "/absolute/path/to/mushroom.mcaddon",
  "seconds": 900,
  "lumber": false,
  "observe": false,
  "supervise": false
}
```

Removing approval hides the entry after the session stops. The menu keeps the stop control for the run it started while that session is running. If the selected run has already changed, refresh before stopping the current session.

An isolated QA profile can explicitly select `"supervise": true` with the fixed offline `PoppyGuest` identity shown above. **Start Supervised QA…** starts the marked-lumber world and the offline watcher using the confirmed file digests. The supervised profile waits up to 900 seconds under ordinary admission. Set `"admission_seconds"` to choose another wait within 30–900 seconds. Release work keeps priority.

After that exact menu-owned run is ready, **Run Scripted QA Owner Demo** joins the fixed test avatar inside the private Linux job. The avatar sends help, stop, delivery and dismissal through normal Bedrock chat. **Stop Private Bedrock QA** remains available while the demo runs. The client receipt is `menu-demo.json` in that run's evidence directory. This receipt is for isolated QA. It does not establish human owner approval, retail client input, or Switch joining.

For watcher development, add `--observe` on start or explicitly approve `"observe": true` in the menu configuration, then read `python3 tools/mushroom-qa/application.py teammate observe`. The read-only response exposes the current private run, helper position estimate, visible owner position, original Mushroom actor and visibility, and the helper's active task. Owner position disappears on departure. The coordinator reports unavailable when the session is unapproved for observation, ended, or the sample is stale. It retains no chat text in the observation and advertises only the `observe` capability. This surface uses the local command and the existing private worker connection.

For protocol QA with the dedicated `PoppyGuest` test profile, copy the ready run ID from `teammate status` and run `python3 tools/mushroom-qa/application.py teammate guest --run RUN_ID`. The default guest loads the session's resource packs, spawns, and sends a short forward input. The `owner-first`, `owner-return`, and `bystander` roles drive the existing scripted multiplayer checks. Each guest runs inside the same private Linux network and downloads its packs into a fresh temporary directory. The command returns the test client's receipt. Retail clients and devices have no join route through this command.

For a scripted watcher test, start the dedicated `PoppyGuest` session with `--observe --watcher-actions`. `Pickles, follow me` from the nearby verified owner enables approved watcher messages for that visit. `Pickles, stop`, dismissal and leaving revoke the grant. `BedrockTeammateBridge` in `tools/mushroom-watcher/bedrock_teammate.py` accepts `tools/list` and `tools/call` with the same `chat` arguments used by the Java bridge. It advertises `chat` only while the owner grant is visible. `teammate chat --run RUN_ID --message "I'm ready to help."` exercises the same action from the coordinator. The helper enforces the allowed messages and a speech cooldown, then sends normal Bedrock chat. The transport is the existing worker connection and a private Unix socket. The Mac menu does not start this watcher test.

An idle, authorized helper in the plain watcher test world can also `go_to` the single yellow staging spot at `64.5, 101, 51.5` to give the owner room. It advertises that destination when the staging lane is available. The action acknowledges that movement started. Observe progress separately. The helper stops when the owner cues another task, enters the lane, leaves, says stop or dismisses the helper.

In the `--lumber` watcher test, an idle, authorized PicklesBot instead advertises `gather_log` while the tagged oak is available. This starts the normal Survival harvest and puts the log in the helper's inventory. `Pickles, bring me the log` from the owner still controls delivery. The watcher has no delivery or arbitrary break tool.

To run the whole offline watcher loop, add `--supervise` and both approved file digests to the private PoppyGuest `teammate start` command. The coordinator enables the lumber layout and starts one local watcher when the exact private worker is ready. In game, say **Pickles, help with wood** to delegate gathering. PicklesBot announces the task in chat. **Pickles, stop** cancels it, and leaving or dismissing PicklesBot revokes the request. Ask **Pickles, bring me the log** to receive the harvested item. The watcher waits for native owner requests, uses only the marked oak action, and writes its decisions into `watcher.jsonl` in the private run's evidence directory. No model connection is used. The Mac menu has no supervised mode enabled by default.

## Mac retail Bedrock

Run `python3 tools/mushroom-qa/mac-bedrock/install.py --help` for the fixture, profile, and build arguments. Use a disposable `.mcworld` with both embedded mod packs and select the matching signed-in QA profile and release build in Blockintosh. The installer creates a local world named **Mushroom Mac QA** and uses Zig to build the Windows keyboard helper. Zig 0.15.2 is the tested version. Set `--inventory-key` to match the QA profile's keyboard layout. For managed adoption and companion trails, use distinct C and E bindings for Inventory and Use in that profile. Full Keyboard Gameplay provides C for Inventory and E for Use by default. Grant **Mushroom Mac QA.app** Accessibility and Screen & System Audio Recording in macOS Privacy & Security. The helper captures only the verified Minecraft window. Its checks do not record audio.

The LaunchAgent can dispatch while the Mac is in use. It checks the live client build, profile, and open save, and sends input directly to the verified game process while it is in the background. It yields if the retail client is in the foreground. If Minecraft is closed, the helper restores the configured QA profile in Blockintosh before selecting that profile’s retail build. It presses Play only after verifying both selections. The check resets its own world from the fixture, confirms movement and inventory through the rendered client, then saves and verifies that the same coordinates return on reopen. It reports bounded retries and saves receipts under `MushroomQA/mac-bedrock/evidence/`. Multiverse imports those receipts and exposes pause, resume, and safe restart through the normal runner controls.

On a Mac with an Apple Development certificate, pass `--signing-identity "Apple Development:"` to `mac-bedrock/install.py` during setup. If several identities match, use the desired certificate name. The runner saves the selected name locally and verifies the signed helper before replacing it. A changed signing identity can require a new macOS recording grant. An unconfigured install keeps the ad hoc default.

Mac retail records the last verified checkpoint in each attempt. Two attempts
that stop at the same checkpoint put that work on hold and open one incident
for the QA reviewer. Recovery checks read the client without sending input.
A startup hold clears when the expected menu becomes readable. Later holds
require a changed client and a verified menu before the runner tries again.

### Background Bedrock gameplay

The **Windows · Bedrock server** runner exercises the Mushroom add-on using
simulated players on Dad's Beast WSL. It uses fresh disposable worlds and
rotates companion follow, guest interference, feeding, and fetch. The QA application
requests a run when the coordinator is healthy, even while the desktop is in use. Runner Control
shows the latest state and supports pause, resume, and safe restart. Exact
case, seed, pinned bundle digest, and console output are kept under
`MushroomQA/background-bedrock/evidence`.

On the Mac, package the intended Mushroom add-on and install it with
`python3 tools/mushroom-qa/background-bedrock/install.py ADDON.mcaddon`.
The installer uses the existing Dad's Beast SSH connection. Its Ubuntu
WSL account needs the pinned official BDS 1.26.66.1 archive in
`~/.cache/mushroomqa/bedrock-server-1.26.66.1.zip`. Rendered menus and
retail-client behavior are covered by the device-specific runners.

The QA coordinator records terminal Bedrock receipts with verified Git source
under `MushroomQA/bench/results/<revision>/bedrock-*.json`. The shared rows keep
the native lane, client, input, join route, and available fixture and package
digests. Native receipts remain the evidence of record. The Mac installer
attests its source when it matches the checked-out commit. After staging a
Switch release, attest the installed files with
`python3 tools/mushroom-qa/bedrock_source.py --switch-source /path/to/switch-supervisor/source --revision <commit>`.
Historical receipts without a source revision remain available to triage.

`providers.py research` accepts a prompt on stdin and prefers Codex. `providers.py hourly` prefers Antigravity Carbon. The `guidance` and `implementation` profiles prefer Codex Astra at high effort and Codex Sol at low effort, respectively. Profiles can fall back during quota, timeout, and response failures. These command-line profiles return advice. Routine launch, retry, pause, and ownership decisions stay in code.

Configure another provider under `providers` with an `argv` array. The adapter reads the prompt from stdin and returns its answer on stdout. Set `prompt_argument` to true for a CLI that takes the prompt as its last argument. Add its name to the ordered list for its role in `profiles`. The existing hourly reviewer can call `advise(meta_directory, 'hourly', prompt, required_headings)` and keep deterministic triage available if model calls fail.

## Gameplay experimentation

Each game or mod supplies scenario setup, a gameplay driver or policy, and assertions based on observed outcomes. Creative, Survival, device, and multiplayer scenarios can share a runner when they use the same ownership and status contract. A strategy model can choose a focused experiment. An implementation model can work on the gameplay driver in an isolated candidate checkout, with its own disposable world and pinned build. Run the candidate and compare independent evidence before promoting it. The control API handles lifecycle on the installed version while that development proceeds.

Set `rotate_creative_scenarios` to `true` in the supervisor config to have
the scenario scout propose one Mac Java stress scenario per 15-minute cycle.
With a standing Java plan configured, a verified recurring native failure can
use the wider catalog turn to replay its closed Survival checkpoint. Each
proposal keeps its ID across retries. The scout records the chosen adapter and
failure kind in
`meta-supervisor/creative-scout.json`. Proposals enter the existing review
queue. Run `scenario_scout.py --qa-home PATH --creative-cycle` to exercise
one cycle against a disposable QA home.

Open software incidents retain a scheduled QA follow-up after their first review. The worker inspects incident evidence, asks for another strategy when it finds materially different evidence, and checks whether the native runner can retry. A Windows Bedrock server incident can request one focused replay of the recorded case and seed on the same bundle. The runner returns to its regular rotation afterward. The dashboard displays the next actor and the scheduled QA check. **Needs you** is reserved for a verified operator step.

The incident installer stages pinned revisions of the complete repository in a QA-owned Git store. Sol edits a disposable worktree of the incident's staged revision. The coordinator replays the submitted focused Python or Node regression on a clean worktree of that revision and on the candidate. A patch that fails at the expected assertion on the baseline and passes on the candidate earns a local handoff with a Git bundle, patch, exact commits, and test receipt. Astra reviews the patch in a separate read-only session. When the app has a verification recipe for that change, it schedules the reviewed build for native evaluation automatically. A candidate outside the supported recipes remains available for integration with its review and test receipts.

After the Bedrock server guest crosshair stall, the app can test a bounded reposition policy. The model receives the prior failure and proposes distances within the allowed range. If the model is unavailable, the app uses its own geometry. The app replaces just the reposition step in a copy of the exact failure bundle. The add-on and gameplay assertions stay byte-for-byte identical. The independent comparison requires the original failure on the same seed, a candidate pass, a second guest seed, and an owner-path check. The app can then update the Bedrock server lane's QA bundle. It restores the prior bundle if the same controller failure returns on two distinct seeds. Read plans, trial logs, and receipts under `MushroomQA/background-bedrock/canaries/`. This lane uses simulated players on the official Bedrock Dedicated Server.

The Java feeding recipe uses the same staged rendered-client scenario on the
pinned baseline and reviewed Git bundle. It permits a bounded change to the
two animal spawn offsets or a disposable setup profile that disables incidental
structure scenting, with an offline setup regression. The profile is applied only
by the Gradle feeding task after Loom prepares the disposable run directory.
The task records the applied profile hash on each host. The health, portion,
owner-position, and chase assertions stay fixed. The app reproduces the fixture failure on its
recorded seed and requires passes on that seed and a second seed on both Mac
and Windows. The app publishes a SHA-256-verified snapshot to the Windows pool
and waits for a slot within the pool's existing capacity limits. It uses the
same Windows worker reservation if registration must be retried. Staged
snapshots can wait for Windows capacity. The receipt deadline starts when the
pool registers the job. Verified variants become the selected snapshot for
recurring feeding checks on both
hosts. The first observed fixture regression triggers a prompt replay on
another seed. Two matching fixture failures on distinct seeds from either
host restore the previous selection and stop scheduling the rejected
candidate. Setup failures and product assertions have separate verdicts.
Read the revision, archive, fixture, launcher and bridge digests in
`meta-supervisor/native-evaluations/` and `meta-supervisor/windows-native-feeding/`.
The regular Survival campaign and retail Bedrock device runners choose their
builds separately.

On the retail Switch, the rescue comparison uses native controller input on
the disposable LAN fixture. It reproduces late pickup on the recorded seed,
then qualifies a short wait for the server to acknowledge the pickup on that
seed and a second one. Save & Quit and server shutdown must verify before the
app selects the change for regular rescue. The release records the original
timing, client build, fixture, add-on, and verifier digests. Two matching
timeouts on distinct seeds restore the original timing. Read the comparison
under `MushroomQA/switch-supervisor/native-comparisons/` and each retail
receipt under `MushroomQA/switch-evidence/`.

## Mac Java test windows

The managed Mac Java pool and the Java Survival launcher load the QA-only
background agent from the Mac runtime when it is installed. This keeps native
game windows visible without giving them focus or confining the pointer.
For a separate disposable Java launch, use the same agent options as the
Survival launcher. Existing clients pick up the behavior on their next launch.

### Controller silence

The Mac supervisor checks disposable assisted expedition clients with a stale
controller trace. After ten minutes without controller work, it requests a
normal quit and verifies the closed save. It requires the run’s dedicated QA
profile and loopback bridge. Connected controllers and foreground Java clients
are excluded. An assisted run can opt out with a `keep-open` file in the
workspace. The world archive and the dashboard record are keyed by run ID.

The managed native Survival harness also treats ten minutes without a controller
heartbeat in a ready world as a controller failure. Its normal archive and
checkpoint-recovery path handles the result.

### Assisted Java jobs

Use the regular native Survival launcher from an isolated checkout with
`MUSHROOM_EXPEDITION_STAGE=assisted`, an absolute
`MUSHROOM_EXPEDITION_ASSISTED_DRIVER`, and
`MUSHROOM_EXPEDITION_RESTORE_MANIFEST`. The manifest references a closed save
under that checkout's playtest reports and records the seed, owner, original
Mushroom, and dog position. The `continuation` specifies the player and dog
dimensions separately and records `empty_inventory` when the player respawned
with no gear. For other saves include the exact native inventory manifest.

Jobs import `assistedAction` from `expedition-assisted-controller.mjs`. The
runner serializes input, owns the bridge credentials, and bounds job runtime
with `MUSHROOM_EXPEDITION_ASSISTED_SECONDS` (300 seconds by default). A job exit
goes through native save and close. If the runner itself disappears, the
native client closes after its 30-second lease expires and verifies the
archive before publishing the close receipt.

Multiverse keeps saved campaign milestones by seed, owner, and original dog.
A closed restart can become the latest saved attempt while the campaign keeps
its highest verified milestone. Fault-injection reports can be marked
`verification-fixture` so they remain evidence without becoming the selected
campaign save.

## Owner digest

The healthy, enabled QA application reconciles measurement every five minutes.
The chief reads `MushroomQA/meta-supervisor/owner-digest.json` on its existing wake.
The file records each verified Java pin and smoke, the latest completed matched
ship comparison with both revisions, the declared research gate, and public
visual issues and reviews. The worst filed visual issue is the open measurement
case with the most distinct observed trials, with recency breaking ties.
An absent score-versus-screen example means no qualifying public evidence was found.

The startup entry records the first application start seen on the current Mac boot.
The first observation establishes a baseline. A later boot changes the session
digest. Restarting the app on that same boot preserves the first start.
Completed tasks have a successful exit in the current app session. Shared main
requires matching live Java pins with main qualifications on both hosts after
that first start. The background menu writes a receipt after it displays the
running QA loop. The digest marks `menu_confirmed` only for that exact app start.
The receipt records the display at startup. Check launchd
and the boot change before signing off on a reboot.

After posting a pre-score declaration, the gate controller atomically writes its
public aggregate location and roster commitments to
`MushroomQA/meta-supervisor/declared-round.json`. This file is runtime state and
survives application installs and restarts. The gate owner collects trials and
forwards passing candidates. Incomplete evidence remains pending. The convergence
phase owns standing candidate assignment and the release coordinator owns paired
post-ship checks. The measure tick reads both as pins advance past the research base.

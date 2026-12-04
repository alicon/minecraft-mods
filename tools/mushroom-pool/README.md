# Dad’s Beast Windows QA

The Windows worker uses `%USERPROFILE%\MushroomQA`. Java 21 and Node 22
are portable installs there. New native launches default to the exact shared
expedition commit `af2b96d`. Each rendered client has a separate extracted checkout,
world, bridge port, and report. The bridge listens on localhost only.

From the Mac, pass PowerShell to `windows-qa-ssh.py` on standard input.
It uses the existing pinned Windows SSH host key. The endpoint was verified
on the Mac LAN at setup.

The main expedition thread owns which builds, seeds, and test cases are
dispatched. The controller on Windows drives each client locally. Read the
task status and that run's playtest log before assigning another job. The
initial task is pinned to `5856690`. For checks of a later change, use a
snapshot of that exact commit and a separate client port and report.

Build worker snapshots from the repository root with
`sh tools/mushroom-pool/build-worker-snapshot.sh REVISION OUTPUT_DIRECTORY`.
Both launchers extract the archive directly into their checkouts. The builder
checks the ZIP and verifies that `gradlew`, `gradlew.bat`, and the Survival
runner are at the expected paths before publishing `expedition-<rev>.zip`.
Install the same archive on Mac and Windows and compare SHA-256 before relying
on a launch. Confirm the native report reached `ready` before counting it.

The pool runs the Rules controller on both hosts. Each fresh launch gets its
own seed, including workers launched in the same scheduling cycle.

Set `mac_target_active` to `null` for memory-based capacity. A positive
number sets a fixed ceiling, and zero pauses the lane. During temporary
memory pressure, keep the target in place. The pool retries when pressure is
normal and available memory covers the reserve plus allowances for pending
starts and the next worker. Startup limits control how fast the pool grows.

Windows admission uses `Memory\Available MBytes`, which includes standby
cache. The existing `windows_min_free_gib` setting is the available-memory
reserve. Commit headroom is checked independently before dispatch.

The current capacity evidence lives in `scale-results.json`. Its tick and
observation timings come from read-only samples against concurrently loaded
clients. For a new measurement, stage starts in pairs, wait for each to enter
Survival, and run `measure-scale.cjs` with the Windows QA root and the active
bridge ports. Record controller progress separately from client throughput.
The hourly Astra reviewer reads both the measurements and live reports.

The server suite is available via the remote `run-server-qa.ps1`.
The rendered-client launcher `run-native-qa.ps1` accepts an adoption or
expedition stage and a unique port. The on-demand Windows task
`MushroomQA-Expedition-27971` runs the full expedition in the background.
It can be started through `schtasks.exe /run /tn MushroomQA-Expedition-27971`
when no run is already active. Its logs are under the port-specific checkout's
`build\playtest-reports` directory. The server logs live under `MushroomQA\runs`.

Initial verification passed 155 navigation checks and all 131 Minecraft
server GameTests. A rendered client running without an interactive Windows
login crafted starter tools. The adoption run and the full expedition both
continued gameplay at about 20 native ticks per second over a 36-second
overlapping sample. The Windows launcher requests campaign checkpoints in
expedition mode and uses the same recovery supervisor as the Mac. For a
separate continuation of an existing test world, put a verified copy and its
updated restore manifest under the destination checkout's `build/playtest-reports`
directory, then pass its path in `MUSHROOM_EXPEDITION_RESTORE_MANIFEST`.
Windows reports expose the launch mode, rewind reason, native restore
verification, and whether a failed save was archived.

The Windows scheduler has a `windows_native_feeding_once` option for a staged
native verification. Give it the full `revision`, ZIP `sha256`, and integer `seed`.
Store the verified ZIP as `MushroomQA\native-canaries\expedition-<full-revision>.zip`.
A feeding trial uses the next slot that passes the ordinary memory and concurrency
checks. It starts a fresh checkout for the requested archive and keeps the regular
campaign snapshot selection independent. Verify `feeding-fixture-build`,
`campaign-launch`, rendered client output, and the original dog outcome before
counting the result.
The Mushroom QA app imports finished staged Windows receipts on its own. It
matches the pool's dispatch ledger, archive digest, source fixture digest, seed,
and native exit status before publishing under `meta-supervisor/windows-native-feeding`.

When a managed verification is queued at full capacity, the pool can ask one
fresh campaign below the frontier to yield at its next attempt boundary.
The campaign uses its normal save and exit flow. The pool records the worker
and verification snapshot before placing the request, so an ambiguous
response can be retried against the same campaign. Hardware memory and
concurrency limits still govern the verification launch. The pool holds one
vacancy while the app gathers a receipt and stages the next trial. When the
app selects a release, the reservation covers its first Windows monitoring
run. Other verdicts release the slot at the end of the comparison.

Set `windows_side_quests` in `pool-config.json` to reserve Windows pool slots
for repeating side quests. The plan includes `slots`, the pinned `revision`
and archive `sha256`, a representative `seed`, the list of test `seeds`, and
the native `stages`. The archive is the verified managed snapshot at
`native-canaries\expedition-<revision>-<sha256>.zip`. Install
`windows-side-quests.ps1` alongside the Mac pool supervisor.

The pool fills those vacancies before adding expedition workers. During the
transition, campaigns below the frontier can yield after their current saved
attempt. Each side quest task keeps its own checkout and bridge, claims a
scenario from the shared queue, and launches a fresh disposable save.
Each task uses its own Gradle user home and LWJGL extraction directory so
concurrent clients have independent build and native runtime files. The task
retains scenario evidence and removes both generated caches after a normal exit.
The Windows side workers use a shared launch schedule to space new client
starts while each owns its assigned slot and continues its own scenario.
Its per-task status and history record the current scenario, the seed, and
the native result. `pool-state.json` reports assigned side quest slots and
the subset currently in a ready client. A worker starting the next scenario
and a managed expedition waiting to resume both hold their slots.


Set `adaptive_trips` in the side-quest plan to generate longer, fresh Survival
trips. The queue targets about 60 minutes of active play. Each trip earns its
supplies and verifies its goal in the native client. It can expand from an
Overworld camp and iron kit to a Nether round trip, fortress, or stronghold.
Two recent measured completions let the scheduler change scope. Repeated
gameplay failures reduce it. Startup failures do not change the estimate.
Curated regression quests retain their separate five-pass limit.

The per-run `side-quest-timing.json` records time in the world and estimated
active play based on game input. Repeated shuttles between the same two blocks, long gaps without game input, client build,
world load, and post-run verification do not count toward the active target.
The worker receipt records both clocks and Multiverse shows live active time,
the rolling solve average and target. The average uses verified passes at
the selected scope, or earlier trip measurements during calibration.

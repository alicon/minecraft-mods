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

For Jev, the Mac helper accepts `--jev --port PORT --seed SEED` and loads the
existing Mushroom QA credential from Keychain over the authenticated SSH
session. The Windows launcher passes it to the Jev controller process.
Each client retains the runner's usual Jev request budget. Run the separate
Rules and Jev clients on the same seed to compare their decisions.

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

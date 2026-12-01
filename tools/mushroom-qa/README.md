# Minecraft QA supervisor

The Mac LaunchAgent checks the Java pool and native device runners every 30 seconds. Java worker lifecycles, checkpoint retries, and memory limits continue to belong to `mushroom-pool`. The Switch runner owns its hardware lease, scenario rotation, recovery, and device evidence. A native Bedrock app that is open at a menu does not count as an unattended runner.

Run `python3 tools/mushroom-qa/install.py` on the Mac. The installed service and its status live in `~/Library/Application Support/MushroomQA/meta-supervisor`. Read `status.json` for available capacity, blockers, dispatch attempts, native observations, and time since the Java frontier advanced. Use `supervisor.py --preview` for a read-only dispatch check. Put a file named `paused` in that directory to suspend top-level dispatch requests. The game-specific runners retain their own pause controls.

To connect a new native runner, add a named entry to `config.json` under `adapters`. Specify its LaunchAgent `job`, a `status_file` relative to MushroomQA, and optionally `pause_file` and `stale_seconds`. The adapter publishes `status`, `reason`, and `observed_at` as an ISO timestamp, with optional `run` and `scenario`. The adapter owns its clients and disposable saves. A stale heartbeat triggers a bounded wake-up of the adapter, and an already running device adapter keeps its lease.

`providers.py research` accepts a prompt on stdin and prefers Codex. `providers.py hourly` prefers Antigravity Carbon. Both can fall back during quota, timeout, and response failures. Model calls run separately from the supervisor. Their output is advice for the QA owner. Routine launch, retry, pause, and ownership decisions stay in code.

Configure another provider under `providers` with an `argv` array. The adapter reads the prompt from stdin and returns its answer on stdout. Set `prompt_argument` to true for a CLI that takes the prompt as its last argument. Add its name to the ordered `hourly` or `research` list in `profiles`. The existing hourly reviewer can call `advise(meta_directory, 'hourly', prompt, required_headings)` and keep deterministic triage available if model calls fail.

## Gameplay experimentation

Each game or mod supplies scenario setup, a gameplay driver or policy, and assertions based on observed outcomes. Creative, Survival, device, and multiplayer scenarios can share a runner when they use the same ownership and status contract. A strategy model can choose a focused experiment. An implementation model can work on the gameplay driver in an isolated candidate checkout, with its own disposable world and pinned build. Run the candidate and compare independent evidence before promoting it. The control API handles lifecycle on the installed version while that development proceeds.

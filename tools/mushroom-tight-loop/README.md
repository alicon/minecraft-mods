# Mushroom tight loop

The fix loop that worked by hand on 2026-12-08, made into a service: every finished trial gets a contact sheet and
trace stats, and each failure or plainly slow pass goes to a headless Claude worker. The worker reads the trial like a
person would, fixes what a player would plainly do differently with one general rule, runs the harness tests, opens a
PR and merges it when CI is green. Release promotion then puts main live.

- Strategy: the Mushroom QA menu (Strategy, or Settings > Strategy) writes `MushroomQA/strategy.json`.
  `tight-loop-one` runs one worker at a time, `tight-loop-fleet` runs several in parallel (one per rung), `off` only
  records and reviews.
- Install or update: `tools/mushroom-tight-loop/install.sh` (launchd `com.alicon.mushroom-tight-loop`, KeepAlive,
  survives reboots).
- State: `~/Library/Application Support/MushroomQA/tight-loop/` holds `ledger.jsonl` (every trial and worker result),
  `heartbeat.json`, `sheets/` and `workers/*.log`. Create `tight-loop/PAUSE` to stop new workers.
- Workers use a private clone at `~/Documents/Codex/tight-loop/repo` with one worktree per slot.
- Tests: `python3 -m unittest test_tight_loop` in this folder.

# Mushroom Survival segment benchmark

Run on the Mac that hosts the Java pool. Set `bench_slots.mac` in the installed
pool config and wait for the supervisor to report the reservation in
`pool-state.json`. The benchmark takes its own slot lock under the same
pool lock. Windows can supply checkpoints and has a capacity setting.
The Java launcher for benchmark trials currently runs on Mac.

```sh
python3 tools/mushroom-bench/bench.py run --revision GIT_SHA --baseline
python3 tools/mushroom-bench/bench.py run --revision GIT_SHA --segments S6-end-entry
python3 tools/mushroom-bench/bench.py report baseline-GIT_SHA /path/to/repeat.json
python3 -m unittest discover -s tools/mushroom-bench
```

Use `--k` for a trial subset. The runner uses the same seed order, Rules
controller and bridge on both sides of a comparison. It launches from a
verified source archive of the requested commit. A nondefault tick rate
requires support in that revision's Java client test.

Results are in `~/Library/Application Support/MushroomQA/bench/results`.
Each attempt keeps its own JSON under the revision directory and writes
partial results as trials finish. The full result is the default for the
revision. Baselines have a separate `baseline-<sha>.json`. Exact native
proof from `game.log` is recorded in `playtest.log` after a clean client
exit. The report distinguishes client failures, timeouts, bot failures
and verified Mushroom violations. Unavailable or invalid segments leave
the full-chain estimate blank.

## Freeze archived starts

```sh
python3 tools/mushroom-bench/bench.py freeze S2-iron /path/to/source-*/restore.json
```

Pass ten closed native saves from different seeds in the desired fixture
order. A campaign restore must have the phase and inventory described in
`segments.json` and on #193. The freeze command preserves the world,
retargets the campaign stage selector, writes a fixture receipt and makes
the copy read-only. The optional `--provenance` JSON maps absolute input
manifest paths to the source report and the report that proves the natural
origin. Each trial rechecks the fixture digest and redirects the manifest
to its own copy under the report root.

The End-entry, crystal and dragon stages construct staged Survival worlds
from the pinned seed in native GameTest. Their results are assisted
segment evidence. S7 measures all ten generated crystals. S8 starts the
original full-health vanilla dragon after staged crystal removal and
requires both Survival combat and the same living Mushroom at shelter.

## Backfill failure history

```sh
qa_root="$HOME/Library/Application Support/MushroomQA"
python3 tools/mushroom-bench/kb.py ingest-reports \
    "$qa_root/mac-java-reports" "$qa_root/hourly-review/windows-checkpoint.json"
python3 tools/mushroom-bench/kb.py categories --source historical --limit 15
python3 tools/mushroom-bench/kb.py ingest-bench /path/to/completed-result.json
```

`kb.py` writes to `knowledge/knowledge.sqlite3` under the QA root. Use
`--database` before the command to inspect or populate a separate database.
Imports are idempotent by platform and native run ID, or by benchmark
attempt, segment and fixture. The category comes from the final controller
error where available. Windows snapshot rows may carry only the terminal
reason. Terminal failures that have lost their diagnostics have a blank
category and contribute only to the unclassified failure total. Reports
with no terminal evidence, retired runs and active Windows rows are skipped.

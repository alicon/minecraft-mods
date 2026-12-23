# Mushroom Survival segment benchmark

Run on the Mac that hosts the Java pool. Set `bench_slots.mac` in the installed
pool config and wait for the supervisor to report the reservation in
`pool-state.json`. The benchmark takes its own slot lock under the same
pool lock. Configure Windows reservations under the same lock. The
Mac dispatches disposable Windows clients through the existing QA SSH
account and scheduled-task runner. Each Windows result must identify
the acknowledged fixture, source revision and companion before it can
be included in a mixed-host baseline.

```sh
python3 tools/mushroom-bench/bench.py run --revision GIT_SHA --baseline --host mixed
python3 tools/mushroom-bench/bench.py run --revision GIT_SHA --segments S6-end-entry
python3 tools/mushroom-bench/bench.py report baseline-GIT_SHA /path/to/repeat.json
python3 -m unittest discover -s tools/mushroom-bench
```

Use `--k` for a trial subset and `--host windows` to qualify a Windows worker
independently. The runner uses the same seed order, Rules controller and
bridge on both sides of a comparison. It launches from a verified source
archive of the requested commit. A nondefault tick rate requires support in
that revision's Java client test.

Use `run --max-workers 2` to leave seats for other QA jobs while running
a full roster. The limit applies across hosts. Reattached trials count
toward the limit and keep their existing seats. Each new start still needs
normal admission, memory headroom and release clearance.

To continue an interrupted baseline, pass its attempt JSON via `--resume`
with the same revision, suite and bridge. The runner reclassifies the settled
reports from their saved logs. Pass a Windows `launch.json` via `--reattach`
if that scheduled task still owns its trial. Pass a Mac `launch.json` from
the resumed attempt via `--reattach-mac` to wait for the original launcher’s
terminal marker. The benchmark retries the fixture if the report lacks a
verified result. Mixed runs keep End entry on Mac for the matched repeat.

Results are in `~/Library/Application Support/MushroomQA/bench/results`.
Each attempt keeps its own JSON under the revision directory and writes
partial results as trials finish. The full result is the default for the
revision. Baselines have a separate `baseline-<sha>.json`. Exact native
proof from `game.log` is recorded in `playtest.log` after a clean client
exit. The report distinguishes client failures, timeouts, bot failures
and verified Mushroom violations. Unavailable or invalid segments leave
the full-chain estimate blank.

For a single-host run, `--resume-standing` reclassifies saved native logs
from the standing backlog when their benchmark conditions match. The
runner measures any fixtures with missing or unusable receipts.

Use `bench.py report-holdout VISIBLE_BASE VISIBLE_CANDIDATE HELD_OUT_BASE
HELD_OUT_CANDIDATE` to diagnose four completed receipts for the same
segments. The pairs must use the same exact source and run conditions for
each arm and distinct visible and held-out seeds, archives and native
reports. The diagnostic prints separate aggregate scores and flags a
visible-only gain as `overfit-suspect`. Promotion receipts come from the
live gate. Keep the held-out fixtures and their raw receipts with the
private runner.

### Held-out promotion gate

An operator can install a complete roster at `bench/held-out/mac/roster.json`
under the QA home. Give the host directory mode `0700` and the roster file
mode `0600`. Supply a positive `version`, the exact `host`, and a
`segments` object with ten ordered starts for each frozen segment. A
fresh or staged start contains its signed integer `seed`. An archived
start also contains `sha256_of_tar`. Use the existing freeze format for
those archives under `vVERSION/fixtures/SEGMENT`, including the ordered
`fixtures.json`. Assemble and validate the complete lane privately before
moving the host directory into place. An installed host directory with a
missing roster blocks new benchmark promotions.

With the roster installed, `bench.py gate` runs the visible and held-out
cohorts on the same source, bridge and tick rate, with live view disabled in
both. Held-out trial logs and receipts stay in the private host directory.
The public gate receipt records aggregate scores and the roster digest.
New promotions require the matching digest and a passing held-out result.
The standing visible roster and test fixtures keep their existing cadence.

The Linux collector records private report paths in the owner-only directory
`bench/.linux-private/`. Recovery after an interrupted collection uses the same
index. Release still requires the matching local copy of each file. Treat older
`linux-collected.jsonl` files as private because they can contain both kinds of
paths.

### Difficulty ladder measurements

The weekly memo shows current rung scores first, then an explicitly configured
calibration if present. For an unmeasured rung it can show an earlier result
from the production pin’s first-parent history. The memo labels the earlier
build and rechecks its frozen roster, native reports and applicable bridge.
Those historical counts never enter the current score or promotion gate.

`ladders.json` defines each rung, its frozen parent and the native witness
that qualifies a pass. A sealed roster at `bench/ladders/HOST/v1/roster.json`
contains `version`, `host`, `core_sha256` (from `segments.json`),
`definitions_sha256` (from `ladders.json`) and a `rungs` object. Each included
rung has exactly ten ordered starts. Staged starts contain `seed`. Archived
starts also contain `sha256_of_tar` and `restore_sha256`, with the existing
fixture layout under `v1/fixtures/RUNG`.
Set `calibration_revision` to an exact commit SHA when a rung is first measured
on a fixture build. The memo labels those scores with their calibration source.
Gate comparisons still look up only the exact revisions being compared.

Run a qualified rung with `bench.py run --host linux --revision SHA
--ladder-version 1 --segments RUNG`. The exact revision needs the rung’s
native verifier. The Mac, Linux and Windows lanes use their existing admission
checks at 20 TPS. HUD and chat are enabled, and the evidence stays out of the
live feed. The gate and weekly memo read a rung after all ten trials have a
scorable native receipt. Ladder measurements are supplemental to the frozen
headline and promotion decision.
Use `--k 1` to verify a rung on the first frozen start. A full run can reuse that
trial by passing its attempt JSON to `--resume`.

### Linux worker updates

On Linux workers with needrestart, install the trial rule once from this directory.

```sh
sudo install -m 0644 needrestart-mushroom-trials.conf /etc/needrestart/conf.d/mushroom-trials.conf
```

Each transient `mushroom-qa-linux-<24 hex digits>.service` owns one disposable
world. The rule defers automatic service restarts until that job exits naturally.
Restarting mid-trial loses the score and a second launch cannot reuse its work
directory. Package updates continue, and the next job loads the new libraries.
The supervisor can still stop a timed-out game.

### Prepared promotion route

The prepared route follows the 20 milestones in Multiverse's `quests.py`,
from the first spawn through the return home. There are 19 scored transitions
and home is the finish. Each transition has exactly one prepared rung whose
native score witnesses the next milestone. Bundled transitions also have
independently scored skill rungs. Those scores cannot stand in for the
milestone pass. A prepared start can supply the earlier steps in its bundle.
Freeze each rung from ten distinct, closed, natively reopened saves with
`bench.py freeze --host HOST --ladder-version 3 RUNG RESTORE.json ...`.
Add `--sealed` for the private cohort and use fresh seeds. After the bed
rung, every prepared save carries a bed. The public roster uses the ladder
schema above. The sealed roster uses the held-out schema under
`bench/held-out/HOST/prepared-v3` and records the exact `public_roster` identity.
Both archive rosters pin the restore manifest and world digests.
Once every rung is frozen, use `bench.py publish-prepared-roster --host HOST
--ladder-version 3`. Publish the public roster first, then use the same command
with `--sealed` for the private roster.
For an older production pin, record the reviewed fixture harness commit with
`--fixture-revision EXACT_SHA` when publishing the public roster. The prepared
gate records the fixture patch digest and the exact baseline runtime tree.
The candidate contains the recorded fixture reference and runs from its own
exact source.

Use `bench.py gate --host HOST --ladder-version 3` with the exact production
base and candidate. Both arms play the same save for each comparison. A
promotion requires a native verifier for every rung on both revisions, the
complete public comparison, and a passing sealed comparison. An applicable
subset can be published and compared with the same `--ready-rungs RUNG ...`
on both publish commands and on `gate`. It uses its own immutable manifests
without changing the full route roster. Standing
dispatch resumes natural full expeditions after every prepared rung has
recorded a native pass. Each rung can qualify through practice or a completed
public cohort from a verified Java production pin or its first-parent history.
Cohort credit requires the full roster of that version, distinct reports and
exact native source. It leaves practice rates, weights and promotion
requirements unchanged. Until the route is ready, dispatch uses prepared practice.
Practice weights eligible active rungs by one minus their win rate over the
last ten scored attempts. An untried rung starts at full weight. A rung parks
at eight wins out of ten and unparks below six. Parked rungs get one
maintenance dispatch per nineteen other rung dispatches when possible, or a
lane heartbeat when there is no active work. A rung can occupy up to one third of the configured
seats, rounded up. Dispatch chooses a random eligible start and keeps
simultaneous starts on the same rung on different seeds.

For live practice, use `ladder_version: 3`, `practice_pools: true`,
`information_value: true`, and a single group with `segments: ["all"]` and an
exact supported source on each enabled lane. This uses the public practice
archives as they arrive. Generate them with the native fixture client and
`MUSHROOM_BENCH_FIXTURE_PRACTICE=1` to vary weather, time and spare food.
Import the reopened saves with `bench.py freeze --practice --host HOST
--ladder-version 3 RUNG RESTORE.json ...`. Successful milestone runs can also
contribute a save for the next rung when its native start checks accept the
player, companion and world state. Practice growth keeps the frozen visible
comparison and sealed held-out roster intact.

## Measure completion times

Use `--claim metric:completion-seconds:gather-wood` to compare time to verified
completion over all matched starts. Failed starts take the rung's tick limit at
the tested tick rate. Completed starts use their controller elapsed time up to
that same limit. If a completion lacks its timing markers, the claim has
insufficient evidence. Pass rates remain the regression guard.

## Dojo controls

For a Dojo result to qualify for transfer, its control runs the shared Survival
routine on the exact production source with production parameters. Register that
routine in the existing curriculum. Native confirmation and fixed-arm receipts
record the routine they used. Drills with experimental local defaults can still
run practice and annealing while their production control is wired.

Begin a new transfer drill with a saved public trace that reproduces the
production failure. Use separate starts for candidate selection and the paired
promotion gate.

For a learned-skill registration, commit the proposed entry in
`tools/playtest-harness/src/learned-skills.json`, keyed by skill name. Each entry
records `drill`, `evidence_revision`, `stage`, `situation`, `objective`, `sequence`,
and the exact winning fixed `params`. On the Linux agent-found gate, pass the
original public Survival reports using repeated `--skill-report` arguments and
the paired fixed arms using `--dojo-evidence`. Use `--full-suite` for the
original S0–S8 suite. The guard requires two distinct
starts on one evidence build and rung. It checks the complete native Dojo
batches against the claimed score rows and requires the registered drill itself
to win with the declared candidate profile. The gate receipt records the proof
before the existing natural comparison. This manifest supplies provenance for a
registration. It does not load a handler into the runtime or authorize promotion
by itself.

### Assisted survival drills

Use separate practice state directories with the Dojo launcher. For example,
a fixed two-attempt session at the highest bucket drop uses the following command.

```sh
python3 tools/mushroom-dojo/dojo.py run --drill clutch --level 5 --mode fixed --tries 2 --state "$(mktemp -d)"
```

- `parkour --dog` records distance, waiting ticks, reunion, native follow credit and
  teleports at each landing. Proximity after a teleport does not earn follow credit.
  Companion attempts stay outside the player-only transfer sample.
- `clutch` drops 20, 30, 40, 50 or 60 blocks. Surviving a landing earns 50 points
  plus 2.5 per health point retained. Completion requires a full-health bucket save.
- `one-block` starts empty on one regenerating block. Collect two through six
  distinct resource types. Falling loses the attempt.
- `first-night` starts empty at dusk. Harvest the logs, craft planks and build
  shelter before the zombies arrive. The sky clock advances ten times per simulation
  tick. Dawn takes 1,200 ticks. Success requires shelter and survival.
- `raid-defense` gives the player a sword and shield to protect three villagers.
  Defeat the pillagers to earn 25 points per survivor and 1.25 per retained health
  point. Completion requires all three villagers alive.

Read each row in `dojo-results.jsonl` for the gameplay outcome. A successful
session launch can contain failed attempts. These assisted exercises do not
establish a natural Survival gain.

## Replay the marked cave stair

From the repository root, run the assisted check for #1395 on an exact commit.

```sh
python3 tools/mushroom-bench/verify_launch_frames.py --revision HEAD --hosts linux --modes marked-stair-return
```

The adventurer kit uses seed `-7318174735143476230` at 20 TPS. The player
leaves Mushroom at camp, marks the path down to Y=42 and turns back. The
server releases one creeper on the return stair at `[-45, 48, -42]`.
Check the recording and `cave-expedition-native.json` for the interruption,
retreat, death count, return to the surface and original dog's safety.
The controller keeps its normal escape reflex. The separate pass marker
applies only to this assisted exercise. The full cave objective still
requires diamond collection.

## Profile resource-poor starts

Use the `java:resource-start` adapter for the desert or island variation
selected by the creative scout. The same launcher handles an operator-only
held-out roster containing desert, snow, badlands, jungle, island and mountain
profiles.

```sh
python3 tools/mushroom-bench/bench.py run --revision EXACT_SHA \
  --resource-roster /path/to/creative-roster.json --resource-case desert --segments S0-adopt
python3 tools/mushroom-bench/bench.py run --revision EXACT_SHA \
  --resource-roster /path/to/private-v1.json
```

Each roster declares its integer `version`, `cohort` (`creative` or `held-out`),
and a `profiles` array. Each profile records `id`, `family`, signed Java world
`seed`, `min_travel_blocks`, and `native_profile_sha256` from a qualifying
Java worldgen receipt. Keep the private roster readable only by its operator.
The runner uses the normal Mac admission limits and 20 TPS, separates receipts
under `bench/resource-starts/vVERSION/COHORT`, and disables the live feed for
held-out cases. Version changes create independent cohorts. The original
segment seeds and production results stay intact.

The additional `resource_escape` result uses the first inventory observation
with wood after an empty start. It records elapsed time, horizontal distance
from the first player observation, and whether the trace saw the player in
water. Wood picked up inside the starting area does not count as an escape.
The vanilla adoption and stone scores still come from their native receipts.
Use an exact production SHA for the first run of each roster version. Reach
wood by traveling toward trees or a village, or by swimming or boating onward
from an island. A future controller change still needs the exact #194 gate.

## Player observations and archived vision scoring

The native expedition monitor records starvation, unarmed combat, outdoor
night exposure, dropped advice and stationary decision loops in
`mushroom-violations.jsonl` with `subject: player`. Benchmark receipts keep
player counts alongside Mushroom counts. A player alert cannot turn a bot
failure into a mod defect. Controller dispositions record the goal, whether
its action started, and the condition that blocked it.

The native staged vitals fixture runs through the Java 1.21.11 test client.
The two controller-side monitor fixtures run in the Node test suite.

```sh
./gradlew :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_player_vitals
node --test tools/playtest-harness/src/expedition-player-monitor.test.js
python3 tools/mushroom-bench/observer.py REPORT FRAME --revision EXACT_SHA --at NATIVE_TIMESTAMP
```

The observer command scores a screenshot already saved by the client. Use the
capture timestamp to select the matching native observations. Its fresh
vision context receives an eight-line state card and the taste document.
Archived scores go to `wtf` as calibration records with frame and prompt
hashes. Live capture, routing and the 20-good/20-bad calibration are separate
acceptance checks.

Disposable Mac runs can use `bench.py run --observer-thread THREAD_UUID`.
Include `--watch` for a public prepared ladder practice run.
A Mac standing plan accepts the same implementer UUID in
`mac_observer_thread`. The observer starts when the launcher has a native
viewport and the controller has opened its safe-stop inbox. It checks the
current calibration and follows the verified launcher PID. Receipts record
the opt-in so the promotion gate keeps its original run conditions.

## Keep reserved slots filled

While traditional Java dispatch is paused, run `standing.py` with a roster
and a durable state directory. The roster has `mac` and `windows` lists. Each
entry has `label`, `revision` (the full commit SHA), `tick_rate` and `segments`.
The dispatcher interleaves the fixed seeds across entries and starts the next
trial as soon as the host can admit it. The existing pool locks, memory
reserves and Windows scheduled-task checks still apply.

A Mac standing plan may include `"mac_creative": {"revision": "EXACT_SHA",
"seed": 14721}`. When the scenario scout publishes a supported Mac Java
selection, the dispatcher uses one available slot for that cycle after any
queued gate. The creative receipts go under `bench/creative` and the native
outcome goes into the knowledge store by finding kind. The frozen benchmark
roster and gate receipts exclude these trials.

The standing Creative eligibility check can freeze a public checkpoint when
the same native terminal failure is recorded in a stage on distinct exact
revisions. The wider scout turn can select the pending replay. Standing imports
its finding only when the native report verifies the recorded checkpoint,
and saves the reproduction verdict alongside the Creative receipt. Private
and text-only paths are excluded before opening source reports or checkpoints.

```sh
python3 tools/mushroom-bench/standing.py --plan /path/to/plan.json --state-dir /path/to/state
```

Each trial writes a separate result and leaves the canonical baseline alone.
When a gate on the same host needs native trials, it gets first claim on new
leases under the usual memory limits. Running trials finish normally. The
standing backlog can claim free slots once the gate's last waiting trial has
a lease.

Mac admission pauses at 85% usage on either the QA volume or the client
workspace volume. The dispatcher tries the oldest scored disposable copies
first and resumes admission when both volumes are below the ceiling. It
records each removed copy and its logical size in `bench/retention.jsonl`.
Scored Mac trials discard their disposable restored fixture copy after
writing the result. A managed client workspace and its build output are
removed when its worker exits. Frozen fixtures, receipts, logs, native
failure saves and violation snapshots remain available for verification and
replay.

Use the same plan and state directory to collect outstanding native trials
after a restart. To drain the backlog, create `stop-standing` in the state
directory. Remove it before resuming. Use a new state directory for a changed
roster.

End entry (S6) passed both reference cohorts 10/10. Standing plans with
information-value scheduling can use S6 for a spot check at most once
per week per Java lane. Recent tracked gate samples also reset that
clock. Eligible creative and unsettled trials have priority.

The Java dispatcher ranks each fixture from its scored history. It uses
the mean of a Beta(1,1) prior updated with pass and fail evidence weighted
by `exp(-relevant changed lines / 100)`. Priority is `p(1-p)` plus up to
0.20 for churn and 0.015 for a week of logarithmic staleness, with a 0.13
floor. Dedicated source paths affect their own stages. Shared or unknown
runtime paths count across stages. Unscored attempts and other platforms
contribute no gameplay evidence.

At the floor, repeated passes become weekly spot checks. Repeated failures
wait for a relevant change or a gate claim. Gates keep related changes and
all explicit claims in their paired scope, rank stages and public starts by
weight, and record their omitted stages and pinned fixture order. Weekly
memo scores summarize the fixture evidence by stage and platform.

Promotion gates include matched S6 trials when the exact candidate
changes the End-entry fixture, stronghold or eye route, portal handling,
or related code in shared sources. Changes to the S6 definition and
claims about End entry or S5 eyes also trigger the guard. The gate
receipt records its decision. Automatic post-promotion baselines refresh
the active stages and mark S6 as a guard in the scoreboard. Explicit full
baselines and diagnostic commands retain access to the original S6 starts.
Use `gate --full-suite` for a declared all-stage transfer comparison.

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

Generate the assisted Nether-entry and post-blaze starts in a disposable Java
client. Provide ten distinct world seeds in a comma-separated `SEED_LIST`
and an absolute scratch output directory in `FIXTURE_OUTPUT`.

```sh
MUSHROOM_BENCH_FIXTURE_SEEDS="$SEED_LIST" MUSHROOM_BENCH_FIXTURE_OUTPUT="$FIXTURE_OUTPUT" \
  ./gradlew :mushroom-the-yorkie:runClientGameTest -Ptarget_minecraft_version=1.21.11 \
  -Pclient_game_tests -Pyorkie_benchmark_fixtures
```

Each seed produces an S4 and S5 source with a closed world and a native-reopen
receipt. Pass the ten `restore.json` files for one segment to `bench.py freeze`
in seed order. Both segments record `origin: assisted`.

The End-entry, crystal and dragon stages construct staged Survival worlds
from the pinned seed in native GameTest. Their results are assisted
segment evidence. S7 measures all ten generated crystals. S8 starts the
original full-health vanilla dragon after staged crystal removal and
requires both Survival combat and the same living Mushroom at shelter.

## Passive Mushroom checks

The Java Survival client records violations in `mushroom-violations.jsonl`
and saves a world copy for the first occurrence of each invariant. A passing
trial retains its pass and reports the violation count separately. A failed
trial with an invariant observation is scored as `fail-mushroom`.

```sh
./gradlew :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_expedition_invariants
```

This disposable fixture injects each of the seven violations and verifies
that the server keeps ticking after all seven. To preview issue filing from
an observed gameplay report, pass its fixture and full revision SHA.

```sh
python3 tools/mushroom-bench/file_violations.py REPORT --fixture FIXTURE --revision FULL_SHA
```

Use `--apply` with `GH_TOKEN` or `GITHUB_TOKEN` to file the grouped evidence.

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
attempt, segment and fixture. After rescoring saved native logs, pass
`--refresh-classification` to `ingest-bench` to refresh the outcome and category
of each already-imported report. The category comes from the final controller
error where available. Windows snapshot rows may carry only the terminal
reason. Terminal failures that have lost their diagnostics have a blank
category and contribute only to the unclassified failure total. Reports
with no terminal evidence, retired runs and active Windows rows are skipped.

Use `kb.py ingest-creative SCENARIO REPORT_DIRECTORY` to attach a completed
Mac Java report to its creative catalog case. The command verifies the
recorded stage and exact source receipt. It reuses the original native run
if it is already in the knowledge store. `kb.py creative-findings` groups
the tagged outcomes by failure kind and preserves their bot, harness and mod
classifications.

Use `brief` before starting dragon or harness work. Category rates use the
scored trials in the most recent imported benchmark attempt. The brief also
shows architecture suspects, open and shelved hypotheses, and recent gate
decisions.

```sh
python3 tools/mushroom-bench/kb.py brief
python3 tools/mushroom-bench/kb.py hypo add 'Claim' --experiment 'Test plan' --owner 'Owner'
python3 tools/mushroom-bench/kb.py hypo update 1 --status confirmed --result 'Observed outcome' --evidence 'Report or issue'
python3 tools/mushroom-bench/kb.py hypo list --status open
```

Adding the same claim returns the existing hypothesis. Use `update` to record
new evidence or change its status. A shelved hypothesis needs a reason.

Importing a failed run registers its category's first usable archived restore.
The registry requires a matching closed world and native restore manifest. A
failure save without its manifest can still supply evidence alongside an
earlier checkpoint from the same run. The fixture records which start it used.

```sh
python3 tools/mushroom-bench/kb.py freeze-replay 'Exact category from kb.py categories'
python3 tools/mushroom-bench/kb.py replay 'Exact category from kb.py categories' --revision FULL_SHA --host mac
```

Use `freeze-replay --checkpoint PATH` when the failure report's native reopen
receipt identifies an archive stored separately. Use `freeze-replay
--seed-start` for a recorded fresh rules start or the staged feeding case.
Seed fixtures preserve the launch mode, native seed, stage and spawn radius,
with hashes of the source log and saved level data.

Use `freeze-replay --source-run RUN_ID` with either of those options to freeze
an alternate from an exact recorded run in the same category. Pass the printed
path to `replay --fixture PATH`. The category keeps its registered fixture.

The replay uses the normal Java admission limits and writes under
`knowledge/replays`. Once the pinned client verifies the restore, a matching
terminal category is a reproduction. A wall-clock stop, an unverified
restore, or a harness error that prevents observing the category is
inconclusive. The attempt stays outside the fixed scoreboard.

The gate records the rate and significance for each declared category when
the comparison has valid results for its full scope. It records measured
claims on rejected candidates as well. Retries of the same evidence keep one
row, and the alarm counts candidate revisions so Mac and Windows results for
one change count as one patch. Two ineffective changes, or three changes
without lowering the latest rate below half the first comparable baseline,
mark the category `architecture-suspect`. The rate comparison uses the same
host, tick rate, suite and bridge. The gate files the history for #198. A deferred
filing can be retried with `kb.py sync-architecture` and a GitHub token.

## Check for a plateau

```sh
python3 tools/mushroom-bench/plateau.py --dry-run
python3 tools/mushroom-bench/plateau.py --dry-run --started-at 2026-11-24 --at 2026-12-01
```

The detector compares completed passing gates with matching hosts, fixture
rosters, bridge, suite, and tick rate. The headline test conditions on each
segment's eligible trials and uses the product of segment pass rates. Older
receipts without a roster fingerprint remain visible in the history count.
The optional start date anchors the first weekly review when replaying history.

Without `--dry-run`, the detector records each completed ten-gate window in
the knowledge store and puts one pending request in
`knowledge/convergence-request.json`. The reviewer acknowledges its exact
request ID after posting the memo and records the evidence link. The next
weekly deadline is seven days after that acknowledgment.

Run an independent review on an existing request with
`python3 tools/mushroom-bench/converge.py --source EXACT_MAC_PRODUCTION_SHA`.
`--check` runs the detector first and uses the current Mac production SHA if
it finds a pending request. The reviewer receives the taste document, the full
knowledge brief, exact gate history, grouped failure rates, fix attempts and
Git churn. Its two fresh read-only Codex sessions first diagnose capabilities,
then inspect all prior hypotheses and propose experiments. The optional
`knowledge/convergence-config.json` sets `timeout_seconds` (at least 2700),
`codex`, `model` and `history_start`.

Review artifacts stay under `knowledge/convergence/<request-id>/`. Add
`--publish` to file the memo and up to three structural bets. Use repeated
`--bet NUMBER` options to select proposals on the first publication. A retry
uses the saved selection and checks GitHub receipts before repeating writes.
Published experiments appear before failure categories in `kb.py brief`.

To request one rebuild after an old five-minute Node test timeout, verify the
public issue and its original build base, then use the current production pin
for that lane. Run the command from the active convergence checkout so the
unattended dispatcher can resolve the recorded retry directory.

```sh
python3 tools/mushroom-bench/bet_factory.py QA_HOME REPO ISSUE --retry-build \
  --expected-base BLOCKED_BUILD_SHA --expected-pin CURRENT_LANE_SHA
```

This reserves one eligible structural build for the ordinary dispatcher. The
original timeout, log and worktree remain available. The retry builds in its
own directory, runs the full focused test suite and proceeds through the
existing measured gate. Use the normal release-autopilot source advance to
activate factory changes in the unattended convergence dispatcher.

If production advances while an ordinary structural build is running, its
worker can refresh the proposal once before gate admission. The original
worktree, test receipt and branch stay in place. The worker uses a separate
`refresh/` tree on the newer pin and reruns the focused tests. Its record
links both builds. The changed Git blobs must match exactly. For edits to
ordinary JavaScript files directly in the harness source directory, a change
elsewhere in the same file is allowed only when the original patch applies
with eight lines of context and produces the same tree as the cherry-pick.
Paths, file modes and the staged result after testing must still match. A
second pin change stops the worker. A proposal that
has not started can build directly on the newer pin. Explicit retries, Dojo
offers, transfers and candidates already at a gate keep their original bases.
The native comparison and promotion requirements still apply.

### Noelle practice

For an opt-in public CreativeRotation plan, include both `"noelle_persona": "chaotic-kid"` and
`"noelle_noise_seed": 470` alongside the revision and world seed. Choose cautious, explorer,
builder, chaotic-kid or speedrunner and an unsigned 32-bit noise seed. Only noelle-play
segments receive these options. Leave both out for ordinary runs and paired evaluations.

Keep the world seed, scenario, starting kit, controller revision and play-style inputs together.
The report's play-style.json records game order on day-outs, exits when drawn and movement
noise (pause in milliseconds, missed or extra press and yaw offset in degrees). The two random
streams are independent. Equal inputs reproduce draws, though world timing can change which
moves are safe enough to perturb. The Avatar announces the style in watcher-narration.jsonl
even when model calls are off.

### Public Avatar decision practice

Start a single watcher for an unsealed public practice report with
`python3 tools/mushroom-watcher/watch.py --report "$REPORT" --practice-seed 471`.
Keep the same uint32 seed on restart. Omit the flag on ordinary or paired trials.
Each look, plan, fallback review and drive decision has a separate sequence in
`avatar-draws.jsonl`. The seed selects a run temperature for nonreasoning GPT-5.4
API requests. Slow API planning occasionally uses the mini model. Subscription
backends keep their configured model and effort. Null temperature means provider default.
All paths use budget.py. A slow planner can issue a normal skill call or return three
options in one reply. Only well-formed options the planner marked viable can be drawn.
Existing control, wait and hazard checks still govern execution.

Run `python3 tools/mushroom-watcher/practice_sampling.py < "$REPORT/avatar-draws.jsonl"`
to verify draws and reconstruct selected text plans offline. The replay uses the saved
candidate list. A fresh inference or a differently timed game may produce different options.

### Measuring public practice novelty

For each Java and Switch routine fixture the scheduler estimates the chance of a
new result from the last six hours on the same lane, build, harness, client and
scenario. A previously passed fixture cannot add another first pass. Distinct
failure categories count once. Three identical outcomes on the same fixture
exhaust its routine score until the window changes. Churn, required regressions,
assigned work, heartbeats and gates have their own admission rules.
Dojo applies the same weighting to the current level's recent public cohort
after the baseline phase, using fresh seeds and retaining failure replays.

The Linux Bedrock server rotation ranks eligible scenarios on the next world
seed using the same six-hour score. It keeps the usual mixed schedule on ties.
Five consecutive failures with the same normalized reason rest that scenario
until the window or build changes. The draw and candidate scores are recorded
in the result. Only scored routine gameplay counts. Incident replays, directed
assignments, rejoin probes and release checks retain their independent rules.

Inspect expected_novelty in routine dispatch records and public scheduled.json
files. Compare the steward's loop verdicts per scored run before and after
promotion on the same lane. Exclude holds and distinguish simulated replay
from live results. A reduction in total launches alone does not prove improvement.

### Integrated path query (#511)

The Java reach-portal-room segment asks a temporary unspawned zombie for a
path to a surveyed approach or scout target. The controller uses the first
safe step, opens a hand-operated passage when needed and surveys again.
A partial result leaves the final goal and recovery clock intact.
Set `MUSHROOM_MOB_PATH=0` for a control run, or `1` to enable the action
in another integrated Survival trial. The assisted quarry-tools drill with
both `MUSHROOM_MOB_PATH=1` and `MUSHROOM_MOB_PATH_CHECK=1` checks a
round trip through an oak door and a gap in iron bars. Inspect `mob_path`,
`interact_block` and `go_to` rows in the trial action trace.

### Recording owner decisions on #191 memos

When the owner answers a published weekly or stall memo, chief of staff verifies the
reply in the original conversation and summarizes the decision. A bot comment from
the same GitHub account is insufficient evidence. Use a stable permalink or a
session and turn ID for the reply. Keep private conversation text out of the ledger.

```sh
python3 memo_decision.py "$memo_key" "$reply_reference" "$summary"
```

Use the publication directory name under `knowledge/memos/.receipts` as the key.
Relay the decision through the existing implementer thread. Repeat the command
with `--relay "$message_receipt"` after delivery and with `--effect "$result_receipt"`
when the implementer provides the commit or trial. Each step updates the same
decision visible in `kb.py brief --full`. Conflicting evidence for a reply is
rejected. The command only records receipts. It cannot authenticate a reply,
send a message, grant promotion or change a production pin.

### Treeless island in fresh Survival

Replay #1333 with the native Java client on a disposable world.

```sh
python3 tools/mushroom-bench/verify_launch_frames.py --revision HEAD --hosts linux --modes treeless-coast
```

On seed `3014697072908130049`, public runs `raUEJ2` and `M76mdQ` searched
the coast and finished with full health and no wood. Look for the departure
from searched ground, the first recovered log and the starter tools in the
frames and action trace. An unfinished search leaves the route to wood unproven.

This uses an exploration slot with the natural `S1-stone` start, Rules and
the installed walking profile. The host receipt requires both recorded frames
and a native Survival pass, including reopening with the same dog. The replay
does not change the benchmark rosters or default launcher checks.

### Camp restocking during a mineshaft scent

Run the opt-in Linux Java replay for #217 and #475 from the repository root.

```sh
python3 tools/mushroom-bench/verify_launch_frames.py --revision HEAD --hosts linux --modes camp-recording
```

This uses the assisted camp-return scenario on seed `3220038464522891344`.
The host receipt records frame validation, the native trial outcome and
`mineshaft_during_chest`. The check requires all three. A successful visit
without a mineshaft notice between two observations of the same open chest
leaves the interruption untested. The native objective checks the original
dog, the camp and its reserves. This replay uses an exploration slot.

### Recording checks for individual Survival scenarios

Run selected public assisted starts with the installed walking profile and the bridge built for each host.

```sh
python3 tools/mushroom-bench/verify_launch_frames.py --revision HEAD --hosts linux \
  --modes equipment-recording defense-recording evade-recording quarry-tools-recording \
  scouted-trail-recording eye-route-recording ender-supplies-recording end-kit-recording quarry-iron-recording
```

Each mode starts a disposable world on seed 14721. Short scenarios request a
frame every half second. Longer scenarios request one every two seconds.
The recording check requires the source and walking witness, a live-view
marker, at least two progress frames and successful decoding of every frame.
The command shows the recording and the native result separately. For example,
`frame=pass trial=fail-harness` means the recording worked and the native test
failed. Once a trial returns a report, the receipt keeps its path and
`trial_outcome` even if a frame is missing. The default launcher checks and
the held-out gate do not include these assisted starts.

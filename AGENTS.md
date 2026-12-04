# Minecraft mods agent guide

These instructions apply only to this Minecraft mods repository and its worktrees.
Read `docs/ENGINEERING.md`, `docs/TESTING.md`, and the relevant mod's documentation
before changing gameplay or the testing harness. Follow the shared communication
contract at `/Users/abellicon/.agents/skills/human-communication/references/voice-contract.md`.

## Engineering changes and verification

- Write down the player-visible or caller-visible outcome and how you will
  prove it. Make the smallest complete change that reaches it, and keep each
  rule with the code that owns it.
- For a reproducible bug, see a focused check fail for the expected reason
  before fixing it. Rerun the same check through the usual entry point after
  the fix. Use a native reproduction when it is the faithful option. For a
  refactor, capture the current behavior and run the same checks before and
  after the change.
- After two attempts fail at the same check, name the assumption both attempts
  shared. Identify where that decision or state belongs and choose an
  experiment that could prove the assumption wrong before retrying.
- For operations designed to be retried, verify what took effect after an
  uncertain response. Check that a repeat or restart cannot duplicate the
  intended outcome. Isolate independent runs and give shared mutable state
  one writer at a time.

## GitHub work tracking and continuity

Use GitHub issues in `alicon/minecraft-mods` for active work, progress, bugs, and
handoffs. Search for a matching open issue before creating one. Maintain one
owning issue for the current task; link separate reproducible gameplay bugs.
Do not use company Jira for this personal project.

## Mushroom Multiverse releases

Identify the owning issue and integrating thread before changing a shared lane.
Develop in an isolated worktree and submit a clean, pushed revision through
[the Multiverse release queue](docs/MULTIVERSE_RELEASES.md). Stage and promote
that revision through the Mac release coordinator. Record the candidate and
native receipts on the issue so parallel threads can continue from the same
source and current production pin.

Checkpoint at meaningful milestones, before a handoff or ending a work session,
and **before context compaction whenever advance notice permits**. Compaction
may happen without an opportunity to act, so do not rely on that timing alone.
Immediately after compaction, read the owning issue's latest checkpoint, inspect
the worktree and live connection, and record any missing progress before resuming.
Do not post duplicate checkpoints when nothing changed; note that state was verified.

Each checkpoint should make continuation possible without the chat:

- Goal, owning issue, current status, and next concrete action.
- Branch, worktree, base/current commit, and uncommitted changes.
- Implemented versus planned work; confirmed bugs versus hypotheses.
- Tests/scenarios run, passed/failed/blocked counts, reproduction commands,
  and report/screenshot paths (say explicitly when evidence is local only).
- Live Minecraft version/profile, exact test save, bridge address, and any
  running process or pending test that must be checked before restarting.
- Blockers, limitations, and decisions actually needed from the user.

Use verified account attribution for agent-authored issue bodies and comments.
Do not close an issue merely because a session ends or a partial pass succeeds.
In pull request descriptions, avoid closing keywords next to unresolved issue
references, including negated phrases such as "does not resolve #123". GitHub
still treats those as closing links. Check the PR's closing-issue references
before merging and verify the intended issue states afterward.

## Check the QA objective during long runs

Use the `forest-for-the-trees` skill when available. Review the run after its
first useful evidence, roughly every ten minutes of active work, and after
two retries of the same failing tactic. Name the player-facing mod behavior
under test and what this run has actually proved. If setup or vanilla
progression dominates, run the closest focused mod check and keep the
long-duration run when it is still useful. Record harness failures as
harness evidence and keep the full acceptance criteria for the owning issue.

While working on [Mushroom gameplay QA #158](https://github.com/alicon/minecraft-mods/issues/158),
read the newest **Astra campaign strategy** on continuation and at the next
long-run review. The Mac keeps the current strategy in
`~/Library/Application Support/MushroomQA/hourly-review/latest.md`.
Use the current finish criteria in the issue description. Prioritize native
evidence for new Mushroom features, including discovery, reproduction, and
recovery from gameplay failures. Use Rules for unattended play. Use Astra's
guidance at decision boundaries to choose the next native test and record the
result. The dragon expedition is one scenario. Preserve its playable save and
use shorter, focused gameplay when it better covers the feature under test.
Record the result under the strategy ID in its heading:

```sh
/usr/bin/python3 "$HOME/Library/Application Support/MushroomQA/hourly-review/review.py" \
  --record-outcome STRATEGY_ID advanced 'Observed native result and report path'
```

Use `failed` for a failed experiment or `skipped` with the specific reason.
On Abel’s Mac, the expedition checkout publishes a timestamped local status
and report summary after commits. At an uncommitted QA checkpoint or after
a local run finishes, refresh it for the hourly reviewer with
`/usr/bin/python3 "$HOME/Library/Application Support/MushroomQA/hourly-review/review.py" --publish-checkpoint`.
Compare its evidence with the current save and choose the next experiment.
At the next checkpoint, record whether the advice was tried, the native
outcome, and what will change if it stalled.

Use [the forward-camp plan](https://github.com/alicon/minecraft-mods/issues/158#issuecomment-7250260721)
to break the iron stall. Prioritize the earned-pickaxe checkpoint and build
daylight cover near the known vein. Regroup, provision, and checkpoint with
Mushroom there. Advance to one filled bucket and a safe portal scout. Earn
the second bucket in End preparation and verify both phase boundaries.
Keep comparable healthy fresh campaigns running where capacity allows.

Follow [the current campaign strategy](https://github.com/alicon/minecraft-mods/issues/158#issuecomment-7246191164).
Run as many disposable native Java Survival campaigns in parallel as the Mac
can sustain without degrading client ticks, controller responsiveness, or
ordinary use. Compare with a healthy single-run baseline and reduce concurrency
when responsiveness drops. Give each run its own world, worktree, bridge port,
and report. Keep one playable Survival campaign moving toward a dragon kill.
Use ordinary building, farming, exploration, and companion care. Respond to
deaths through normal play in the same world when testing recovery. Record the
dog's identity, loss, and any homecoming as gameplay evidence. When a checkpoint restores
Mushroom after a loss, log the likely cause and the change you will try before
repeating the risky action. After two failures with the same tactic, change
the approach or pursue a useful objective elsewhere in the same world.
Capture a few native gameplay views during meaningful progress and put them
in the active run report's `progress-screenshots` directory for the hourly
email. Keep the current view and label the milestone or activity.

Carry forward the last verified Mushroom behavior, the farthest point reached
in one uninterrupted campaign, and any intervention needed. A repeated harness
stall calls for a different tactic. A focused replay can verify a mod fix while
the campaigns continue. Report each campaign's progress from its own trace.
Record what happened when a player next encounters the situation through
ordinary play.

Dad's Beast is available as a native Windows QA worker. On Abel's Mac, see
`~/Library/Application Support/MushroomQA/dads-beast/README.md` for the
verified SSH route, separate Windows workspaces, and on-demand expedition task.
Use the main expedition thread to choose and dispatch Windows runs. The
Windows controller handles gameplay locally. Check the run and its source
revision before dispatching another one, and attribute Windows evidence to
its own clients.

## Safe live testing

Use a disposable copied save for destructive scenarios, never a family save.
Verify the save identity and single-player bridge before mutating it. Keep the
bridge bound to loopback. Test cases must reset their fixtures, use bounded waits,
save failure evidence, and distinguish setup failures from behavior assertions.
Run the relevant automated tests and repository checks. Record any unrun checks.
Java changes require rebuilding, installing the jars, and restarting Minecraft;
a passing old client does not validate new code.
Freeze the copied world's mob ticks after an investigative failure before lengthy
code or review work, so the fixture does not keep aging. Players can still tick
while the world is frozen: verify the owner's health and position, and explicitly
resume world ticks before the next native-input test. Preserve the failed report.
Failure screenshots must preserve the current owner/view: no camera teleports or
rotation, screen closing, HUD hiding or chat clearing. Even a same-position `/tp`
can dismount the owner and reset native movement/ground state.

## Gradle run isolation

Serialize Gradle invocations in one worktree, including different Minecraft
targets. Versioned build directories do not isolate task history or Loom's
generated launch configuration. Competing runs can lose runtime classes and
fail with class-loading errors. Use separate worktrees with independent project
caches when parallel builds are needed. Preserve such failures as harness
evidence and verify a serialized run before calling them gameplay regressions.

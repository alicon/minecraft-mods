# Mushroom tight loop

The Mushroom QA application reviews finished trials every 15 seconds while enabled. Failures, slow passes and stuck runs get a durable claim and a headless Codex worker. The worker reads the contact sheet and trial logs. By default it can fix the controller in its own worktree and submit a PR. The service publishes the worker’s disposition on #553.

- Stage or update with `tools/mushroom-tight-loop/install.sh`. On first install or migration, install the QA application with `python3 tools/mushroom-qa/install.py` after the old review service stops. The app retires the legacy launch agent and preserves the original plist.
- Each `phase` invocation scans and dispatches once. A worker keeps the exclusive lock on its claim until it finishes. A later pass reads its receipt. The app pause stops new passes and leaves existing workers alone.
- The Mushroom QA menu writes `MushroomQA/strategy.json`. Choose `tight-loop-one` for one concurrent review, `tight-loop-fleet` for parallel rungs, or `off` to keep recording without launching workers.
- Under `~/Library/Application Support/MushroomQA/tight-loop/`, create `PAUSE` to suspend dispatch. Create `REVIEW_ONLY` to give newly claimed trials a read-only Codex review and publish the next action for #553. Each claim retains its original mode through retries.
- Inspect `claims/<claim>.json` for the trial, disposition and public URL, and `workers/<claim>/worker.log` for worker errors. Provider failures retry with backoff up to an hour. Existing worker leases survive service restarts. Before publishing, the service checks #553 for its stable claim marker under the authenticated account.
- On upgrade, unfinished entries in the original ledger are imported once. Previous worker logs and worktrees remain available. The six-hour pending queue expiry still applies.
- Run `python3 -m unittest discover` in this folder to include the service interruption test. For a disposable installation, set `TIGHT_LOOP_HOME`, `TIGHT_LOOP_REPO`, `TIGHT_LOOP_WORKTREES`, `TIGHT_LOOP_GH` and `TIGHT_LOOP_CODEX`. The `tick` command runs one normal service cycle and `once` scans without dispatch.

The same worker response can include one public visual judgment. When it cites existing
native frames, the worker writes `visual-review.json` in the public trial directory and
includes its JSON in the #553 receipt. The schema is in `tools/mushroom-qa/visual_review.py`.
Frame names refer to `progress-screenshots/`. A null judgment records only the disposition.
Private and text-only trials are excluded before review. The existing incident supervisor
groups a class after three distinct public trials finish within a rolling 24 hours.

The plateau check counts trials whose exact source includes the last verified
fix for that rung. A worker marks a relevant PR with `<!-- mushroom-rung-fix:RUNG -->`
and reports its merge. The service verifies the claim and merge into `main`, then
records the rung, PR and merged revision in the ledger. Earlier trial rows stay
in the ledger for review. Unrelated merges leave the count in place.

The plateau check also reads public feature replays archived under
`MushroomQA/feature-evidence`. A native pass tied to a frozen start in the
current failure streak ends that streak at the native completion time. The
ledger records `native-replay-pass` separately from fresh trials and identifies
whether the replay started on the recorded production pin. Candidate replay
evidence can end the investigation hold. Use a separate pinned run and a
fresh start to measure production behavior and transfer.

### Review a backlog resolution (#1534)

The supervisor reads the public GitHub inventory every ten minutes. In the QA home,
`tight-loop/backlog/settings.json` uses `mode` of `observe`, `pilot` or `active`.
Omitting the file disables paid issue work. A pilot limits issue work to the
`issues` list. Active mode includes other eligible public Mushroom bug reports.
Both respect the ordinary fleet limit, holds, `daily_attempts`, `model`, `effort`
and `timeout_s`. Restore observe mode to stop additional dispatch while preserving
completed and pending claims. The regular Java pause is independent.

After checking the native artifacts, the chief can explicitly adjudicate one
issue. Use the issue number as a key in `plans.json`. Set `node` to its GitHub
node ID, `pr` and `merge` to the merged PR number and full commit, `targets` to
the affected release names, and `checks` to a mapping of file paths to required
text. Include `owner`, `next_action`, Unix `review_at`, `acceptance`, `original`,
`regression` and `trigger`. For a harness issue choose its observed `failure`
(`setup-failure` or `bot-failure`). Mod issues default to `mod-defect`.

Prepare a separate local packet after reviewing all outstanding cases. Never
copy a packet from a report or issue body. Only public evidence goes into it.
Every replay needs a unique run ID and an actual sighting of the trigger.
Example fields for one target follow.

```json
{
  "number": 123, "action": "close", "updated_at": "2026-12-10T00:00:00Z",
  "reviewed": true, "complete": true,
  "replays": [{
    "target": "linux-java", "revision": "full installed commit", "run": "public run ID",
    "public": true, "exposed": true, "trigger": "missed cue",
    "outcome": "pass", "evidence": "Same owned dog stood and followed at 12 HP."
  }]
}
```

Preview with `python3 -I verdict.py packet.json --home "$QA" --repo "$REPO" --gh "$GH"`.
The checkout must contain the target revisions. Confirm the preview, put the
issue in the explicit scope list and repeat with `--apply`. Use the exact same
packet after an interrupted write. The tool records an intent before the
transition, then checks GitHub for its unique marker on retries. Reopening
requires `action` of `reopen` and a fresh run reproducing the specific failure
after a managed closure. External and disputed closures go to the chief for
review. Visual comparisons stay with `class_outcomes.py`. The unattended
inventory has no issue mutation path.

### Backlog review rotation (#1534)

In active mode an ordinary chief wake can carry up to five overdue reviews every half hour. The inventory reserves one review in five for neglected work. A named assignee, hold, open PR, checkout, active claim, specialist replay or incomplete inventory keeps the ticket out of this rotation. The prompt carries numbers and ticket IDs. Verify the issue, responsible role and current work before acknowledging. The installed command is

```sh
python3 "$HOME/Library/Application Support/MushroomQA/tight-loop/app/backlog.py" review NUMBER KEY \
  --next 'Concrete next check' --evidence 'Public run or issue comment' --hours 12
```

The review retains the responsible role and sets a new deadline. No GitHub write or automatic closure occurs. A sent wake leaves the review overdue until the chief supplies a disposition. A failed queue submission retains the ticket for retry. If the chief records no decision within two hours of delivery, another ordinary wake can carry the same ticket once. After a further two hours the app escalates the missing decision to the chief. A late result can still satisfy the original ticket once. A changed issue body or reopening invalidates the old disposition on the next scan.

If the chief queue is busy and an overdue review has waited at least 30 minutes for its first delivery, the app shows that delay on the issue and the digest counts it. This keeps the original deadline, assignment and delivery key. No extra worker starts. A stale queue observation cannot declare a delay.

When the QA application ships independently, a restarted application can supply newer installation evidence. Its file must predate startup and a fresh successful judgment. The local release checkout must have the later application change on the first-parent history of origin/main. Every monitored file must match that revision, with only the application changed from the original receipt. A mismatch leaves the installation unverified and preserves the receipt for investigation.

PR-linked closures without a matching verdict leave a separate review in snapshot history and the daily digest. They do not inflate the open count. For these tickets, inspect the closing event, owner intent, target contents and trigger evidence. Use the same review command with a dated follow-up while pending. Append `--closure intentional` to record a confirmed human choice or `--closure verified` to record a verified fix. A reopen or matching late verdict retires the ticket automatically. These decisions are local and never change GitHub.

Bug workers use public reports and checked release content. A stale pending experiment is superseded before spending. Two equivalent completed attempts without resolution go to the chief for a different experiment. Receipts remain on disk. Changing the mode in backlog/settings.json to observe stops new assignments and keeps reconciliation and existing receipts. The pilot mode restricts bug jobs to the configured numbers and omits general review tickets.

### A replay missed the failure condition

Leave the issue open. For a reviewed public pilot or active invariant with an existing plan, use the installed verdict tool with a local coverage packet. Include the issue number, current GitHub updated_at, public run ID, exact 40-character revision, trigger, observation in evidence, next experiment and a deliberate fault that should fail the detector. Set action to "coverage", public and reviewed to true and exposed to false. Use the same --home, --repo and --apply flags as a verdict. This action updates the local experiment, preserves prior evidence and advances its review time. It sends no GitHub comment. Hold, stale inventory, active checkout, open PR and specialist protections still apply. The next worker gets the new test under the ordinary spending limit. Confirm the fault fails and its control passes. An instrumented control alone cannot resolve the underlying gameplay issue.

## Seven-day coverage and worker outcomes

Run the read-only digest from a checkout at the revision you want to assess.

```sh
python3 tools/mushroom-tight-loop/meta_digest.py --as-of 2026-12-22T22:50:00Z
```

Omit `--as-of` for the current time. Use `--home PATH` to select a different QA home on the same host. The digest reads the existing knowledge database in read-only mode, the tight-loop ledger, public evidence, and the checkout's Git history. A missing database is an error. It never starts a worker or posts a comment. Preserve those inputs to replay an exact report. Ledger rows without offsets use the QA host's local time.

- Worker counts cover the last 25 public results with accessible evidence through the requested time. A review comment URL alone has unknown disposition. A reported PR without a merge at worker completion counts as a fix that did not land in that run. The digest does not query GitHub for later merges. Recurring stalls use the diagnosed failure class or the affected rung. Receiptless escalations have their own seven-day count.
- The feature map in `mods/mushroom-the-yorkie/feature-coverage.json` links production paths to scenarios and applicable invariant IDs. An empty scenario list means we have no direct scenario mapped. Monitor names describe available checks and confer no coverage. A run means a scenario was exercised, including gameplay failures. The database and ledger overlap, so combined counts use distinct public report paths. Unmapped changes need review. A zero says no qualifying evidence was found in these sources. Separate GameTest or manual runs can exist.
- Play counts come from the seven-day trial ledger. A failed trial with a recorded action span below 15 seconds or a setup error contributes to the setup fraction of all trials. Short passes and failures of unknown duration are separate.
- Only live observer scores and scored watcher alerts qualify. A severe trial needs a score of at least two. A detector gap requires a readable empty violation log and an empty postmortem findings list. Missing or malformed evidence is unverified. Compare the sampling counts with the number of trials before interpreting zero gaps.

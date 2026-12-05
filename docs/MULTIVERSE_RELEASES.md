# Mushroom Multiverse releases

The Mac owns live releases. Agents develop and reproduce bugs in separate Git worktrees. Each issue has one integrating thread and each production target has one promotion at a time. Add the issue and the candidate commit to the queue when the change is ready to stage. Reproduce or review in a separate checkout if another thread owns the issue.

## Submit and stage

Use a clean commit on a pushed branch. Include the relevant GitHub issue, exact revision, native evidence and the next unresolved gate in the branch handoff. Put new changes on a new commit. The same commit may go through the web and Java queues independently.

    release=tools/mushroom-release/release.py
    python3 "$release" submit web <commit> --owner "<thread or agent>" --issue "#<issue>"
    python3 "$release" stage-next
    python3 "$release" status

The queue lives in the shared MushroomQA Application Support directory. The Multiverse **QA jobs** page shows live revisions and pending candidates. Staging is serialized. Submissions can arrive while a candidate is staging. Failed candidates retain their staging log and can be restaged after a transient failure. Use `hold <candidate> --reason "<observed blocker>"` to show the blocker in QA jobs. Use `cancel <candidate>` to retire a candidate superseded by a new commit.

## Promote

The web gate runs the backend tests and serves the candidate against a disposable copy of the live audit database. Promotion checks the live source fingerprints again, installs the tested files, restarts the web, origin and telemetry services, and compares the live HTTP responses with the candidate. The site data, Access configuration and captures remain in the state directory. A failed post-deploy check restores the previous files. If an interruption leaves a pending transaction, run `recover-web` before the next promotion. The release receipt and rollback files stay beside the candidate.

    python3 "$release" promote-web <candidate>

For Java, run the segment benchmark against the host's current production pin. Use the same fixtures and tick rate for both revisions. Use `--claims` to pass a comma-separated list of claimed segment or failure-category improvements. For a category key that contains commas, use the repeatable `--claim 'category:<exact-key>'` form. A category claim requires both fewer occurrences and a one-sided p-value below 0.10. Save the result table on the owning issue. The Mac release coordinator and the pool require a `PASS` receipt for the host and exact candidate in `bench/gates/<candidate-sha>.json`. The file keeps independent `hosts.mac` and `hosts.windows` receipts. If the production pin changes before promotion, run the comparison against the new pin.

The gate can resume the latest standing trial for each fixture when its native report and source, host, fixture, rate, suite and bridge match. Waiting gate trials get first claim on exam seats when the Dojo work mix is enabled. With the previous shared pool, they get first claim on the next available benchmark slots. Admissions still honor the existing memory checks, and active trials finish normally. If the resulting comparison has an invalid segment, the gate reruns that segment without reusing the standing receipts.

Both Java gate arms use the same thought HUD setting. The receipt records the setting, fallback HUD source blobs, and the native runtime revisions. A pinned build gets the fallback HUD files or launcher hook it lacks in a derived QA runtime. The release still promotes the original candidate SHA. Held-out runs display an anonymous label and keep their live feed private.

In-game chat, overlays, HUD feedback, and narration are eligible gameplay bets. A bot or adviser can use those signals as part of the candidate. Match fixtures and shared launch settings across both arms, preserve each revision’s implementation, and judge the candidate on the benchmark scoreboard.

A gate comparison pins one rotating roster for both arms and for retries. Generated and staged starts draw from the public world pool. An archived stage rotates when additional matching saves exist. The frozen production baseline remains the scoreboard’s comparable control. Java receipts record the native start biome when the launcher reports it.

Both gate arms use the Baritone goal and path display policy. Native reports record the actual settings when Baritone is loaded. The gate reuses completed results under matching conditions. It takes a first look at five matched starts per arm, beginning with declared segment claims. A decisive regression can end the gate there. A decisive pass covers every in-scope segment and the existing held-out cohort when installed. Close results continue to the full cohort. The knowledge store records the exact decision and receipt path.

    python3 tools/mushroom-bench/bench.py gate --host <mac|windows> --candidate <candidate-sha> --base <production-sha> --issue <issue>

The issue comment uses `GH_TOKEN` or `GITHUB_TOKEN`. For emergency repairs to broken infrastructure, `--change-kind infrastructure --override "<reason>"` records the signed-in GitHub author, reason and audit comment on #191. The override requires a successful audit comment before the gate can authorize promotion.

For Mac Java, stage the same source commit under `mac-java`. Extract the staged archive into a disposable workspace, launch the official Java client with `MUSHROOM_EXPEDITION_POLICY=fleet-hybrid` and a free loopback bridge port, and retain the native report. Promotion checks the benchmark receipt, clean revision, world load and observed Survival progress, then updates the pool pin under its existing lock. Existing worlds drain naturally. Watch the next managed worker for the new revision, native actions, adviser outcome and game chat. A candidate changes the default for future workers. Current workers keep their running build until they finish or save and rejoin.

    python3 "$release" promote-mac-java <candidate> --native-report <report-directory>

For Windows Java, stage under `windows-java`. Use the checksum-named archive and the existing native-canary uploader. Before replacing the Windows pin, require the same checksum on the worker and a disposable native run that accepts a mailbox task and records its world outcome. The installed worker inspector must be healthy. Coordinate pin changes with the release owner and the pool lock. Windows production promotion still uses the native operator workflow.

For Bedrock and Switch, use the retail rig lock and report the client, account role, input route, join path and native outcome. Use the documented scripted fallback while independent Hybrid actions remain unqualified. Compare both editions on disposable saves before promoting a gameplay change. Track iPhone builds by source revision and simulator or physical-device receipt.

Keep release notes in the owning issue. A Windows connection error, a reused observation or a launched client without in-world proof stays pending in the queue. Keep build evidence outside the worktree, and save the current campaign checkpoint before an intentional lane restart.

[GitHub Actions concurrency](https://docs.github.com/en/actions/concepts/workflows-and-actions/concurrency) · [Google SRE canarying releases](https://sre.google/workbook/canarying-releases/)

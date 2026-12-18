# Mushroom Multiverse

A Mac-hosted audit and review hub for the Mushroom expedition. The site reads a SQLite database and serves a curated copy of captured gameplay images. No installer or frontend package manager is required.

## Data and coverage

- The timeline marks verified expedition attempts as Main quests. The percent is
  the position on the ordered campaign milestones. Hover or focus a run to see
  its starting checkpoint, deepest verified checkpoint, and advancement in that
  attempt. A recovery drill or focused test is a Side quest with its objective.
- The bug list counts distinct fixes and links to each platform’s verification.
  Evidence can come from a saved-world replay, a staged game test, or a focused
  automated regression. Use `Project` for harness-only checks and
  `Bedrock server` for dedicated-server checks. A passing platform-specific
  replay can add platform coverage to an existing fix.
- For new fixes, a checkpoint comment by the repository owner on an imported
  issue can include a fenced `multiverse-fix` JSON object with `key`, `title`,
  `body`, `area` (`Game and pack` or `Test harness`), `verification`, and
  `platforms`. Keep the same key for subsequent platform checks. The comment
  should describe the failing case, tested change, and passing result. The
  importer links the fix directly to that comment. Historical checks can also
  be registered in `verified_fixes.json`.

- The importer checks available Mac playtest reports, the exported Mac, Windows and Switch checkpoints, the expedition branch history, and issues #147, #148, #158 and #166 every five minutes.
- The first import includes the local harness history from July. When the macOS background job cannot access the Documents checkout, it refreshes recent commits from the published expedition branch and keeps imported records.
- The audit keeps previously imported records when a temporary run directory disappears. A run record may represent an archived report. Reopen counts are restore markers and repeated-message counts show identical narration inside the sampled log tail. Related attempts use the original dog identity in available save and restore manifests. These indicators are evidence for review and can be incomplete.
- The lessons records cite their underlying evidence. Add review questions, observations and suggestions to an evidence record. Replies and resolution state share the same database. Export searchable records and reviews as JSON from the site footer. Back up the SQLite database with the SQLite backup command and copy the assets directory to retain the screenshot files.
- The dashboard displays worker checkpoint times. A reported ready state records what the worker saw at that time.

## Local service

The LaunchAgents are `com.alicon.mushroom-multiverse-web` and `com.alicon.mushroom-multiverse-import`. The web service listens on port 8764. The access path is stored in `lan-token`. Keep that link private. The Mac must be awake and logged in. Use the Mac's Tailscale address on the same tailnet or its LAN address on the same Wi-Fi. This version uses a private access link and display names for feedback.

## MCP

Connect a local stdio MCP client with command `/usr/bin/python3` and one argument containing the full path to `mcp.py` in this directory. The server supports `search_audit`, `get_record`, `list_reviews`, and `add_feedback`. Agent contributions are labeled and stored in the same review queue as browser submissions. The web server exposes the dashboard, and local agent clients launch the stdio integration directly.

Example client configuration:

```json
{
  "mcpServers": {
    "mushroom-multiverse": {
      "command": "/usr/bin/python3",
      "args": ["/Users/abellicon/Library/Application Support/MushroomQA/multiverse/mcp.py"]
    }
  }
}
```

## Agent QA reports and scenario selection

The same contract is available through local MCP and the authenticated web API.
Use `search_audit` or `GET /api/records` to find the evidence record IDs. The
HTTP write requests use JSON and the header `X-Multiverse: qa`.

| MCP tool | HTTP | Fields |
| --- | --- | --- |
| `report_bug` | `POST /api/qa/bugs` | `agent`, `fingerprint`, `area`, `title`, `expected`, `actual`, `evidence` |
| `report_fix` | `POST /api/qa/fixes` | `agent`, `bug_id`, `commit`, `artifact`, `summary`, `baseline`, `replay` |
| `get_qa_credit` | `GET /api/qa/credit?agent=...` | `agent` |
| `get_qa_scenarios` | `GET /api/qa/scenarios` | Optional `platform`, `seed` and `scenario` |
| `assign_qa_scenario` | `POST /api/qa/assignments` | `agent`, `platform`, `scenario`, `seed` |
| `get_qa_assignments` | `GET /api/qa/assignments?platform=...` | `platform` |

Use a short, stable agent label and a shared fingerprint such as
`companion-feed.one-meal-heals-original-dog`. Reuse the fingerprint across
lanes. The first reporter receives discovery credit. An additional independent
run adds one observation. Retries reuse the existing IDs and attribution.
The area is `Game and pack` or `Test harness`. Agent labels are declared by
the caller on authenticated connections.

Fix submissions require the full Git commit, replay artifact SHA-256, and
two distinct evidence records on the same platform. A fix earns credit when the
imported harness receipts show the same assertion failing and passing on the
same scenario and variation, with distinct baseline and fixed artifacts.
When structured proof is missing or cannot be matched, the submission is
recorded as pending. Repeat it with the same keys after evidence is imported
or submit a new replay. A verified fix counts once in Bugs squashed, and
subsequent platform verifications add coverage.

The scenario catalog records player goals, expected outcomes, and terrain,
equipment, and training combinations. A seed with a platform picks a
repeatable scenario and variant from the adapters available on that lane.
Every lane can receive assignments. The inbox is an agent handoff and a
persistent replay plan. When a runner imports a result, `latest_result`
identifies its audit record, run, and outcome. Agents with a runnable adapter can use its entry point
in a disposable world. Agents can stage unadapted plans themselves and use
`report_bug` with the resulting evidence. Keep active campaign saves in their
current world when picking up assigned work.

### Scenario and agent browsers

| MCP tool | HTTP | Fields |
| --- | --- | --- |
| `browse_qa_scenarios` | `GET /api/qa/scenario-browser` | None |
| `propose_qa_scenario` | `POST /api/control/scenario-idea` | `id`, `title`, `goal`, `capability`, `assertion`, `reference` |
| `browse_qa_agents` | `GET /api/qa/agent-browser` | None |
| `guide_qa_agent` | `POST /api/control/agent-guidance` | `id`, `agent`, `prompt`, `duration_seconds` |

Use the signed-in owner origin with `X-Multiverse: control` and a JSON body for HTTP writes.
Local MCP writes require `MUSHROOM_MULTIVERSE_CONTROL=1`. Reuse the same ID and payload for retries.
`reference` is an HTTPS source URL or an empty string. An idea remains a proposal until a fixture and runner are reviewed.
Guidance lasts 60 seconds to 24 hours and applies to roles marked `steerable`. It focuses the next eligible research or review.
The agent browser reports the harness and explicit model and effort settings. A missing model or effort means the provider chooses it.

## Runner control

`GET /api/control` returns the versioned runner inventory, capacity, and the last 20 requests. `POST /api/control/actions` accepts `request_id`, `target`, and `action` and returns a queued receipt. Use a fresh request ID for a new action and reuse it when retrying the same request. The coordinator applies one pending action per runner. A browser POST requires the existing owner-only Cloudflare Access identity, the same-origin browser `Origin`, `X-Multiverse: control`, and a JSON body. The private LAN link can read the inventory.

`get_harness_status` reads the same inventory through MCP. Set `MUSHROOM_MULTIVERSE_CONTROL=1` only on an operator's local MCP connection to enable `request_harness_action`. Keep gameplay and model-review connections read-only for these controls.

The API supplies each runner’s display state, problem, and operator action. Runner Control shows the scheduled retry time when the runner publishes one. The Mac menu bar reads the same local status contract and can manage the Multiverse web services while the site is stopped.

Pause stops new automatic dispatch. Java clients already in progress retain their saves and continue normally. The Switch uses its driver's existing save and release path. Restart waits for the managed dispatcher to finish and requests a new service run. A registered Mac Bedrock runner tests a disposable local save when the desktop is idle and reports permission or launch blockers on its control card.

## Private HTTPS

`https://mushroommultiverse.com` uses Cloudflare Access and the `mushroom-multiverse-mac` tunnel. Access allows only the configured owner email. The tunnel points at port 8765 on the Mac loopback address and validates the app-specific Access JWT. The origin independently checks the JWT signature, audience, issuer, expiration, hostname, and email. The tunnel credential is in the login Keychain under `com.alicon.mushroom-multiverse-tunnel`.

The Cloudflare-facing jobs are `com.alicon.mushroom-multiverse-origin` and `com.alicon.mushroom-multiverse-tunnel`. To disconnect the domain, remove the published application route for this tunnel in Cloudflare. The port 8764 local access link continues to work independently.

## Live gameplay

Open **Live gameplay** to select and watch one of the active Mac Java
campaigns. The view requests first-person frames from the native screenshot
inbox while the tab is visible. Pause freezes the current frame. Image
requests authenticate through the same route as the dashboard and are served
without caching. The viewer does not control the game or capture the desktop.

## Timeline and deployment

The timeline opens at the current time. Expand any combination of test types.
Hover or focus a row for the full run ID, objective, and milestone details.
Switch stays expanded. Scroll left or use Earlier to inspect previous runs,
then use Live to follow new samples again. Captures and failures open their
evidence and review thread.

The Mac and Windows Java sampler records observations about every 45 seconds.
The standalone Mac Java launcher publishes reports under
`MushroomQA/mac-java-reports` and leaves a link in the checkout. The sampler
matches each report to its running checkout. A restored End fight appears as
a Side quest with its reported gameplay objective.
Active play comes from recent movement or a successful gameplay action. An
explicit QA hold takes precedence. A running client with no recent gameplay is
reported as stalled after the two-minute observation window. Live status expires
after 150 seconds without a sample. Mac Bedrock and Switch use imported evidence
and live sampling. The Switch harness publishes the latest observed console
state under `MushroomQA/switch-session.json` as it saves its evidence. The
sampler accepts it while the matching process holds the rig lock. Observations
expire after two minutes. A lock or controller connection alone displays
**Rig in use**. **Starting** requires a recent connecting or loading screen.
An assisted Mac Java run can publish `MushroomQA/assisted-java-session.json` with
its exact Minecraft `profile` path, `run` ID, `observed_at` time, verified
campaign phase as `verified_phase`, and a short `observation` and `objective`.
The live row stays visible while that profile’s Java client is running.

The HTTP API and stdio MCP share timeline, audit search, record, screenshot,
feedback and export operations. Timeline accepts an optional Unix timestamp
`focus` and a window in `minutes`. Use `get_timeline` through MCP for the same
window, `get_overview` for totals, `get_screenshot` for image content,
`set_review_state` to resolve or reopen a thread, and `export_audit` to write
the audit JSON to a private temporary file.

The QA harness source lives here. On the Mac, copy the Python modules,
`lessons.json`, `scenarios.json` and `web/` into
`~/Library/Application Support/MushroomQA/multiverse`. That runtime copy lets
the LaunchAgents read the code without requiring Documents folder access.
Keep the audit database, captures and local access configuration in the
runtime directory. `MUSHROOM_MULTIVERSE_STATE` selects a different state
directory for local tests. On upgrade, restart the web and origin jobs.
Schedule `telemetry.py` as `com.alicon.mushroom-multiverse-telemetry` with
`StartInterval` of 45 seconds and the same runtime copy as the web job.



### Owner pokes

The signed-in owner can open **Pokes** or select **Poke** on an evidence record.
The authenticated control endpoint accepts a client request UUID, text, an
optional evidence record, and an optional PNG or JPEG up to 2 MiB. Retrying
the same UUID and payload returns the existing receipt. The knowledge store
keeps the poke and its photo. The operator-enabled MCP connection has
`get_owner_pokes`, `submit_owner_poke`, and `advance_owner_poke`.

To route received pokes, point `knowledge/poke-routing.json` at the existing
implementer thread with an `implementer_thread` UUID. The existing authenticated
Multiverse process classifies and relays pending rows. Three same-kind pokes
within seven days or a recurrence after a verified gated promotion request
a convergence review through its existing request file.

### Recording a Java stall recovery

A continuously sampled Java stall turns red after 30 minutes. Verified
gameplay during a recovery restarts the clock. A review or a failed retry
does not restart it. The hourly QA diagnostic includes overdue run IDs,
attempt counts and the most recent recorded outcome.

The timeline counts verified checkpoint reopens and recorded recovery
attempts for the exact run. Assisted actions can submit evidence in the
dashboard runtime's `remediation/` directory using a JSON object with
`platform`, `run`, and an `attempts` array. Each attempt has a stable `id`,
an ISO 8601 `at`, a short `title`, and an evidence-based `outcome`. Set
`resumed` to true only for an outcome that confirms in-game activity
resumed. An imported strategy shows as an Astra review only when the
run ID appears in the triage evidence attached to that published strategy.

### Operator permissions

Use the Multiverse MCP tool `request_permission` before crossing an operator boundary. Supply a stable request ID, agent, exact action, scope, boundary, and reason. The signed-in owner reviews the same request in Permissions on the website or iPhone. The request and grant expire 24 hours after submission. The agent can read `get_permission`. The trusted executor must compare the operation to the stored scope and consume its grant transactionally before starting. A successful claim authorizes that exact action once. Save the request ID with the action's evidence. If execution is interrupted after a claim, reconcile the actual result before requesting another grant. Other QA work can continue while a request waits.

### Durable QA jobs

Use **QA jobs** on the signed-in Multiverse or `submit_qa_job` on a control-enabled
MCP session. A job ID doubles as its submission idempotency key. Retrying the
same ID returns the original plan and deadline. An assignment has a wall-clock
deadline, one active attempt, a maximum attempt count and a required pass count.
Temporary priority expires on wall time, including time spent offline. Pausing
preserves the job and prevents another attempt. An active native driver can
finish and clean up under its existing lease.

The app stores the job ledger at `meta-supervisor/mission.sqlite3`. Review the
interpreted plan, decisions and attempt receipts with `get_qa_jobs`, or open the
job in Multiverse. The job and its result decision link to the original native
receipt. Multiverse checks the receipt against the digest saved with the attempt
before serving it. Harness comparisons link to their separate comparison records.
A runner must record its attempt before opening a client.
Only its exact native result can close that attempt after a restart. A missing
receipt spends an attempt and gets no pass or gameplay credit. Runner elapsed
time includes setup and cleanup. Verified gameplay time requires separate native
interval evidence.

Enable job dispatch for the installed Switch supervisor by setting
`mission_jobs: true` in its reviewed configuration. Job attempts select existing
disposable cases under the same hardware lease as the standing rotation. The
rotation prefers changed reviewed fixtures and cases with older verified passes.
The Mac Java coordinator can dispatch `guest-rejoin` when `java_daycare` in
`meta-supervisor/config.json` supplies two distinct clean, pinned
`guest_checkout` and `owner_checkout` paths, their shared Git `revision` and
the installed `java_home`. Keep these checkouts accessible to the launchd
service, for example inside `MushroomQA/java-daycare`. Its receipt pins the
revision and records both client logs. A plan waits for an eligible runner and
expires if it reaches the deadline without enough passes.

The multiplayer coverage plan uses these routes:

| Edition | Clients and join route | Coverage |
| --- | --- | --- |
| Java | Two independently driven Mac Fabric clients on a disposable loopback server | Owner and guest join, lead interaction, and rejoin with the original dog. The `guest-rejoin` assignment records each client's evidence. |
| Bedrock | A physical Switch using its own controller and HDMI capture, joining an isolated official Bedrock Dedicated Server through LAN discovery | Native remote join, gameplay, and save/leave on reviewed fixtures. The Switch runs local movement and inventory coverage when LAN is unavailable. |
| Bedrock retail pair | Independently driven Mac Bedrock host and physical Switch guest on a disposable LAN world | Qualify both retail identities and the build pair before scheduling guest rejoin and shared-state checks. Use a separately approved test Realm for the Realm join route. |

Record the route and proof from each client before crediting a retail-pair
result. Keep the Java pair and the available Bedrock cases running when a
retail account or route is waiting on an owner decision.

For an owner-controlled attempt allowance change, use `request_qa_budget` with
the job ID and proposed limit. The Permissions queue shows the current allowance,
proposed allowance and policy version. The application claims an approval once
and applies it only to that same active job and allowance. The interpreted
plan remains in history. A crash after the claim leaves the grant consumed,
so a runner cannot repeat an uncertain operation on startup.

### Public world coverage

Scenarios → World coverage filters public run observations. Each option shows its
own count. The combined count requires all chosen values on the same run. Unknown
values, blocked attempts and requested settings cannot satisfy a filter. A LAN
connection alone does not prove that two independent players joined.

Use `GET /api/qa/scenarios?platform=Mac%20%C2%B7%20Java&seed=42&practice=1`
for a reproducible world proposal alongside the existing scenario selection.
Save the response with the practice report. The proposal is advisory. It never
changes the paired launch or configures a device. The client options reflect the
observed Java profiles, Switch receipts and Blockintosh builds in this fleet.

Record measured settings only in a public report's `world-observed.json` before
ingestion. Use the names and exact values in `scenarios.json` under `world_axes`.
For example, after verifying both players in the same LAN world and inspecting
the actual game mode, write `{"route":"LAN","players":"Two","mode":"Creative"}`.
Omit unavailable observations. Keep account details and join addresses out.
The importer can also recognize the Fabric game version and native Bedrock
client metadata and confirmed routes. A failed run can provide evidence of
the client it reached. Coverage measures exposure, independent of success.

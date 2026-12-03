# Mushroom Hybrid QA rollout

This matrix covers the managed Mushroom Survival QA lanes in [issue #185](https://github.com/alicon/minecraft-mods/issues/185). Local evidence paths start at `~/Library/Application Support/MushroomQA`.

| Lane | Client and input path | Build and enabled capabilities | Native evidence and next gate | Follow-up owner |
| --- | --- | --- | --- | --- |
| Mac Java campaigns | Official Java 1.21.11 on macOS via the local native bridge | `d809f891` defaults to Hybrid. Rules controls the client. Advice and task outcomes appear in the game log. | Fresh and restored Hybrid and Rules pairs on `7a2faff5` started from the same seed or checkpoint. The timing and movement samples are in `feature-evidence/issue185/bedrock-shared-observer-5af27ae6/mac-matched-timing.json`. Continue collecting native outcomes from both pairs. | Mac Java pool supervisor |
| Windows Java campaigns | Official Java 1.21.11 on Dad’s Beast via the local native bridge and the Windows advice mailbox | `bd91f667` defaults to Hybrid. Its generated Gradle mappings are isolated per worker. | Run `expedition-survival.win-20261202-235322-90b019b7` restored the original world and Mushroom. Terra’s forage recovered a food point and a spare portion. The next job packed a brown bed. The regular pool then started `expedition-survival.win-20261203-000915-3d9e65c4` from this build. See `feature-evidence/issue185/mushroom-185-windows-isolated.d00H3N/windows-forage-native-evidence.json`. | Windows Java pool supervisor |
| Java fixtures | Official Java clients via native GameTests and the bridge | Each fixture runs its declared rules and assertions. | The native `camp-return` fixture verified the original dog at a usable camp and the contents of the chest and player inventory. See `feature-evidence/issue185/camp-return/expedition-survival.bZ0Kve/game.log`. | Mushroom Java fixture suite |
| Windows retail Bedrock | Minecraft for Windows 26.65 via native keyboard and mouse | Scripted host, save and exit. A disposable content log records per-player Survival state. | Joined with the physical Switch in run `supervised-retail-lead-rejoin-20261203T065506669588Z`. Both clients emitted health, hunger, position, inventory, nearby entities and input mode. Complete both isolated movement turns and qualify safe actions for advice before enabling Hybrid. | Windows and Switch retail QA |
| Nintendo Switch | Retail Bedrock 26.62 via SwitchNet on the dock and Pi HDMI | Scripted local inventory, movement and saves, plus native companion scenarios. | The supply escort verified feeding the original Mushroom. The Windows pair reported the Switch gamepad and player state. Finish the two-client control check and validate the Bedrock job driver. | Switch supervisor |
| Mac Bedrock | Retail Bedrock in the Mac compatibility runtime via window input | Scripted local Survival, inventory and reopen. | Collect reliable per-player Survival observations before enabling Hybrid. Use the scripted local scenarios in the meantime. | Mac Bedrock supervisor |
| Background Bedrock | Official Bedrock Dedicated Server 1.26.66.1 with simulated players | Scripted disposable add-on checks. | Use the server scenarios for repeatable gameplay assertions. Rendered-client input and retail network checks run in the retail lanes. | Background Bedrock supervisor |

## Matched Mac Java comparison

Both pairs used build `7a2faff5` and seed `-1221501434961450257`. The restored pair opened independent copies of `campaign-checkpoint-1796254148414-4296`. The movement columns show the median and 95th percentile between successful consecutive walks and exclude intervening actions beyond observations and aiming. The samples are from the indicated runs at the recorded checkpoint.

| Start and policy | Run | Observation p50 / p95 | Between-walk p50 / p95 | Repeat targets / walk arrivals | Task outcome at sample |
| --- | --- | --- | --- | --- | --- |
| Fresh Hybrid | `V80et5` | 59 / 148 ms | 444 / 860 ms | 17 / 292 | Bed verified |
| Fresh Rules | `F6nbcv` | 79 / 101 ms | 455 / 1079 ms | 8 / 74 | Started provisioning |
| Restored Hybrid | `cYxXQX` | 67 / 132 ms | 475 / 947 ms | 39 / 171 | Portal search stalled and exited without a safe food detour |
| Restored Rules | `XMXb5d` | 57 / 100 ms | 599 / 889 ms | 6 / 11 | Scouting from the iron checkpoint |

Hybrid had the shorter median between walks in both samples. Observation latency and tail delays varied, and the runs produced different numbers of eligible movement samples. The restored Hybrid trace records Luna continuing the scout and Terra suggesting food. That request expired without reaching a safe task boundary.

## Night-watch canary

On Mac build `b4b5d8e5`, restored run `expedition-survival.YZF5pu` expired a food request when it reached no safe action window. The same controller requested a new scouting plan during the wait. It accepted Terra decision `77fe7ba5` and verified native departures from the shelter toward the next search area. The trace is at `feature-evidence/issue185/bedrock-dedicated-controls-18ec62dd/mac-native-night-replan.YZF5pu.json`. A usable portal frame is the remaining witness for that route.

## Same-save recovery and opt-out

Native Mac run `expedition-survival.G8LZQt` recorded an ordinary owner death followed by Respawn in the same world. The controller continued with recovery provisioning. A later run reopened that recovery save and tried a different route. These receipts cover the recovery path separately from the matched timing trials.

The Mac-hosted Windows adviser retries model timeouts after 45 seconds. The longer cooldown still applies to capacity errors. Rules continues to drive the current save between available replies.

Create `fleet-rules-only` in a Hybrid run’s report folder to switch the current world to Rules at a safe boundary. Remove the marker to resume advice. Set a lane’s `fleet_campaign_rollout` entry to `enabled: false` in the pool configuration to start future jobs in Rules. The coach test verifies that advice in flight expires when the operator switches modes. See [Testing](TESTING.md).

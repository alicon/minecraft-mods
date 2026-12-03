# Mushroom Hybrid QA rollout

This matrix covers the managed Mushroom Survival QA lanes in [issue #185](https://github.com/alicon/minecraft-mods/issues/185). Local evidence paths start at `~/Library/Application Support/MushroomQA`.

| Lane | Client and input path | Build and enabled capabilities | Native evidence and next gate | Follow-up owner |
| --- | --- | --- | --- | --- |
| Mac Java campaigns | Official Java 1.21.11 on macOS via the local native bridge | `d809f891` defaults to Hybrid. Rules controls the client. Advice and task outcomes appear in the game log. | Fresh and restored Hybrid and Rules pairs on `7a2faff5` started from the same seed or checkpoint. The timing and movement samples are in `feature-evidence/issue185/bedrock-shared-observer-5af27ae6/mac-matched-completion.json`. All four trials reached a terminal result. | Mac Java pool supervisor |
| Windows Java campaigns | Official Java 1.21.11 on Dad’s Beast via the local native bridge and the Windows advice mailbox | `bd91f667` defaults to Hybrid. Its generated Gradle mappings are isolated per worker. | Run `expedition-survival.win-20261202-235322-90b019b7` restored the original world and Mushroom. Terra’s forage recovered a food point and a spare portion. The next job packed a brown bed. The regular pool then started `expedition-survival.win-20261203-000915-3d9e65c4` from this build. See `feature-evidence/issue185/mushroom-185-windows-isolated.d00H3N/windows-forage-native-evidence.json`. | Windows Java pool supervisor |
| Java fixtures | Official Java clients via native GameTests and the bridge | Each fixture runs its declared rules and assertions. | The native `camp-return` fixture verified the original dog at a usable camp and the contents of the chest and player inventory. See `feature-evidence/issue185/camp-return/expedition-survival.bZ0Kve/game.log`. | Mushroom Java fixture suite |
| Windows retail Bedrock | Minecraft for Windows 26.65 via native keyboard and mouse | Scripted host, save and exit. A disposable content log records per-player Survival state. | Joined with the physical Switch in run `supervised-retail-lead-rejoin-20261203T065506669588Z`. Both clients emitted health, hunger, position, inventory, nearby entities and input mode. The verified fallback is a Windows-hosted disposable Survival world with native guest join and per-player observations. Independent input-to-outcome evidence is still required before either client can accept orchestration. | Windows and Switch retail QA |
| Nintendo Switch | Retail Bedrock 26.62 via SwitchNet on the dock and Pi HDMI | Scripted local inventory, movement and saves, plus native companion scenarios. | The supply escort verified feeding the original Mushroom. The Windows pair reported the Switch gamepad and player state. Continue the scripted local and paired scenarios while the two-client control check and Bedrock job driver are unqualified. | Switch supervisor |
| Mac Bedrock | Minecraft for Windows 1.26.6501.0 via Blockintosh on macOS, using native window input and HUD capture | Scripted local Survival, inventory and reopen. | `mac-bedrock-20261203T023111430185Z` verified movement, inventory and position after reopening. The adoption fixture subsequently blocked on its visible window or bed witness. Use the scripted fixture where it passes until the client can provide reliable per-player Survival and task observations. | Mac Bedrock supervisor |
| Background Bedrock | Official Bedrock Dedicated Server 1.26.66.1 on Windows via WSL and simulated players | Scripted disposable add-on checks on bundle `c4cef4cb`. | `bedrock-server-20261203T075753952347Z` passed 150+ seconds of the Survival companion circuit and shut down cleanly. The server workflow covers repeatable gameplay assertions. The retail lanes provide the rendered-client coverage. | Background Bedrock supervisor |

## Matched Mac Java comparison

Both pairs used build `7a2faff5` and seed `-1221501434961450257`. The restored pair opened independent copies of `campaign-checkpoint-1796254148414-4296`. The movement columns show the median and 95th percentile between successful consecutive walks and exclude intervening actions beyond observations and aiming. Repeat rates use all valid walk targets, including unsuccessful attempts. Play lengths differ between runs.

| Start and policy | Run | Observation p50 / p95 | Between-walk p50 / p95 | Repeat targets / attempts | Walks under 2 blocks / arrivals | Native progress and stop |
| --- | --- | --- | --- | --- | --- | --- |
| Fresh Hybrid | `V80et5` | 59 / 144 ms | 494 / 1692 ms | 407 / 854 (48%) | 636 / 824 | Bed verified. Later timber recovery stalled. |
| Fresh Rules | `F6nbcv` | 78 / 172 ms | 512 / 1251 ms | 188 / 594 (32%) | 394 / 587 | Provisioning reached. The sheep search ran out of safe health. |
| Restored Hybrid | `cYxXQX` | 67 / 132 ms | 475 / 947 ms | 39 / 207 (19%) | 109 / 171 | Scout moved from the iron checkpoint. It could not safely return to Mushroom’s last position. |
| Restored Rules | `XMXb5d` | 64 / 149 ms | 596 / 1989 ms | 128 / 153 (84%) | 139 / 140 | Scout moved from the iron checkpoint. It stopped without a repairable portal, chest and ignition. |

Hybrid had the shorter median between walks in both pairs. Its restored run repeated far fewer targets. Its fresh run repeated more targets and had a longer tail delay between walks. The restored Hybrid trace records Luna continuing the scout and Terra suggesting food. That request expired without reaching a safe task boundary. The matched runs recorded no native respawns. The separate recovery case below exercised the native respawn path.

## Night-watch canary

On Mac build `b4b5d8e5`, restored run `expedition-survival.YZF5pu` expired a food request when it reached no safe action window. The same controller requested a new scouting plan during the wait. It accepted Terra decision `77fe7ba5` and verified native departures from the shelter toward the next search area. The trace is at `feature-evidence/issue185/bedrock-dedicated-controls-18ec62dd/mac-native-night-replan.YZF5pu.json`. That route expired without a verified portal frame. The controller asked for another plan. An arrow later hit during a dugout descent and the controller stopped, preserving the closed save.

## Same-save recovery and opt-out

Native Mac run `expedition-survival.G8LZQt` recorded an ordinary owner death followed by Respawn in the same world. The controller continued with recovery provisioning. A later run reopened that recovery save and tried a different route. These receipts cover the recovery path separately from the matched timing trials.

Mac run `expedition-survival.uBnalB` reopened the closed dugout save on `3600b985`. The verifier checked the original owner's exact inventory and living Mushroom before the controller enabled the native reflexes. The bridge then observed food at 17 and the original beef in slot 3. The player continued the portal-scout task, but native defense interrupted the final floor cut, which stopped this canary. The next retry keeps defense enabled and resumes that work from verified dry footing.

Mac run `expedition-survival.HF47MO` reopened the later 2.7 HP save on `5ff89b3c` and verified the same owner, inventory and original Mushroom before resuming hostile mob ticks. The skeleton killed the player once live play started. The client used native Respawn and the controller reattached to the same run. The player slept, made replacement tools and fed the original Mushroom twice, raising his health from 5 to 7. When the dropped gear could no longer be verified, the controller started a field camp in the same world. See `feature-evidence/issue185/bedrock-dedicated-controls-18ec62dd/mac-startup-native-respawn.HF47MO.json`.

The Mac-hosted Windows adviser retries model timeouts after 45 seconds. The longer cooldown still applies to capacity errors. Rules continues to drive the current save between available replies.

Create `fleet-rules-only` in a Hybrid run’s report folder to switch the current world to Rules at a safe boundary. Remove the marker to resume advice. Set a lane’s `fleet_campaign_rollout` entry to `enabled: false` in the pool configuration to start future jobs in Rules. The coach test verifies that advice in flight expires when the operator switches modes. See [Testing](TESTING.md).


## Bedrock qualification and fallback

The native pair on the Windows-hosted LAN route observed both player identities, input modes, health, food, inventory and nearby threats. The dedicated test requires a server-side spawn for both retail clients before it issues isolated movement inputs. Run `supervised-retail-lead-rejoin-20261203T085538359425Z` reached the exact private address, accepted the native trust prompt and returned **Multiplayer Connection Failed (Door)** before a Windows spawn. The dedicated server shut down cleanly. Evidence is in `feature-evidence/issue185/supervised-retail-lead-rejoin-20261203T085538359425Z/windows/0017.jpg` and its `bds.log`.

Windows and Switch retain the verified Windows-hosted LAN pair and their scripted native checks. Windows and Switch retail QA owns qualifying the independent action and resulting observation for each client before the fleet may use the Bedrock job driver. The Mac Bedrock and background Bedrock lanes use the scripted workflows in the matrix.

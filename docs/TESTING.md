# Testing

Use automated CLI checks first, then do a short manual pass for visuals, feel, and multiplayer behavior that cannot be proven cheaply from tests.

## Hardening Workflow

For engineering hardening, start with fast tests and only move outward when the behavior needs more Minecraft runtime.

1. Extract pure Java rules for decisions, ordering, cooldowns, clamps, permissions, and save/load adapters.
2. Cover those rules with JVM tests, using parameterized tests for boundary values and gameplay matrices.
3. Add focused GameTests for behavior that needs a registered entity, item interaction, world state, or tick loop.
4. Add local iteration commands only when they remove repeated manual steps.
5. Add logging or opt-in in-game diagnostics for rare state transitions and hard-to-see gameplay decisions.

When auditing a mod, record work as:

- Now: high-value fixes or tests that fit in the current slice.
- Next: follow-up tests, fixtures, or refactors that are clearly useful but not required now.
- Later: broader harnesses, playtest tools, or GameTests that need more setup.

Prefer the narrowest useful command while iterating, then run broader checks before release.

## Automated CLI Checks

### Mushroom expedition travel

Run the focused Java 1.21.11 travel fixture in a real Fabric client:

```shell
./gradlew :mushroom-the-yorkie:runClientGameTest -Pclient_game_tests -Pyorkie_expedition_client
```

The fixture creates a disposable Normal Survival world with a fresh inventory.
It stages a bed, squirrel and portal entrances, then uses the normal Use,
crouch and movement bindings. It opens the adoption guide, calls Mushroom off
a chase and uses a treat to record the first paw. It also equips the vest,
attaches scute plates and places the camp mat. In the End, a staged breath cloud
tests whether Mushroom retreats and keeps shelter while his owner dies and
returns. The owner also dies in the Overworld while Mushroom waits at the
End camp. Each crossing checks the original dog's UUID, ownership and living
arrival. The final fight fixture starts with the crystals cleared, the vanilla
dragon perched at two health, and a nearby sheltered camp. A native sword
strike kills the dragon. The server verifies that vanilla opens the exit and
that the original dog waits at camp. The player recalls Mushroom and they
walk through the exit. Save and reopen verify the dragon victory and the
same dog's armor, camp and training progress. A final Nether crossing checks
that a seated dog stays behind.
Screenshots are under `mods/mushroom-the-yorkie/build/run/clientGameTest/screenshots/`.

Set `MUSHROOM_EXPEDITION_SEATED_BREATH_ONLY=1` to replay the seated dog's
dragon-breath regression. A radius-three cloud lands on Mushroom's seat.
The test verifies the original dog survives and sits clear of the active cloud.

Prefix the Java command with `MUSHROOM_EXPEDITION_SLEEP_OWNERSHIP_ONLY=1` for
the focused wake-up regression. A native bed interaction adopts Mushroom.
The fixture moves him out of loaded chunks and saves and reopens the world.
Another native sleep leaves that same dog alive in his distant chunk. After
a confirmed death, the following sleep creates one replacement in the
default respawn mode.

Prefix the same command with `MUSHROOM_EXPEDITION_UNATTENDED_PORTAL_ONLY=1`
to check Nether portal contact while the owner remains nearby. The original
dog must stay in the Overworld, then cross when the owner walks through.

Prefix it with `MUSHROOM_EXPEDITION_TRAIL_WARNING_ONLY=1` to check the visual
and audio warning in the Java client. The owner walks across a one-block-wide
bridge. The fixture checks for one action-bar warning and one bark while the
original dog waits on the bank. It widens the bridge and verifies that the
same living dog follows. Server samples confirm that he crosses the widened
span without dropping below deck height. The fixture captures the warning and
the reunion.

Prefix the Java command with `MUSHROOM_EXPEDITION_FORTRESS_SCENT_ONLY=1` for
the focused fortress scent check. A seeded Normal Survival Nether supplies a
generated fortress and a prepared roofed approach. The test checks that seated
Mushroom stays quiet, the client sees the scent notice after he starts
following, and the same living dog advances toward the fortress under the roof.

Prefix the Java command with `MUSHROOM_EXPEDITION_PORTAL_ROOM_SCENT_ONLY=1`
to exercise a generated stronghold and its End portal room on the public
`ljeYBC` seed. The fixture checks that the portal room scent stays quiet while
Mushroom is sitting or his owner is far away, the client sees his follow
prompt, and the same living dog reaches the real portal room. It checks for the
arrival message after his owner catches up inside.

For Bedrock, build the add-on and run the expedition fixtures with the official
Bedrock Dedicated Server archive.

```shell
python3 scripts/build-bedrock-addon.py mushroom-the-yorkie
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --verify-expedition-travel --verify-expedition-vest --verify-expedition-camp \
  --verify-expedition-trail --verify-expedition-dragon --verify-expedition-victory
```

The travel fixture stages safe Nether and End crossings and checks the original
dog's identity. It also covers an ordered sit, an unsafe landing, a remote End
arrival and a lead already held by a guest. A second fixture walks a Survival
simulated player through a native Nether portal after checking that contact
alone leaves the same dog with the owner. The vest fixture checks same-tick
owner and guest inputs, damage, repair, plates, removal and saved wear. The camp
fixture exercises native placement, ownership, a safe route around a wall, recall,
and a missing mat. The camp fixture also uses the Field Guide on the original
dog with a Survival owner and guest. It verifies calm practice, recall and an
early owner cue before an encounter with a zombie. The Java fixture checks a
closing creeper, and the rendered Java travel fixture uses the native Use
binding to send the same dog to camp and recall him.

A staged zombie hit checks retreat before a mat is marked
and again when that attacker approaches. A lingering potion thrown in the End
exercises a native cloud and keeps Mushroom clear while the owner is inside it.
A restart checks the same dog's mark and safety hold. The trail fixture
checks a one-wide bridge for an owner and for a guest holding the lead. It also
checks a deep gap beside a solid shoulder. Mushroom resumes walking when the
crossing has safe footing.

The bank fixture also seats Mushroom in a submerged vanilla minecart after
his owner gives a normal sit order. It checks that he drops the sit order in
water, ejects him into the pool using the engine's rider API, and waits for
the same dog to reach his owner on the dry bank at full health.

The travel suite also checks the minecart dismount for a sitting and a
following dog. A guest’s interaction preserves the ride, feeding consumes
one treat, and the owner’s dismount puts the same dog on dry ground
with his original sit or follow order.

The retail minecart fixture starts with a following Mushroom in a vanilla cart.
Use an empty hand on the cart at `TEST CART FOLLOW`. The fixture checks the
original dog on dry ground. Use an empty hand on Mushroom at `TEST SET STAY`,
then use the cart again at `TEST CART EXIT`. `TEST CART PASS` confirms both
dismounts and checks ownership, full health, and the original order at each exit.

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-client-minecart build/playtest-reports/Mushroom-Cart-Orders.mcworld
```

In Blockintosh, close Minecraft and import into the disposable QA profile
before relaunching it. Replacing a world directory while the client was
running retained the previous pack's script modules in the retail replay.

The retail squirrel fixture puts a Squirrel Spawn Egg in the player's hand.
Use it on the grass at `ACORN EGG READY` and watch the squirrel climb, perch
and descend. The fixture blocks all four sides of the trunk after the squirrel
lands and checks that it stays below the obstruction without losing health.
Save and reopen after `ACORN SAVE READY`. `ACORN REOPEN PASS` verifies that
the original squirrel returned with the same health.

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-client-squirrel build/playtest-reports/Mushroom-Squirrel-Tree-QA.mcworld
```

The sitting portal fixture uses a disposable Survival save on the retail client.
Use an empty hand at `TEST PORTAL SIT`, walk into the portal at `TEST PORTAL WALK`,
then save and reopen after `TEST PORTAL STAY`. `TEST PORTAL SAVED` confirms that
the owner is in the Nether and the original Yorkie is the sole owned dog, still
sitting in the Overworld with full health. This passed on Minecraft for Windows
1.26.6501.0 via Blockintosh, using keyboard input and the local Worlds menu.

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-client-sitting-portal build/playtest-reports/Mushroom-Sitting-Portal-QA.mcworld
```

The Dragon fixture watches for a native fireball and its breath cloud, then
tests the original dog walking out on prepared footing. A separate fresh world
stages the final hit by reducing the Dragon's health and clearing its crystals.
That fixture checks that the attack opens the native exit and that the same dog
is alive with its original owner. Use a real client for the exit and save/reopen.

Export the staged victory save with the generated End fountain and prepared
Overworld landing for the official client:

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-expedition-client-exit build/playtest-reports/Mushroom-Expedition-Client-QA.mcworld
```

The export replaces the simulated-player script with the stable client probe.
Import the prepared `.mcworld` through **Play → Worlds →
Import world** in Minecraft for Windows. The probe stages the local player
and records Mushroom's identity before handing off to normal input. Walk into
the portal, jumping over the raised rim and stepping around the center pillar
if needed, then dismiss the credits. Check `EXPEDITION RETURN VERIFIED` in
chat, then save and reopen the same world and check `EXPEDITION REOPEN VERIFIED`.
Both assertions require a living dog with the recorded ID and original owner.

For the official client's solo Camp Mat and recall check, export a separate
disposable world:

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-client-camp build/playtest-reports/Mushroom-Camp-Mat-QA.mcworld
```

Open the local Survival world in the retail client. The fixture provides a
fenced practice area, a tamed Mushroom, the mat and the Field Guide. Use the
held mat on the grass directly in front of you. Once the fixture moves you to
the practice spot and selects the guide, Use it on Mushroom while standing.
Wait for the mat message, then walk toward him to recall him. Repeat the cue
when the fixture places the zombie behind glass. The gate opens after
Mushroom accepts the cue. A native zombie hit on the player provides pressure
while the probe verifies that Mushroom reaches the mat unharmed. Walk to him
again, then save and reopen. The probe checks that the same original dog and the
mat survived. Start from a fresh import for each run. Record the actual client,
pack digest, input method and the camp and reopen results.

For the two-client lead handoff, export a separate disposable world:

```shell
python3 scripts/smoke-mushroom-bedrock.py SERVER.zip ADDON.mcaddon \
  --export-expedition-client-lead build/playtest-reports/Mushroom-Lead-Handoff-QA.mcworld
```

Import it in the host client. The export enables multiplayer and LAN
visibility for this disposable world, with online access for invited players.
Join as a second, non-operator Survival account. The fixture prepares a
harnessed dog and gives each player a lead.
Use the normal controls to attach and release the owner's lead, then let the
guest attach a lead, walk Mushroom, and release it. The world reports
`MUSHROOM_LEAD_HANDOFF_VERIFIED` when the same living dog has completed those
steps with the original owner. Keep the owner connected while the guest leaves
and rejoins to check `MUSHROOM_LEAD_GUEST_REJOIN_VERIFIED`. Save and reopen the
world, then rejoin with both accounts to check `MUSHROOM_LEAD_REOPEN_VERIFIED`.
Record both devices, client
versions and the join route alongside the result. The proof records the guest's
member role and the input modes reported at the lead actions and guest walk.

#### Retail Switch portal checks

Prepare an isolated Bedrock Dedicated Server with the exact add-on and the
Switch account on its allowlist.

```sh
python3 scripts/prepare-switch-expedition-checkpoint.py SERVER.zip ADDON.mcaddon QA_DIR \
  --account GAMERTAG --port QA_PORT --lan --peaceful --portal-course crossing
```

Select the matching LAN world from the retail client's Worlds menu. Walk the
causeway, ignite the staged frame, walk into the portal, and step onto dry
ground on the other side. Use Save & Quit, restart the disposable server, and
rejoin. Keep the HDMI views and controller actions with the BDS log. The
`MUSHROOM_CLIENT_IRON_PORTAL_NETHER_VERIFIED` and
`MUSHROOM_CLIENT_IRON_PORTAL_REOPEN_VERIFIED` rows must agree on the original
dog, owner, and filled bucket. A `MUSHROOM_CLIENT_PORTAL_DRY_PATH_FAILED`
row records a separate failure even if both later reach the Nether.

For casting, create a separate server with `--portal-course casting`. The
player gets one filled bucket, mold material, an iron pickaxe, flint and
steel, a Camp Mat and the Field Guide. Park Mushroom at the marked campsite
on the dry bank before using the lava reservoir. The probe records each of
the ten frame cells after an ordinary bucket interaction while the original
dog remains parked in full health. Contain the water in the mold and stop
using the bucket if the dog leaves camp or takes damage. Reclaim the water
and clear both approaches before lighting. Recall Mushroom before entering
the portal. Record this test separately from the staged-frame crossing.

### Java dragon QA

The dragon lane runs Java benchmarks on Mac and bare-metal Linux. Windows
Java is available on demand for Windows-specific tests. Benchmarks and
structural experiments claim the reserved slots first. Remaining capacity
runs fresh Rules campaigns from the explicit production pins, preserving
their reports for failure discovery. The release gate owns pin changes.

Linux scores use a separate platform baseline. Run it with
`bench.py run --host linux --revision <production-SHA> --baseline`.
To read it alongside a Linux candidate result from the same suite, use
`bench.py report baseline-linux-<production-SHA> linux-<candidate-SHA>`.
In the knowledge store, `kb.py categories --source bench-linux` reports
Linux benchmark failures.

For a Java benchmark with a native verifier, declare its `game.log` marker in
`native_markers` and require the corresponding `Benchmark native |` line in
`log_markers`. The scorer copies that line from `game.log` after the launcher
reports a native game test pass with exit code zero. The benchmark also requires
the configured terminal status and every declared `log_markers` line.

The fast loop records evidence automatically. Sol picks the next structural
bet or eligible failure category from the knowledge brief and verifies it
through the gate. The plateau detector starts the convergence review.
Astra handles fleet and operations triage. Switch, Bedrock and Multiverse
continue through their own supervisors, capacity and issue owners.

### Mushroom fresh-world Survival adoption

Build [mc-agent-mcp at 3cf75f3](https://github.com/ArchitektSpeer/mc-agent-mcp/tree/3cf75f33ee93b7e999f16dc320ef09f85c2f0de2)
with Java 21 and `./gradlew build -Ploom_version=1.17.21`. Pass the resulting
`build/devlibs/mc-agent-mcp-0.2.1-dev.jar` to the runner from the repository
root. The runner requires Java 21 and Node 22 or later.

```shell
MUSHROOM_EXPEDITION_SEED=1 MUSHROOM_EXPEDITION_SPAWN_RADIUS=0 \
  sh scripts/run-mushroom-java-survival.sh /path/to/mc-agent-mcp-0.2.1-dev.jar
```

The runner prints a new directory under `build/playtest-reports/` containing
the action trace, client and controller logs, and screenshots. Follow
`tail -f "$RUN_DIRECTORY/playtest.log"` for the current objective, status,
observations that changed the plan, and actions such as crafting. With Jev
enabled, the log also names its selected action or the local fallback.
The native game log records the damage source, health, and position when
the original companion is hurt during a fresh or recovered expedition.

The client starts in a fresh Normal Survival world with an empty inventory and
commands disabled. If wood drops through the canopy,
the pilot centers over an observed dry landing before breaking its support
and checks that the player actually landed. It permits a four-block drop
only with at least 18 health. The player gathers wood, crafts a wooden
pickaxe, sword, and shovel, packs the crafting table, and looks for a bed
behind a door and under a roof. It
walks through the door and closes it before sleeping. If it cannot find a
reachable sheltered bed, it crafts a bed once it has collected matching wool.
When food runs low, it can route toward nearby pigs or cows while scouting for
wool. The scout can dye mixed wool when it has enough materials and takes a dry
retreat from nearby danger. If it falls into water, it swims up for air and
looks for a supported bank with a dry route inland. If it is stranded on a
shoreline shelf, it enters the water again only after finding a route to a
walkable bank. It verifies grounded footing before scouting again. When
scouting repeatedly returns to the same tiles,
it interrupts the chase and retraces grounded observations. If a ledge blocks
the return, it can cut a supported one-block foothold away from fluids and
falling blocks before looking for a different sheep. It uses remaining daylight
to gather reachable supplies close to the bed, replenish food and timber, and cook
when it has a furnace and enough
mutton to keep a meal for the dog. It then sleeps at normal sunset and
feeds the adopted dog. The
controller uses a local view of the loaded world and checks the actual crosshair
before attacking or feeding. The integrated server verifies the next morning,
one living owned Mushroom, and the Field Guide in the player's inventory.
Allow roughly one full Minecraft day for setup. The game test captures the final
view or, on controller failure, the view at failure. After a pass it saves and
reopens the world to check that the same living dog still belongs to the
original player. Use the seed and spawn-radius settings above to replay
the starting area, including the possible canopy spawn.

The default policy uses local rules. Set `MUSHROOM_EXPEDITION_POLICY=jev` to
let TypeSafe Jev choose dry scouting routes and how to proceed when the player
is missing stone or finds a blocked quarry exit. The timber and wool scouts
offer a route choice after twelve dry walks without a target and share one
request allowance. The runner
uses `OPENROUTER_API_KEY` or the Mac Keychain entry `mushroom-qa-openrouter`.
Each run reserves at most 76 requests, including after controller reattachment.
It logs the choices, latency and reported input cost in `actions.jsonl`.
The controller has a local fallback.
The ordinary Survival actions and assertions are identical in both modes.
For concurrent comparisons, use separate worktrees and set
`MUSHROOM_EXPEDITION_BRIDGE_PORT` to a different unused loopback port in each
run. Both clients can use the same bridge JAR. The runner writes each client's
bridge configuration after Loom clears its disposable run directory.
Leave the test windows unminimized. The disposable Java client caps rendering
at 30 FPS and skips Minecraft's long-idle frame cap so unattended runs can
advance at normal speed. Check observed game ticks before adding more clients.

For a tick-rate experiment, set `MUSHROOM_EXPEDITION_TICK_RATE` to an integer
from 1 to 1000 TPS. The default is 20. The integrated server applies the
setting after the starting save is verified and records `Tick rate | <n>` in
`playtest.log`. Measure elapsed time for a fixed game-tick window to verify
the achieved cadence. The client and server synchronize during GameTest, and
native controls still run through the client.

After a respawn, the controller can take a direct daylight recovery route
when it can see both the dropped shield and Field Guide near the recorded
death site. It verifies the recovered shield in the offhand. Before looking
for iron again, it replaces a missing stone pickaxe or furnace using earned
materials and a crafting table it places within reach. Near camp, it can pack
a portable table and sticks for a spare pickaxe. A player with a usable pick
keeps scouting if carrying materials for a spare is impractical. When a
replacement is necessary and the field kit is incomplete, it can return with
Mushroom and use the established camp table. During daylight foraging, repeated
walks around a small shore can trigger a swim toward an observed food source
once the pilot sees a dry bank with a route inland. It checks on Mushroom
again after crossing and gives him time to catch up when the bank is safe.
After the first camp meal, the player can practice stay and recall when there
is dry ground within interaction range. If Mushroom stays out of reach, the
player can walk a short dry route around camp to approach him. When his paws
overlap a ledge, the player looks for a nearby place where he can follow onto
solid footing before asking him to stay. The player checks the real crosshair
from the recall stance. The native verifier watches the original Mushroom
settle after the sit order, stay while the owner steps away, and walk back to
the waiting owner after the second empty-hand interaction.

For Survival routing decisions, use daylight for a sheltered bed, cooked
food, and a way back to camp. Put a solid barrier between the player and
ranged mobs. Light enclosed routes and keep the return path out of a quarry.
Fit the tool to the block and keep a stone-or-better pickaxe for iron ore.
Use the earliest iron toward a shield when working around skeletons. Once in
the End, establish Mushroom's camp and a safe return route before attacking
the crystals. These are priorities for the pilot. The stage results
indicate which actions the controller actually exercised.

[First-night and shelter guide](https://www.minecraft.net/en-us/article/how-survive-your-first-night-minecraft)
· [Shovel](https://www.minecraft.net/en-us/article/taking-inventory-shovel)
· [Exploring with a shield and supplies](https://www.minecraft.net/en-us/article/exploring-minecraft)
· [Ender Dragon](https://www.minecraft.net/en-us/article/ender-dragon)

#### Layered campaign comparison

Use `MUSHROOM_EXPEDITION_POLICY=hybrid` on a Mac expedition with
`MUSHROOM_EXPEDITION_CHECKPOINTS=1`. Rules owns native input and safety.
Jev can choose short tactics. At portal departure or after repeated
detours and night waits, Terra can read the first-person frame, current
inventory, original companion status and recent trace to select a new
objective. Luna is the provider fallback. Advice runs asynchronously,
is bounded to three requests per report, and is checked against fresh
native observations before it affects gameplay.

The coach can prioritize a field bed, food, lava or ruined portals.
Changing the immediate objective can affect the open world. Engine changes
go through the existing Sol candidate, regression and native verification
workflow on a copied save. Two unsuccessful field-bed detours preserve a
handoff with concrete outcomes. The live run log shows the decision, and
`campaign-coach-decisions.jsonl` records provider, image receipt, model
usage, latency and the observed outcome.

For a matched pool comparison, put the candidate ZIP and an independently
verified filled-bucket checkpoint in
`MushroomQA/mac-runtime/campaign-comparisons/<revision>/`. Set
`mac_campaign_comparison` in the pool config with the candidate short
`revision` and the `checkpoint` directory name. The scheduler uses normal
Mac admission and gives Hybrid, Rules and Jev independent copies of the
same world, one comparison attempt at a time. The regular campaign
build selection stays independent. Use the traces to compare nights spent
waiting, time to a verified portal and same-dog return, companion care,
and model usage. The run report names the exact starting save and policy.
Read both active and completed trials with
`python3 tools/mushroom-pool/campaign_comparison.py`.

The fleet pilot uses policy `fleet-hybrid`. Rules keep input ownership at
Survival task boundaries. The pilot can verify food acquired or hunger
restored. The player can bank spare supplies at camp while carrying a
working tool and food. At a reachable workbench, the driver can make a
chest from carried planks when the camp needs storage. It records
acceptance and outcome under the same decision ID in
`expedition-review-decisions.jsonl`. During the portal search, a route
suggestion counts as accepted when the search priority changes. The route
outcome requires an observed usable frame or casting site. A missed
feeding triggers a regroup with the original dog in the current world.
At a safe job boundary, the fleet adviser can choose a reunion or feeding.
The driver uses the checkpoint's dog UUID and observes whether that living
dog came within reach or accepted a meal. Another nearby dog earns no credit.
Regrouping requires the matching bed, an observed shelter or reachable
workbench, and the original dog within reach. The food adviser can act
between safe wool-scouting steps before the player earns a bed.
During an early expedition night watch, the adviser can request a torch
if the player is in a closed shelter with usable supplies. Rules place
the torch and read back the world block before recording success.

Create `fleet-rules-only` in the report directory to resume Rules at the
next task boundary in the same world. Pending advice expires and Rules
restore their route priority. Remove the marker to resume live advice.

The Mac scheduler accepts a list of comparison cases. Each case shares a
candidate `revision` and a `policies` list of `fleet-hybrid` and `rules`.
Use a known `checkpoint` on a restored case and a signed integer `seed`
on a fresh case. To run a matched control alongside an ongoing campaign,
set `allow_overlap` on the case. The first client must be ready and the
control still goes through the normal capacity checks. The comparison reader
reports whether the native start matched, the median and 95th percentile
for observation and between-walk delays, and the recorded task handoffs.
The gap measurement uses consecutive successful walks separated only by
observations and aiming. Native respawn messages and controller
reattachments are counted separately.
A separate recovery canary can set `resume_recovery` on a copy of the
closed world saved during a respawn. Its manifest includes the recorded
death site and actual remaining inventory. The original save and matched
comparison cases stay available.

For a Windows fleet canary, set `windows_fleet_canary` to the full
`revision`, archive `sha256`, and `seed`. Stage the checksummed archive in
the worker's `native-canaries` directory. The supervisor admits one
disposable client through the normal Windows capacity checks. Local Rules
continue while the Mac adviser reads the expiring task request through the
existing QA SSH connection. It returns an allowed task to the same report
and controller owner. Windows does not need the Mac provider credentials. To
test advice later in a campaign, include the saved `checkpoint` name and
original `dog` UUID. The scheduler verifies the seed, dog and retained
portal kit before launching a separate copy.

After a lane passes its native comparison, record the qualified build in
`fleet_campaign_rollout` in the pool config. Set the lane's `enabled` flag
and `revision` to the exact Mac archive revision or the full Windows
revision. Windows also needs the verified archive `sha256` and the
advice broker. The default applies to new regular Survival campaigns on
that build. Publishing another archive leaves the rollout pinned to its
selected build. Disable the lane to select Rules for new campaigns.
See the [Hybrid QA rollout matrix](HYBRID_QA_ROLLOUT.md) for qualified
clients, input paths and the current follow-up gates.
Explicit comparison runs and staged fixtures retain their own policies.


A disposable Bedrock Survival server can record the same food outcome from
the Switch Survival probe. Pass two distinct `--account` values to
`scripts/prepare-switch-survival.py` to admit two independently controlled
retail clients to one test world. With one account the server admits one
player. The probe reports hunger, inventory, threats and companion
ownership for each player. Use the controller lease's player ID and the
task's before and after ticks when reading the BDS log with
`expedition-bedrock-observation.mjs`. The reader declines stale samples and
checks inventory for the player assigned to the task. Only disposable QA
worlds install this read-only probe.

The exported lead fixture uses the same read-only observer. For a new
control check independent of any lead or companion progress, export a
fresh world with `--export-expedition-client-controls`. On the retail
host, enable the content log before opening the disposable fixture and
collect its log for this run. Sampling starts after both registered
players reach the staged Survival area.

For a paired control check, capture an input window for each retail
client. Move one player at a time while the other stands still. Keep the
native captures or input receipts with the server log. Pass
`expedition-bedrock-observation.mjs SERVER_LOG --paired INPUT_WINDOWS_JSON`
an array of two records with `playerId`, `inputPath`, `startTick` and
`endTick`. Include `task: "gather-food"` for a turn that must also verify a
food gain. The verifier requires distinct input paths, disjoint turns and
fresh observations of both players throughout each turn. It checks the
idle player's furthest movement, including motion that ends back at the
starting position. Include `expectedInputMode` such as `Gamepad` or
`KeyboardAndMouse` to check the native mode reported for that turn. Record
both client builds with the result.

In a dedicated server, allow-list the two QA accounts and give both the
member role in Survival. The controls fixture gives each player a separate
food pickup and stages an immobilized husk across the deck. Use
`task: "gather-food"` and `expectedThreat: "minecraft:husk"` on both turns
to require a food gain on the moving client and a visible hostile sample
from each client.


Write `coach.txt` inside the printed report directory to send one short gameplay
instruction to the next Jev decision. The note is read again for every call
and is recorded in the action trace. The client stays in the same world.
Set `MUSHROOM_EXPEDITION_LIVE=1` to keep a failed controller's world open for
inspection. If the controller has tried its quarry exit options and waits for
coaching, replacing the note resumes its recovery attempt in the same world.
The standard QA invocation still exits after a controller failure.

Full expedition runs with campaign checkpoints use same-world respawn
by default on Mac and Windows, including restored runs. Checkpoint drills
can still exercise rewinds. Live inspection mode also uses same-world
respawn. When the owner dies, the runner records the death location and
screen, then uses Minecraft's Respawn button in the same save. If the
controller stopped and has a saved phase, the runner reattaches it once for
that death. The controller can follow a dry route to the recorded location
and recover the dropped guide and gear. When respawn is far away, it makes
a wooden sword if needed and earns food for the player and Mushroom along
the way. The last portion stays reserved for Mushroom. The controller
retains the original gear location if the player dies again during recovery.
If the guide is missing, it verifies the saved companion's UUID and confirms
that the recovered stone kit is in the player's inventory before continuing.
The trace records the deaths, provisioning, and gear reacquisition.

If a live controller has exited and its status is `held`, restart the external
controller from its last saved phase with the same client still open. Use the
same stage and policy and point to that run's status file. The client connection
and owner must match the recorded checkpoint. The replacement controller
takes ownership of the run so the original launcher cannot mark it failed.
The live verifier freezes world ticks while the controller is held and
resumes them before the replacement controller starts issuing gameplay input.
A player with the earned starter
tools can resume searching for food and wool before a camp has been built.
An interrupted iron quarry retains its grounded steps. The resumed controller
can continue from the verified landing or use the recorded route to climb out.
If water blocks the next stair, the controller can cut one level turn when
the observed floor also permits a dry descent beyond it. The turn becomes
part of the return route. It checks for water beyond a downhill landing and
swims to verified dry footing after a fall. If the recorded stairs are
disconnected, it looks for a dry route to open ground at the entrance height.
When an old exit has missing support, the player can place carried blocks from
an observed dry ledge. If Mushroom occupies the build space, the player can
choose a neighboring foothold. A quarry that ends
without enough ore records its entrance and the observed blocks at the last
landing. If the same footing remains after reattachment, the controller
scouts another opening. On the surface it offers Mushroom an earned portion
if his first meal is still pending. A decision to return after a meal
survives a handoff and takes priority over mining until both the player and
the original living dog reach the bed. For a long return near nightfall, the
player looks for shelter and can sleep until daylight in a carried bed. If the
terrain shows a covered quarry landing a few steps lower, the player can
follow a verified dry staircase down to it. If the pair gets separated, the
player checks for the original dog at longer range and
regroups before continuing to wait or travel. When the quarry opens into a
cavern below the visible dog, the controller checks for an ascent before
walking farther downhill. If the owner's route leaves Mushroom on the same
footing, the return planner keeps its next route within reach until Mushroom
moves. If mobs repeatedly interrupt the
approach at night while Mushroom is visible and healthy, the player seeks a
bed or cover and resumes at daylight. The wait ends early if the dog catches
up, is injured, or goes out of sight. A player in water swims to a verified dry
bank before waiting or attempting the overland reunion. When the dry route
ends on a ledge in daylight, the player can swim toward Mushroom if the local
survey shows a bank with a walking route and no nearby mobs are threatening the
player. A wounded player first checks for a supported retreat away from nearby
melee pursuers. Against an archer, it can keep an equipped shield facing
the shot while stepping sideways or backward into verified adjacent cover.
At critical health, it can dig and cap a shallow shelter
when the observed terrain has solid walls, a floor and a climbable exit. The
controller checks the landing at each level and waits for daylight and a clear
approach before reopening the exit.
The first mined iron goes back to the camp bed before smelting. Both trips
can retrace grounded positions recorded on the outbound path. The iron trip
uses positions from before the first ore pickup. The trace records the
original dog, the player's position at the bed, and any raw iron brought back.
If that ore came from a quarry, the controller remembers the observed
approach and its supported stairs. With an equipped shield and a meal
reserved for Mushroom, it tries that route before opening a new quarry.
It verifies the route on foot and resumes scouting if the entrance or
stairs can no longer be reached.
When a nearby raw iron drop is blocked by stone, the controller checks for a
supported, dry opening before making room to collect it. A successful pickup
requires an increase in the player's raw iron inventory.
If a stair support blocks the view of ore directly below it, the player aims
at the exposed side and checks the crosshair before swinging. If the crosshair
lands on a different reachable ore block, the player can mine that block when
the local survey confirms it is clear of hazards and does not support the stairs.
After a meal when it is safe to keep mining, the player checks and retraces the
existing quarry stairs before extending them. A return to camp takes priority
when Mushroom or the player needs more care. The player waits briefly on a
safe landing when Mushroom is nearby and can still walk into feeding reach.
If a routine search finds no food after Mushroom has already eaten, the player
can retry after 600 ticks while the same full-health dog is close on dry ground.
The controller keeps the quarry route while the player gathers more food.
The care checkpoint keeps the walked route from camp through the quarry entrance.
After climbing out, the
player can follow those surface waypoints home without retracing the later
underground detour. If Mushroom is nearby, has six health or less, and
there is no food to give him, the pair can leave the overnight stop early.
The player checks dry footing, their own health, and nearby hostiles before
continuing toward camp and food.
If the pair separates near camp, the return checks Mushroom's position after
short steps through the rest of the approach, including after he catches up.
On safe dry ground the player waits longer if Mushroom is visibly getting
closer, so small climbs do not send the pair back down to regroup.

```shell
MUSHROOM_EXPEDITION_STATUS="$RUN_DIRECTORY/status" MUSHROOM_EXPEDITION_RESUME=1 \
  MUSHROOM_EXPEDITION_LIVE=1 MUSHROOM_EXPEDITION_STAGE=iron MUSHROOM_EXPEDITION_POLICY=jev \
  node tools/playtest-harness/src/expedition-supplies.mjs >> "$RUN_DIRECTORY/actions.jsonl"
```

Set `MUSHROOM_EXPEDITION_CHECKPOINTS=1` on the Java launcher to capture
recoverable Overworld checkpoints. The controller requests one at entry and
roughly every 15 minutes during the stone and iron phases. It requests a new
checkpoint after bringing the first ore to camp, after obtaining the iron
pickaxe, and before departing for the Nether with Mushroom equipped and the
camp mat packed. The integrated server saves only when the owner and the
original Mushroom are together and safe. On companion loss, a terminal
player death, or a recognized gameplay stall, the launcher archives the
failed attempt and reopens a copy of the newest usable checkpoint. Live
campaigns can still recover player deaths through normal respawn in the same
world. The native
check verifies the same owner, living dog, inventory, and phase before play
continues. After two losses from the same point, the runner can use an older
checkpoint. On repeated player deaths or stalls the runner stops at the latest
checkpoint and reports the failure for review. The trace marks restored
attempts as assisted.
The Java client also captures the current view at select milestones in the
run's `progress-screenshots` directory.

On Windows, start the same campaign with
`powershell.exe -ExecutionPolicy RemoteSigned -File scripts/run-mushroom-java-survival.ps1 -BridgeJar PATH_TO_MC_AGENT_JAR`.
Set the same checkpoint, stage, seed, and optional restore-manifest environment
variables. Both launchers use the same recovery supervisor. Each Windows
attempt keeps its native exit codes and closed failed save in its own report.

A closed test world can be continued at the iron phase with
`MUSHROOM_EXPEDITION_RESTORE_MANIFEST`. When the native client exits after a
failure, the launcher preserves the generated world in the report's
`saved-world` directory if it exists. Keep the closed save under
`build/playtest-reports`. Make a JSON manifest containing the absolute
`source` directory, the `seed` as a decimal string, the `owner` and `dog` UUIDs, and a `camp`
object with the `bed` and `table` block coordinates. Start the ordinary
runner with the manifest path and the `iron`, `nether`, `nether-powder`,
`stronghold`, or `expedition` stage. The client opens a copy and verifies
the world, owner, camp, earned stone kit and original living dog before
handing control back at the iron phase. The
trace records the recovery as assisted. An archive taken inside a quarry can
include `ironProgress` with the recorded `quarry`, `quarryLanding`, and
`lastDogMealAt` so the controller can resume the stairs. If the saved player
has already climbed out, set `reenterQuarry: true` to reopen the recorded
stairs. The player replaces a worn stone pick from carried supplies on the
surface and keeps the excavation open. For a save taken
during a care return after feeding, use `ironProgress` with
`returningAfterCare: true`, `lastDogMealAt`, and `careReturnTrail` containing
the grounded positions observed before the archive. The copied save finishes
the care return before looking for ore. During the iron hunt,
the controller pauses to regroup with the dog when care is due and checks
that they stay together while looking for food nearby. If the dog gets
separated by terrain, it can retrace dry footing from their last same-level
contact. When the original dog is just below a safe shelf, the controller
checks the landing and can step down to the dog's level before foraging.
The player pursues food in short movements and checks the original dog's
distance and height before continuing an approach or striking.
When livestock is below the player, the controller follows surveyed dry
footing down the slope before it attempts a direct chase.
After a surface meal away from the quarry, the return trail can include the
observed walk from the quarry exit to the meal. The surface retreat check
looks for intervening solid rock when a
creeper is well below the player. When a bed is within
reach at night, the controller attempts sleep before sending the player to
search for food in the dark.

Use `MUSHROOM_EXPEDITION_STAGE=reunion` with a restore manifest to replay
an injured dog and separated owner from a copied save. Add a `reunion`
object with the last observed block position as `lastSeen` and the dog's
previous `health`. The controller seeks daylight, earns a meal, and uses
the old sighting to look for Mushroom. The native verifier checks that
the same living dog has recovered health beside the original owner.

To replay a closed save from the wool search, provide its `source`,
`seed`, and `owner` with a `provision` object containing the original
`timberSite` block coordinates. The runner checks the original owner and their
earned tools, then resumes provisioning with the copied world's inventory.
Use the adoption stage for a short replay or the expedition stage to continue.
If the archived player already prepared camp, include a `camp` object with
the placed `bed` and `table` coordinates. The verifier checks both blocks and
the earned stone pickaxe. The controller resumes at bedtime.
This replay also records the save recovery as assisted.
The run report's `source-build.txt` records the Git revision and working
changes to the mod and controller sources used to launch the native client.

The full `expedition` stage ends when the native server verifies the dragon
defeated and the exit open in Normal Survival. It reopens the save in the
End and publishes `winning-world/world` with `winning-world/victory.json`,
including whether it started fresh or resumed a checkpoint. The focused
`end-return` stage still verifies return and reload with the original dog.

Summarize the action logs and the native save/reopen evidence for comparison:

```shell
python3 scripts/summarize-mushroom-expedition.py "$RUN_DIRECTORY" "$OTHER_RUN_DIRECTORY"
```

Add `--compare-policies` to compare fresh Java expedition runs on seeds shared
by rules and Jev at the same source revision. Pass the matched-seed reports and
held-out reports in separate invocations. The comparison counts native victories
with a verified winning save and retains the original-dog return count for
historical reports. The cost per win
includes failed terminal attempts. It stays unset when there are no verified
wins or when billable usage is unknown. Live attempts remain visible without
being counted as finished. The summary counts recorded feeding interactions
where the original dog accepted the item and the player's inventory lost one
portion. Older reports may lack this marker. Controller holds and stops count
the respective results in the playtest log. When a run is stopped to replace
its build, record the reason in `retired-for-build` before shutting down the client. The report
retains its usage and excludes it from the matched comparison.

When an experiment's controller exits with a failure and the test keeps
the world open for investigation, copy the report before reattaching. In
the copy, save the final `Run held.` reason in
`archived-controller-failure.txt`. The comparison counts that attempt as a
failure only when the copy still says `held` and its final narration agrees
with the recorded reason. The live report can continue as an assisted replay.

The same command accepts a Bedrock `--play-seconds` log. It reports elapsed
time, completed cases, input recovery, and the add-on and fixture checksums.
A Bedrock soak passes only after the logged duration meets the requested
duration and the fixture emits its final pass marker.

The controller marks manual reattachments as assisted when they begin. The
original launcher can retry automatically after a native respawn. Older
reattachment logs without that distinction are treated as assisted. Charge
reported inference spend from failed benchmark attempts to the policy that
made them.

Apply the companion patch to the isolated bridge checkout before rebuilding the
JAR. It exposes the original dog's stable identity and hurt animation alongside
the client-observed health. The controller can interrupt work for nearby danger,
and the native game test fails if that dog dies. For a smoother spectator camera,
also apply the camera patch.

```shell
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-companion.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-smooth-camera.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-dragon-combat.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-companion-sleep.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-combat-response.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-interaction-aim.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-hazard-reflex.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-combat-pressure.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-air-ascent.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-target-reach.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-ranged-commitment.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-water-landing.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-pressure-escape.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-quiet-cover.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-water-sidestep.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-sheep-color.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-neutral-enderman.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-sprint-footing.patch"
git -C "$BRIDGE_CHECKOUT" apply --unidiff-zero "$PWD/tools/playtest-harness/patches/mc-agent-mcp-block-survey-chunks.patch"
```

The block survey reports missing client chunk columns in `stats.unloadedChunks`.
Loaded sections that contain only air still count in `stats.emptySectionsSkipped`.
To verify the distinction, call `get_blocks` with a box that crosses the
client's render boundary. Compare it with the same box after approaching far
enough for the neighboring chunk to load. Confirm the known blocks in the
loaded half appear in both responses and that a loaded air-only section does
not increase the unloaded count.

When a patch changes, build the development JAR with
`./gradlew jar -Ploom_version=1.17.21` after applying the stack (the pinned
Loom 1.18.4 needs Java 25). Record the Git tree ID of `tools/playtest-harness/patches`
as `patch_tree` and the JAR's SHA-256 as `jar_sha256` in
`tools/playtest-harness/bridge.json`. Use the patch tree from the same revision
as the build. Stage `mc-agent-mcp-<sha256>.jar` under `mac-runtime/staged` on the
Mac and `bench/bin` on Linux. The ship loop checks the tree and artifact and
runs each host's native smoke before promotion. An ordinary release keeps
that host's current bridge.

The combat-response patch advances camera turns on the client tick. An assisted
driver can arm `cover_retreat` with `pos` and `exposureTicks` before a short
peek. Use a dry, same-height waypoint that the player can walk to and that
breaks the enemy's line of sight. An incoming blaze fireball, a drop in health,
fire, or exposure expiry hands movement to the client before the next driver
command. A read-only call reports the trigger and whether the player reached
cover. A `stop` cancels the guard. Run the assisted client with
`MUSHROOM_EXPEDITION_SPECTATE=1` to service live screenshot requests every tick.

The hazard patch uses the existing `escapeFluids` switch. Below 200 air with
eyes underwater, the client holds jump until it can breathe. In lava it
jumps for adjacent footing, and in fire it steps toward adjacent water or
out of the flames when it can find a safe step. This movement has priority
over Rules and Avatar input until the immediate danger clears. The watcher
keeps its polling fallback for older bridges.

Java QA chat is on by default for staged starts, benchmarks, both gate arms,
Dojo drills and creative scenarios. Press T to review the avatar's quips,
Mushroom's reactions and occasional Rules, adviser and watchdog updates.
Ordinary narration runs about every 42 seconds, with a faster cooldown for
reactions and achievements. The same narration appears in Multiverse, and
the Dojo uses it to caption replays. Set `MUSHROOM_EXPEDITION_CHAT_DEBUG=0`
for a quiet local run. Standalone launchers can opt into generated quips by
setting `MUSHROOM_EXPEDITION_NARRATOR_MODEL` to an OpenRouter model and
providing `OPENROUTER_API_KEY` in the environment. Only a compact gameplay cue
is sent to the model, and curated lines are available whenever it is offline.

The Java launcher enables the camera candidate in this source revision.
Absolute controller looks use intermediate angles up to 35° apart. The last
bridge patch eases targeted looks and turns before mining, attacking, or
interacting with a block. The controller requests `fastAim` when defending
Mushroom, on fire, or facing an immediate threat. Set
`MUSHROOM_EXPEDITION_SMOOTH_LOOK=0` for a paired control with the same bridge JAR.

Idle hands observes native movement and productive actions. After roughly four
safe game seconds of stillness, the controller can offer a short job during
a wait or at an objective boundary. Fresh watcher and noticer findings inform
job choice. Waiting for a read-only adviser can yield a stationary look, with
native input stopped when the reply arrives. Bedtime and companion waits
have shorter movement limits. Sleeping, danger, and nighttime leave control
with the current task.

Furnace batches use the same controller with a native finish tick and a
small leash. The runner closes the menu while it works, reopens the same
furnace, and verifies the output. `actions.jsonl` records idle jobs and
confirmed pickups. Set `MUSHROOM_EXPEDITION_IDLE_WORK=0` for a paired control.

Production Java results record a play score out of 100 beside the native pass
rate. A completed objective earns 100 before the idle deduction. After three
seconds of stillness, each additional native second costs one point, up to
30 per trial. Sleep and productive actions break the idle stretch. Older
results without usable native observations leave the adjusted score unmeasured.

Java Survival policies can use the same architect at camp. After the stone
kit, a flat campsite can become a starter house around its original bed.
The architect chooses from surveyed entrances and available palettes. The
controller verifies the exposed floor, walls, roof, bed, door traversal, and
interior light source in `house-build.json`. Existing shelters keep the
architect’s decoration path. `home-architect-condition.json` records the
native policy setting, and the candidate benchmark receipt identifies the
feature. Set `MUSHROOM_EXPEDITION_HOME_DESIGN=0` to disable it for a diagnostic.

An assisted campaign with an independent watchdog can read
`campaign-priority.txt` in its report directory. The watchdog reads edits
while the game is running and uses the priority when it ranks the tasks the
driver supports.

To test the retreat against an incoming projectile, run the assisted stage with
a disposable archived save manifest and set these alongside the usual runner
variables:

```shell
export MUSHROOM_EXPEDITION_CONTROL_PROBE=1
export MUSHROOM_EXPEDITION_ASSISTED_DRIVER="$PWD/tools/playtest-harness/src/expedition-control-probe.mjs"
```

The opt-in fixture builds a small test area around the restored player and
launches one native blaze fireball. The driver arms cover and then only observes.
The test requires the client to start retreating on the projectile, reach
cover without damage, and finish wide camera turns within the timing budget.
Read the turn durations and tick-by-tick retreat samples in the report's
`controls-probe-result.json`.

For an uninterrupted assisted campaign, set
`MUSHROOM_EXPEDITION_ASSISTED_CONTINUOUS=1`. The runner keeps the same client
and world open if the driver exits and starts a driver that observes the
current state, with capped backoff after repeated exits. Survival deaths use
Minecraft's Respawn screen and the same save. They do not close the client or
rewind the world. Creating `assisted-stop-request` in the report directory
requests a normal Save & Quit. The finite duration remains available for
one-shot fixtures.

An assisted restore manifest can set `continuation.companion_optional` to
`true` when the campaign can continue after loss or separation. This retains
the world, owner, and saved inventory verification. Continuous restores allow
increased item wear during startup while requiring the same items, counts,
slots, and other components. Fixtures that require the original living
companion use the default expectation.

To exercise continuous play on a disposable archive containing the original
companion, use the assisted stage with these settings:

```shell
export MUSHROOM_EXPEDITION_ASSISTED_CONTINUOUS=1
export MUSHROOM_EXPEDITION_CONTINUITY_PROBE=1
export MUSHROOM_EXPEDITION_ASSISTED_DRIVER="$PWD/tools/playtest-harness/src/expedition-continuity-probe.mjs"
```

The probe restarts the driver in place, triggers native deaths for the owner
and dog, and verifies that the respawned owner accepts input. It writes
`continuity-probe-verified.json` and requests a clean stop of the probe copy.

#### Hillside zombie pursuit replay

Use the public `locate-stronghold` archive for seed `2503847965108370924`
with fixture digest `fcd50fd37f51254493ffadaf4fcf5cb3ed5ecb0b879dc426d99bd5f0f82750e8`.
Set `MUSHROOM_EXPEDITION_HILLSIDE_RESCUE=1` in the normal `prepared-stronghold`
launch with the pinned Baritone walker. The client test verifies the original
Mushroom and dirt step before staging the owner, dog, and a mobile zombie on
the disposable copy. Mushroom holds the ledge during setup. Once the server
observes the zombie targeting and advancing toward him, the fixture releases
Mushroom and the normal controller. The fixture sets the zombie's retaliation
target before leaving pursuit and damage to native game behavior.

Run `node tools/playtest-harness/src/expedition-hillside-rescue.mjs "$REPORT"`
to check the same pursuer, timely travel stop, above-step landed strike, and
arrival at the stronghold with the original dog. The detector tests include
the recorded late-stop fault. A stage finish without the witnessed pursuit
is inconclusive for the rescue.

#### Mushroom Survival pilot replay

Run the pilot in the official Java client from an archived disposable Overworld
with the original Mushroom. Copy the closed archive under
`MUSHROOM_EXPEDITION_REPORT_ROOT` and point its restore manifest at that copy.
Use the regular loopback Survival bridge and assisted launcher:

```shell
export MUSHROOM_EXPEDITION_STAGE=assisted
export MUSHROOM_EXPEDITION_SURVIVAL_PILOT=1
export MUSHROOM_EXPEDITION_SPECTATE=1
export MUSHROOM_EXPEDITION_ASSISTED_SECONDS=600
export MUSHROOM_EXPEDITION_ASSISTED_DRIVER="$PWD/tools/playtest-harness/src/expedition-survival-pilot.mjs"
sh scripts/run-mushroom-java-survival.sh "$BRIDGE_JAR"
```

The fixture stages the missing footing, obstructed exit, food, and threat in the
copied save. Recovery uses native Survival input. Check
`daylight-food-native.json`, `daylight-threat-native.json`,
`survival-takeover-native.json`, and the individual `survival-takeovers/*.json`
receipts. A verified egress includes an observed landing. The replay also
requires an oak door crossed in both directions and a new pickaxe crafted
after Rules takes back control. A cancellation uses the matching
`<incident-id>.cancel` file in the same `survival-takeovers` directory.
A handoff with no supported safe route records the missing operation and
opens a harness repair with a disposable replay.

Set `MUSHROOM_PILOT_CASE=house` to exercise the two site-specific builds.
The avatar mines or harvests the materials, smelts sand, crafts the torch and
planks, and verifies the floor, glazing, light, bed, workbench, and exit.
The receipts identify the material gaps and retain each chosen view. The
native screenshots are `progress-screenshots/86-oak-home.png` and
`progress-screenshots/86-spruce-home.png`. To replay a single build, set
`MUSHROOM_PILOT_HOME_SITE` to `oak` or `spruce`.

Set `MUSHROOM_PILOT_CASE=avatar` to generate a line in the managed debug
relay. On reopen, the archived `avatar-personality.json` supplies the previous
character and line. Check `avatar-native-probe.json` and the render thread's
`[CHAT]` lines in `game.log`. `[Avatar]`, `[Design]`, `[Rules]`,
`[Adviser]`, and `[Watchdog]` identify separate event sources.
Set `MUSHROOM_EXPEDITION_AVATAR_CHAT=0` to disable avatar dialogue for the lane.

A Windows mailbox reply has an ID shared with the request. Read
`expedition-review-decisions.jsonl` for the runner's selected, accepted,
attempted, and outcome events. Delivery can end at an unavailable task when
the native state changes before acceptance. The Windows mailbox regression
exercises both this case and an accepted food job with verified state
improvement. On the Windows native launcher, `MUSHROOM_PILOT_CASE=windows-food`
runs the daytime food case through the same mailbox.

The independent `watchExpedition(report, home)` review watches the same run's
observations across dimensions. It gives the existing vision adviser the
player's vitals, inventory, home landmarks, recent movement outcomes and a
native frame. Poor health, a new death, or repeated movement stalls can prompt
a review. The adviser recommends an objective while the driver continues
to play. Drivers may read it with `readExpeditionAdvice`, which discards
expired or mismatched decisions before the driver carries out the objective.

With the dragon patch, a targeted entity query reports the dragon's current
perch state and part positions. A melee action on a part requires that the
native crosshair hit that part and that it be within normal attack reach.
The query also reports the native breath cloud radius. The duel gives the cloud
room to grow when choosing a walk to the perch. Older bridge builds retain the
fixed clearance.

Set `MUSHROOM_EXPEDITION_STAGE=stone` to earn the stone kit. The player can
use the daylight before adoption and finish any remaining work after breakfast. It
scouts for reachable stone, mines cobblestone in view, and returns to the
crafting table. If the surface has no exposed stone, it cuts and retraces a
short staircase with dry footing away from camp. The integrated server also checks the earned stone pickaxe,
the furnace, and the original adopted dog's identity.

Set `MUSHROOM_EXPEDITION_STAGE=iron` to continue from the stone kit. The
controller looks for exposed iron and coal, verifies the actual mining
crosshair, and waits for the native furnace to smelt the ore. It can burn a
plank for the first piece of iron or make charcoal for a larger batch when
coal is scarce. Before the first quarry trip
the controller stocks food and reserves a portion for Mushroom. It returns
to feed the original dog when he is injured or due for a meal, and records the
last verified feeding so the schedule survives reattachment. With Mushroom
nearby in daylight, it also packs one spare bed if it can make one at camp
from carried timber and wool or a few nearby sheep. Before leaving camp or
bringing the first ore home, it can collect two nearby field meals on safe
footing so the player can eat while keeping one for Mushroom. On a Nether
expedition, the player fits any harness or padded vest it can make from
carried materials at camp, then gathers any missing gear before the portal
trip. The server checks the earned iron pickaxe, bucket, shield, and original dog.

The sleep-pose patch reads the same client flag that renders Mushroom curled
up. Before a quarry climb, the controller can approach on checked dry blocks
and use the normal empty-hand wake cue when the original dog is within reach.
Run the focused nighttime check with the updated bridge JAR.

```shell
MUSHROOM_EXPEDITION_STAGE=quarry-wake \
  sh scripts/run-mushroom-java-survival.sh /path/to/mc-agent-mcp-0.2.1-dev.jar
```

The fixture supplies a sheltered staircase and the original, already adopted
dog. It waits for natural night sleep. The native server checks that the same
living dog received the wake cue, remains in follow mode, and climbed to the
entrance with the player.
Set `MUSHROOM_EXPEDITION_QUARRY_WAKE_MID_ASCENT=1` for a longer staircase with
Mushroom initially out of reach. The controller must wake him from a stair
and lead him onto the surface.
The controller packs spare sticks at the timber site if it can keep enough
planks for the bed. A verified camp workbench and spare sticks cover a tool
repair when there is too little carried wood for a portable table. When camp
has no reachable wood for the quarry kit, the controller surveys nearby loaded
terrain for a trunk with enough logs. It can also revisit the timber site it
found during ordinary play and bring the wood back with Mushroom. The
checkpoint keeps the walked route to help the pair retrace it after a restore.

Set `MUSHROOM_EXPEDITION_STAGE=quarry-iron` to replay the iron portion in a
disposable native client. The fixture supplies the stone kit, fuel, timber
and an ore pocket beside a one-block quarry stair. The run digs and descends
the stair, clears any leaf litter that blocks the mining crosshair, collects
and smelts seven raw iron, crafts the iron pickaxe and bucket, equips the
shield in the offhand, and returns to the same seated Mushroom. The server
checks the mined ore, the player's return above the stair, the equipped
shield, and the original dog's owner and sit order. In a longer expedition,
the player can use its first iron for a shield and pack the furnace before
scouting again for the rest of the kit. With enough earned iron for a
pickaxe, it can climb the existing stairs and return to camp with Mushroom
in daylight, smelt the ore, and use the camp workbench before mining again.
Set `MUSHROOM_EXPEDITION_QUARRY_COPPER=1` to put a copper seam across the
opening stair and exercise cutting it with the stone pickaxe.
If a resumed quarry trip needs a replacement pickaxe, the player can use
the earned iron at camp before reopening the staircase.
When the player is safely beside the workbench with the materials on hand
and the original Mushroom is nearby and healthy, the player finishes the
pickaxe before leaving camp again to look for food.
Before leaving for the quarry, the player feeds Mushroom from carried food
when a meal is due and there is a second portion to spare. The pilot can
use rotten flesh for Mushroom and keeps it out of the player's meal choices.
Collecting ore, crafting an upgrade, or reaching a new dry
quarry stair renews the search's stall budget. Retracing known stairs and
companion care alone leave that budget unchanged.

Set `MUSHROOM_EXPEDITION_STAGE=quarry-care` to verify the case where regrouping
takes a player below the entrance again. The controller climbs out, goes back
down to feed the injured Mushroom, retraces the stairs before starting the
camp route, and brings the same dog back to the bed. The integrated server
checks that his meal was consumed and that he recovered health.

### Automatic Java side quests

Each Windows pool worker requests a quest before launching its next disposable
native client. Workers share a queue for the pinned mod and harness revision.
A curated quest stops after five verified passes across the pool, even when its
world seed varies. An in-flight run reserves a pass slot. A curated quest also
leaves rotation after three failed attempts so the pool keeps exploring while
the reports are investigated.

When the curated queue is exhausted or its available slots are in use, the
harness generates a fresh route. It also mixes generated routes into repeat
runs. It chooses a world seed, an offset from spawn, an ordered sequence of
bridges, rises, tunnels and turns, and either a meal or a stay-and-recall
exercise. The official Java client's controller walks the route and interacts
with Mushroom. The integrated server verifies the companion exercise and the
same living dog at each dry checkpoint. The trail uses a disposable course in
the seeded world. The terrain ideas came from Mojang's
[Overworld exploration guide](https://www.minecraft.net/en-us/article/exploring-minecraft)
and [Caves & Cliffs notes](https://feedback.minecraft.net/hc/en-us/articles/4415128577293-Minecraft-Java-Edition-1-18).

The worker records each recipe as `side-quest-scenario.json` in the run report
and the exact starting coordinates and route checkpoints in
`scouted-trail-fixture.json`. To reproduce a generated run, set
`MUSHROOM_EXPEDITION_STAGE=scouted-trail`, its recorded seed as
`MUSHROOM_EXPEDITION_SEED`, and the recorded recipe JSON as
`MUSHROOM_EXPEDITION_TRAIL` before calling the native Survival launcher.

Set `MUSHROOM_EXPEDITION_STAGE=defense` with the same runner for the focused
native companion protection scenario. The disposable world stages an injured
Mushroom next to a spider beyond the player's melee reach and gives the owner
a stone sword. It verifies that the controller interrupts a proposed errand,
approaches and kills the spider in the same interruption, and keeps the
original injured dog alive. Set `MUSHROOM_EXPEDITION_DEFENSE_COVER=1` with
this stage to put tall grass in the strike's sightline. The verifier requires
that the player clear the grass, kill the same spider, and keep Mushroom at
his starting health. Set `MUSHROOM_EXPEDITION_DEFENSE_CREEPER=1` instead to
stage a creeper between the player and the injured dog. The server verifies
that the player abandons the errand and walks away before trying melee, with
the original dog, owner, and both mobs still at their starting health. The
fixture stages the danger and checks the native retreat. Use a Survival run
to verify encounters with mobile creepers and actual blasts.
Set `MUSHROOM_EXPEDITION_DEFENSE_VISIBILITY=1` with the same stage and the
patched bridge to test a skeleton inside melee reach behind a solid wall.
Mining must succeed with the wall in place. Once the fixture removes the
wall, the same skeleton must interrupt mining.
Set `MUSHROOM_EXPEDITION_DEFENSE_RANGED=1` to spawn a visible archer nine
blocks away after the reflex is armed. The player keeps issuing short
movement requests while the native reflex fights or gets out of sight.
The verifier requires resolution within 200 ticks with more than ten health.
Set `MUSHROOM_EXPEDITION_DEFENSE_DISTANT=1` to stage a stationary zombie
fourteen blocks from the player and near Mushroom, who starts at nine
health without a recent hit. The first interrupt must move toward the zombie. The native
verifier checks kill credit and the original dog's health and ownership.
Set `MUSHROOM_EXPEDITION_DEFENSE_EARLY=1` with this stage to stage a stationary
zombie within three blocks of a full-health Mushroom. The player starts outside
melee reach with a pickaxe equipped and a sword in the backpack. The verifier
requires the player to interrupt an unrelated errand, equip and use the sword,
kill the zombie, and keep the original dog at full health.
Set `MUSHROOM_EXPEDITION_DEFENSE_CRITICAL=1` to stage a three-health Mushroom
and a stationary zombie about six blocks away from him. The owner must
interrupt the errand before the zombie is within the usual defense range.
Set `MUSHROOM_EXPEDITION_DEFENSE_BLOCKER=1` to put a second skeleton in
the line of sight. The verifier checks that the player strikes the blocking
skeleton first, then kills the attacker while the original dog stays alive
at his starting health. The stationary mobs keep the strike order repeatable.

Set `MUSHROOM_EXPEDITION_STAGE=feeding` to replay a meal while Mushroom is
chasing a sheep. The disposable fixture supplies mutton and waits until the
original dog has started chasing. The player holds the meat from camp to
call him back, then uses it on the dog in reach. The integrated server checks
that the same dog is alive and healed, one portion was spent, and the owner
stayed at camp.

Set `MUSHROOM_EXPEDITION_STAGE=portal` to replay the Java Nether round trip.
The disposable world stages an incomplete portal with a dry landing and a
chest with obsidian and flint. The owner starts with an iron ingot. The
controller loots the chest, crafts flint and steel, repairs the frame, lights
it, and walks in. It walks clear in the Nether,
waits out the portal cooldown, and returns with the same dog. The integrated
server verifies the repaired frame and the living original dog with its owner
in both dimensions.

Set `MUSHROOM_EXPEDITION_STAGE=portal-cast` to test the single-bucket route. The fixture
provides temporary molds and lava sources. The controller casts all ten obsidian blocks,
reclaims the same water, lights the frame, and walks through. The integrated server
checks the original living dog and the bucket arrived in the Nether with the player.

Add `MUSHROOM_EXPEDITION_OPEN_BANK=1` to the same stage to start beside an open
lava pool with no prebuilt mold. Use the bridge build that reports Mushroom’s
sit pose. The controller chooses a dry site, asks Mushroom to wait clear of
construction, crafts the lighter, casts and lights the portal, and crosses
with him. The verifier checks all ten obsidian blocks, the active portal,
the original living dog, one water bucket, and wear on the stone pickaxe from
clearing the cobblestone mold.

Set `MUSHROOM_EXPEDITION_CAST_ROUND_TRIP=1` with the open-bank stage to
calibrate that casting rung. The fresh fixture supplies the staged lava
bank and the original dog wearing his harness and vest. The native server
confirms the ten cast blocks and the equipped dog in the Nether before
Rules begins the return. Check for `Native cast portal round trip passed`
and `Native cast portal round trip reopened` to verify the same owner,
equipped dog, one water bucket, and lit frame after returning and reopening.

For the delayed lava return replay (#891, `iUayJG`), use seed
`-209774603423261108` with the same open-bank round trip. Set
`MUSHROOM_EXPEDITION_CAST_RETURN_LAVA=refusal` to stage a flow into
`[14,38,-5]` after the cooldown. The report should show the dry arrival,
the flowing block, a safe refusal, 80 dry ticks after draining the staged flow
and `Native portal return lava replay reopened`. The test separates the natural
lavafall from this single delayed flow. It does not prove a retreat from a
second advancing source.
Set `MUSHROOM_EXPEDITION_CAST_RETURN_LAVA=force-crossing` on a second disposable
run to bypass the guard. The expected failure is
`The player crossed the return portal despite freshly surveyed lava at 14,38,-5`.
A failure before that crossing leaves the fault control inconclusive.

For a fresh full Survival run, `MUSHROOM_EXPEDITION_STAGE=expedition` with
`MUSHROOM_EXPEDITION_PORTAL_FIRST=1` gives the pair a bounded chance to fix and
light an observed ruined portal with earned supplies before mining iron. The
server checks the lit opening and the dry landing when saving this route.
If the scout runs out of leads, the controller prepares its bucket, shield,
and ignition. A durable stone pickaxe can cover that casting route.

During a full Survival run, the portal scout can follow a lead from the
original dog's movement. When Mushroom is waiting at a sheltered camp, the
scout checks dry landings on the return, recalls him, and checks that he
follows back over the same landings.

Set `MUSHROOM_EXPEDITION_STAGE=nether-supplies` to replay the crossing,
then earn a blaze rod and craft powder after bringing Mushroom home. The fixture supplies a bow,
arrows, a sword, iron armor, food and a camp mat. It stages live blazes one at
a time beyond the portal. The controller finds a camp, asks Mushroom to stay,
uses ranged combat, and
returns to cover to recover if hurt. It picks up the rod and recalls the
original dog for the exit. The integrated server
checks bow use, a vanilla blaze kill, the crafted powder, and the same living dog
back in the Overworld with his Nether camp recorded.

Use `MUSHROOM_EXPEDITION_STAGE=nether-distant-supplies` to start with the
fortress beyond the portal survey. The same checks also require marking the
camp down the route before recalling Mushroom for the trip home.

Set `MUSHROOM_EXPEDITION_STAGE=nether` to play from a fresh Survival spawn
through the iron stage and a round trip. The controller can reserve a smelted
ingot for ignition and scout for a repairable ruined portal and usable chest.
It can also look for accessible gravel to supply flint. Before crossing, the
controller looks for materials, crafts and fits Mushroom's harness and padded
vest, practices stay and follow, and packs a camp mat. The integrated server
requires the original living, equipped dog with its owner in each dimension
and again after reopening the save.

Set `MUSHROOM_EXPEDITION_STAGE=nether-powder` to keep playing the fresh
Survival save through the Nether supply trip. The player earns an iron sword,
packs a bow, arrows, building blocks and cooked rations in the Overworld, finds
a fortress from observed terrain, marks a camp for Mushroom, and hunts blazes.
After recalling the dog and crossing home, the player crafts twelve
blaze powder. The server verifies the kill and crafting stats, the powder in the
inventory, and the original equipped dog after reopening the save.

Set `MUSHROOM_EXPEDITION_STAGE=stronghold` for a continuous run from fresh
Survival to the generated stronghold portal room. After the Nether trip, the
controller gathers pearls, crafts twenty Eyes, prepares a combat kit, and
follows the Eyes' observed bearings. It uses dry stairs into the stronghold
and checks on Mushroom during the descent. The native verifier requires earned
blaze powder, twenty crafted Eyes, ordinary Eye throws, twelve Eyes available
for the portal, a bow, 96 arrows, two filled water buckets, and the original
living dog with the same owner at the portal room after reopening.

Set `MUSHROOM_EXPEDITION_STAGE=end-kit` to replay combat preparation separately.
The Normal Survival fixture starts with one filled bucket, an iron sword, raw
ingredients, and nearby chickens and water. The Nether leg needs one filled
bucket to begin scouting. The End controller crafts a furnace, smelts iron for
the second bucket, hunts for the missing feather, crafts a bow and twelve arrows,
cooks rations, and fills the new bucket. The native verifier checks the kill,
furnace and bucket crafting, iron smelting, carried food and water, and the
original living dog with the same owner.

Set `MUSHROOM_EXPEDITION_STAGE=ender-supplies` to replay the transition from
blaze powder to an Eye of Ender. The flat Normal Survival fixture supplies an
iron sword, one blaze powder, and two separate covered areas. The controller
asks Mushroom to stay, uses a two-block-high shelter to fight an Enderman, picks up its loot,
and recalls the dog before crafting the Eye. Native checks require a player
kill, an Eye crafted from the earned pearl, and the original unharmed dog.
Set `MUSHROOM_EXPEDITION_BUILD_PEARL_POD=1` on that fixture to start with no
Enderman roof and verify that the controller places one using carried blocks.

Set `MUSHROOM_EXPEDITION_STAGE=equipment` to replay crafting, fitting and
marking camp in the native client. The disposable fixture places a crafting
table and stages Mushroom and the raw ingredients. The controller crafts
black dye from ink, makes the three mod recipes, fits the harness and vest,
asks Mushroom to stay and follow, and places and marks the mat. The server
checks the same dog's ownership, equipment, sit order and camp marker.

Set `MUSHROOM_EXPEDITION_STAGE=end-entry` to replay opening and crossing a
vanilla End portal. The disposable fixture supplies one blaze rod, two
pearls, the original dog, and a portal frame with two empty sockets above
lava. The controller crafts the eyes, finds dry approaches, fills the
sockets through Use, and jumps into the portal. The integrated server
checks that the frame activated and the same living dog arrived with its
owner in the End. This replay begins in the portal room.

Set `MUSHROOM_EXPEDITION_STAGE=generated-end-entry` to test the route from a
generated stronghold corridor into its vanilla End portal. The fixture
supplies the Eyes and tools and disables mob spawning and the spawner to
exercise navigation and portal interaction. The controller uses nearby
block observations, finds dry footing for filling the frames, and crosses
from the raised approach with the original dog. The verifier locates the
structure independently and checks the original dog in the End. Add
`MUSHROOM_EXPEDITION_START_ABOVE_STRONGHOLD=1` to start above the generated
corridor and require stone mining before opening and crossing its portal.

Set `MUSHROOM_EXPEDITION_STAGE=end-camp` to continue from the generated portal
through building Mushroom's camp at the observed End landing. This fixture
adds a mat and cobblestone to the supplied gear. The controller asks the
original dog to stay, builds a roof with room for him and his mat, and
marks the mat through normal Use. The server verifies the same living,
seated dog and marked mat beneath solid cover.

Set `MUSHROOM_EXPEDITION_STAGE=end-camp-route` to walk the generated End
landing to the surface and retrace the same stairs back to camp. The
controller mines observed End stone and keeps the camp floor and roof in
place. The server verifies the exposed End surface and seated original
Mushroom at the waypoint, then verifies the same dog and camp when the
owner returns. The controller recalls the dog through normal Use and
climbs out together. The final native check requires the original dog
following near the top of the stairs.

Set `MUSHROOM_EXPEDITION_STAGE=expedition` for the complete fresh Survival
campaign. After earning its gear and reaching the generated stronghold,
the player crosses with Mushroom, builds and marks his shelter, reaches
the surface, clears the generated crystals, and fights the dragon.
The server records the original full-health dragon and verifies the
native exit before the player recalls Mushroom and brings him home.
The run finishes after a save and reopen check of the original living
dog, his owner and equipment, and the defeated dragon.

Set `MUSHROOM_EXPEDITION_STAGE=end-crystal` to replay the first combat step
with a native bow. The disposable End fixture supplies a bow, arrows, a
camp mat, a seated Mushroom under cover, and one raised End crystal. The
controller marks camp, finds the crystal from the client, and aims outside
blast range for both the player and the dog. The server checks that the
crystal broke, the bow used ammunition, and the same Mushroom stayed
unhurt beside his marked camp.

Set `MUSHROOM_EXPEDITION_STAGE=generated-end-crystals` to exercise the crystal
phase on the generated island with the vanilla dragon active. The disposable
fixture supplies a bow, arrows, armor, food, and a protected camp for Mushroom.
The controller scouts the island, watches for incoming dragon breath, and
shoots from observed positions. It eats ordinary rations to restore natural
regeneration before climbing again. The bridge's automatic melee is disabled
to keep it from attacking neutral Endermen. After damage near an Enderman,
the player tries to stand in water while recovering. It finishes its retreat
through damage before shooting again. For a guarded crystal, it surveys
a dry pillar, water landing, and clear bow trajectory around nearby towers.
It opens a side with a pickaxe and removes the pillar one supported block
at a time to keep the area dry for the arrow. If it needs the water exit,
it checks the whole column and steers back toward it when the current
pushes sideways. If knocked off the pillar, it looks straight down and
tries to place water once solid ground comes within reach. From the ground
it checks the bow arc from nearby dry
footing, including any water or blocks obstructing the opened cage. After
repeated misses at an exposed crystal it surveys both the direct and
overhead shots against the observed tower blocks.
The fixture
supplies the blocks, pickaxe, and buckets. The server checks for the removal of all ten
original crystals and verifies Mushroom's identity and health at camp. The
summary reports shot attempts, observed breaks, and the native verdict.
`MUSHROOM_EXPEDITION_RESUME=1` can take over a held crystal run in the
same world. The replacement controller checks the marked mat and original
dog, then reads the prior observations. It credits an already observed
crystal as missing only after two checks near its loaded tower, and the
server still verifies all original crystal IDs at the end.
The fixture saves a server snapshot even when the controller fails. It
lists loaded remaining crystals, whether their original spikes were
guarded, and whether the dog stayed alive at his shelter.
Set `MUSHROOM_EXPEDITION_CAGE_ONLY=1` with the same stage to start near a
guarded spike and exercise one intact generated cage. The native verdict
requires that exactly one guarded crystal broke, the dragon is still active,
and the original Mushroom is still unharmed at his marked shelter.
Set `MUSHROOM_EXPEDITION_TALLEST_ONLY=1` to replay the highest exposed spike.
The server checks that this specific crystal broke and the other nine,
dragon, and original Mushroom are still present.
With the dragon combat bridge patch applied, set
`MUSHROOM_EXPEDITION_DUEL_ONLY=1` to start a focused native duel. The fixture
clears the crystals during setup, supplies a sword and rations, and
verifies the generated vanilla dragon starts at 200 health. The controller
finds the exit fountain, approaches the visible head on a perch, and
attempts strikes through the native crosshair. It checks for active breath
clouds before walking back toward the fountain or the head. If dragon
knockback sends it high into the air, it tries to land in water using a
carried bucket. The patched bridge can place the water on the first
game tick when the ground is in range. Set
`MUSHROOM_EXPEDITION_FALL_ONLY=1` with the duel flag to reproduce the
landing from a staged 110-block fall. Set it to `ledge` to drop the player
across a step. Their feet touch the high block while the center hangs over
the lower one. Both isolated drills pause the dragon's movement during
the drop so a swoop cannot knock the player off the marked landing.
The duel and campaign keep the dragon active. The server checks the actual water
source, the spent bucket, and the health of the player and original dog.
The updated bridge also scans that pool in the client and verifies the bucket
source remains in the results after flowing water is filtered out.
With the duel flag and `MUSHROOM_EXPEDITION_REFUGE_ONLY=1`, the fixture
starts an Enderman attack after the controller is ready. The controller
uses a carried bucket to make a refuge. The server verifies the hit,
water placement, and the original dog unharmed at camp.
On leaving a refuge, the controller reserves any carried full bucket on
the hotbar and selects another slot before resuming the fight. It refills
from the refuge only when there is no full bucket left.
In the full duel replay, the server verifies the dragon
died, the sword shows use, and the original dog remains at shelter.
The duel keeps a separate checkpoint with the marked mat, original dog,
client identity, and strike count. A replacement controller with
`MUSHROOM_EXPEDITION_RESUME=1` can take over a held duel in the same world,
using the same status path and duel flag.

Use `MUSHROOM_EXPEDITION_STAGE=end-return` with
`MUSHROOM_EXPEDITION_RESTORE_MANIFEST` to continue a closed copy of the
cleared crystal save. The JSON manifest needs the absolute world folder
`source` under `build/playtest-reports/`, its `seed`, the `owner` UUID,
and the original `dog` UUID. The game test opens a disposable copy and
checks the original owner, living dragon, and sheltered dog. The pilot
uses the carried equipment. When the exit opens, the server checks that
the original dragon died and Mushroom is still at shelter before the
pilot recalls him and enters the exit. The server checks both identities
in the Overworld and again after reopening. This continuation starts
with the equipment and world state from the crystal fixture.
In live mode, a controller hold also freezes the archived fight. The
`live-handoff-safety` file confirms when the paused world can be handed over.
The pilot shoots from outside the fountain during flight. While healthy,
well fed, and on dry footing, it approaches a clear perch before breath
spreads, even when arrows remain, and readies its melee weapon while it walks in.
It updates its aim during the draw from observed
movement, prefers an exposed head at close range, and records a hit
only after the native health reading drops. An Enderman attack interrupts
the dragon fight so the player can take cover and recover. The player looks
down and continues toward water past neutral Endermen while refilling.
Between perches, it can refill from clear water already within reach near the
fountain when there is no equally reachable source outside it.
After spending its last landing bucket, the pilot interrupts its attacks.
It looks for known water and backs away from the fountain when a source
is unavailable. The Overworld gear check verifies both buckets are filled,
including when a refill from stacked empties puts the full bucket elsewhere.

Set `MUSHROOM_EXPEDITION_STAGE=eye-route` to replay using an Eye of Ender
to choose a route. The disposable fixture supplies one eye, Mushroom, and
dry footing. The controller uses the eye, measures the flight exposed by
the client, and follows that bearing. The server independently checks that
the player moved closer to the world's actual stronghold with the same
living dog nearby. The controller receives the dog's identity and learns
the direction from the thrown eye.

Set `MUSHROOM_EXPEDITION_STAGE=stronghold-approach` to check a longer
route over generated terrain. The fixture starts the player about 54 blocks
from a real stronghold, with eleven eyes, ingredients for one more, food, and
Mushroom nearby. Set
`MUSHROOM_EXPEDITION_STRONGHOLD_DISTANCE=224` to exercise a longer approach.
The controller crafts the missing Eye, observes one throw, moves sideways for
a second reading, and intersects the bearings. It takes another pair of readings after walking
toward a distant estimate and checks on Mushroom during the journey. The
integrated server verifies ordinary throws, the final position relative to
the actual stronghold, and the original living dog. This stage stops at the
surface approach.

Set `MUSHROOM_EXPEDITION_STAGE=quarry-tools` to verify tool selection at
the dirt-to-stone boundary. The disposable native fixture supplies four logs
and two reachable blocks. The controller crafts the starter kit, packs the
crafting table from under a log, uses the shovel on dirt, and switches to the pickaxe for stone.
The server checks that both blocks broke and that each tool took one point of wear.

Set `MUSHROOM_EXPEDITION_STAGE=shelter` to replay the Java sheltered adoption.
The disposable world provides a furnished house at night. The player
starts outside with an empty inventory. The integrated server verifies the
player slept inside with the door closed and woke to a living owned Mushroom
and a Field Guide.

Set `MUSHROOM_EXPEDITION_STAGE=field-sleep` to check the spare-bed route.
The Normal Survival fixture starts in daylight with the original dog, wool,
planks, a crafting table, and two portions of food outside the player's pickup
range. The verifier checks native food pickup and bed crafting, advances the
clock to dusk, and checks sleep in the placed bed, the resulting dawn, and the
same living dog.

Set `MUSHROOM_EXPEDITION_STAGE=camp-return` to replay the last walk to camp.
The native fixture holds Mushroom behind the player until the player goes
back for him. The server verifies the initial separation beside the bed,
the player's return to Mushroom, and both back at the bed with the same dog. The
controller checks for a reachable workbench and stocks the chest through
native inventory controls. The server verifies a spare pickaxe and meal
in the chest and the player's remaining pickaxe and two meals.
If Mushroom lags on a return trip, the controller takes shorter walks until
he is close again.

### Playtest bridge and server GameTests

Matrix setup refuses a dead test owner before screenshots or fixture mutations.
Preserve the original failure first. For an already-dead owner in the disposable
Overworld test save, explicitly run:

```shell
npm --prefix tools/playtest-harness run bridge -- respawn --expected-save "Codex Test Copy" --player-uuid "<original owner UUID>" --report-file build/playtest-reports/owner-respawn.json
```

This sends Minecraft's native respawn request after exact save/player checks,
then waits for the same account to be alive on the server. It refuses a living
owner, hardcore worlds, changed context, active input and an existing output report. Recovery
does not alter the original scenario verdict or prove gameplay passed. It does
not heal a running fixture. Screenshots retain a dead player's screen even when
resume was requested. Check current state before retrying an uncertain request.
The attempted request is saved before dispatch. A response/confirmation failure
exits nonzero and retains an uncertain outcome plus a final read-only snapshot
when available. An earlier input operation with unconfirmed release blocks
recovery until a normal client restart; mapped movement controls must also be
released. This command does not clear keys on the user's behalf.

Native input receipts include a bounded read-only `serverInputTrace` of actual
input-packet handling and player riding ticks. For short-exit investigations,
use ordered packet and riding events rather than assuming a polled Shift flag
captures every held state. Require `coverageComplete` before drawing conclusions
from absent events; overflow, expired scope and observer errors are explicit.
The 1024-event journal stops after 30 seconds without a validated input request.
Its post-dispatch capture differs from the receipt's pre-dispatch server snapshot;
packet events have no bridge operation ID. Apply/release-request timestamps also
differ from the eventual fresh neutral-input sample. These observations supplement
the existing movement/release proof and do not change native key durations or
gameplay. Their scheduling overhead can affect a timing-sensitive reproduction.

Run all verification:

```shell
./gradlew check
./gradlew check -Ptarget_minecraft_version=1.21.1
```

This runs:

- root `validateModLayout`
- root `validateFormatting`
- root `validateJavaFileSizes`
- root `validateNoClientImportsInMain`
- root `validatePublicApiDocs`
- root `validateReleaseNotes`
- root `validateVersionedSourceLayout`
- per-mod Javadoc generation
- JVM unit tests for every mod subproject
- normal Gradle/Fabric check tasks

Run one mod's tests:

```shell
./gradlew :narwhal-together:test
./gradlew :mushroom-the-yorkie:test
./gradlew :cops-and-robbers:test
```

Run one mod against a supported Minecraft-version variant:

```shell
./gradlew :narwhal-together:check -Ptarget_minecraft_version=1.21.1
./gradlew :mushroom-the-yorkie:check -Ptarget_minecraft_version=1.21.1
```

Build all jars:

```shell
./gradlew build
```

Production jars are written to:

```text
build/mods/narwhal-together/<minecraft-version>/libs/narwhal-together-<version>.jar
build/mods/mushroom-the-yorkie/<minecraft-version>/libs/mushroom-the-yorkie-<version>.jar
build/mods/cops-and-robbers/<minecraft-version>/libs/cops-and-robbers-<version>.jar
```

Run Mushroom's headless Minecraft GameTests:

```shell
./gradlew :mushroom-the-yorkie:runGameTestServer
```

Use Fabric 1.21.11's verification mode to repeat a native case 100 times in each of four rotations. The regular build still runs the short suite on both supported targets.

```shell
MUSHROOM_SQUIRREL_TRACE_DIR="$PWD/build/squirrel-approach-verify" \
  ./gradlew :mushroom-the-yorkie:runGameTestServer -Ptarget_minecraft_version=1.21.11 \
  -Pgame_test_filter=mushroom_yorkie_gametest:squirrel_approach_game_tests_squirrel_replans_closed_approach \
  -Pgame_test_verify=true
```

This fixture confirms the squirrel has started down the original path and its body is clear before placing the wall. The trace records when the route closed and when the same squirrel climbed the alternate tree.

Fetch GameTests cover active flight steering, interruption returning to normal following, toy returns from below a platform, fractional owner heights, landing during chase/return, airborne return across native save/load, and shoreline path endpoints within pickup reach. Flight fixtures run the real fetch goal, flight controller, and native collision movement in server order. Live terrain cases additionally exercise full entity ticks, all three toys, and independent survival/creative walking/creative flying owner states.

The expedition footing tests include a suspended block above a gap on a
quarry bend. They drive an airborne stride below it, verify that the dog
brakes on the bank, and check that the same living dog rejoins once there is
a supported route. A second quarry case starts him on the recorded isolated
shelf. He stays there until the uphill route is lowered into supported steps,
then walks back to the owner with his health and identity intact.
A native archer case starts a defense against a nearby skeleton, then verifies
that the original Mushroom breaks off and stays with his owner when the owner
withdraws beyond six blocks from the archer.
A separate native case ignites a nearby Creeper beside a healthy Mushroom
and verifies that he reaches safe ground without taking damage from the blast.
The Survival walker allows ordinary snow layers over solid ground and keeps
powder snow out of the route.

Flight and airborne-reload fetch tests declare a 16×16 horizontal arena. Their
toys at relative x8 and cliff floor through x10 extend past Fabric's default
8×8 template. Each flight fixture checks that the pet, owner, toy and cliff footprint are inside
its declared horizontal bounds before attempting fetch, and reports ownership, native chunk
state and exact toy-query visibility if setup still fails. A loaded chunk alone
does not prove that its entities are visible. Vertical out-of-bounds remains
intentional for below-platform returns. A deliberately small-template native control verifies that rejection removes the
original pet, toy and fake owner. This changes test setup, not gameplay.

Crafting GameTests load every Mushroom recipe and check exact output/count through both native recipe matching and the crafting menu. Vanilla lime/yellow wool and modern copper-nugget controls protect the recipes that previously overlapped the mod. The 1.21.1 build converts modern ingredient strings to the older object schema from the same source definitions; native crafting runs in CI for both targets.

The Java expedition magma test starts the original owned dog on a hot
block beside usable footing, before the player has a mat. It checks that
the same dog steps off and waits alive while his owner is away.

Water GameTests check clearing existing sleep/pose on entering water, refusing new wet sleep/sit requests, refusing airborne or overhanging-edge sleep/nap until supported landing, retaining sleep on thin dog beds/slabs and the supported doghouse visual bed, resuming dry nighttime sleep, preventing synthetic fall accumulation during supported doghouse sleep without protecting an awake falling pet, requiring the low-bed approach path to end on the bed rather than adjacent floor, and reaching a dry bank with the grounded creative recovery controller and native collision movement. Night recovery controls keep the sheltered routine quiet while wet or airborne, preserve daytime/outdoor trips and daily limits, and exercise doghouse priority and dusk cancellation. The live water group adds full entity ticks, day/night, hunger, real wet interactions, and creative naps triggered by actual block placement.

Vehicle water controls run full native ticks for dry floating boats and chest
boats, genuinely submerged carts/boats, and bubble-column danger. Dry passengers
retain their sit order; real water hazards still release it. Non-fetch vehicle
owners use the shared player fixture without deleting neighboring fetch toys.
This improves isolation without claiming the older intermittent throw setup is fixed.
Boat-bank escape controls compare a swimmer trapped beneath a boat with the same
clear bank without a boat, including a close grounded creative owner. They require
dry support, restored air and normal close following. The close creative owner
stays close until witnessed healthy, supported bank arrival, then steps clear
before ordinary boarding grace expires. The original boat remains; strict native
tick, movement, health and settling checks continue. This separates bank recovery
from the reboarding restoration tested elsewhere. A breathing surface swimmer
beneath a low deck keeps ordinary following; only submerged stalled movement
triggers escape. A farther creative control requires an observed flight-to-escape
handoff. These tests sample every world tick, retain minimum air and largest
movement, and observe at least 200 ticks with 40 consecutive settled ticks within a 400-tick
bound. First recovery and later water re-entry are recorded separately. Native
dismount controls also seed old movement/steering and require owner help to clear
it for boats, chest boats and carts. Live dock sequences separately check the
complete landing and settling behavior.

Check the arrow retreat in two conditions. With the skeleton still present,
Mushroom may step down from the bank to break line of sight. Watch all 50
ticks for water re-entry, damage or a return within five blocks of the skeleton.
Require the same dog to finish on solid ground for ten consecutive ticks. If
the skeleton leaves once Mushroom has six blocks of clearance, he must keep
his footing for the entire watch. Following the old path failed that control
in 49 of 400 trials.

```sh
MUSHROOM_GAME_TEST_SEED=-228275801855406790 \
  ./gradlew :mushroom-the-yorkie:runGameTestServer -Ptarget_minecraft_version=1.21.11 \
  -Pgame_test_filter=mushroom_yorkie_gametest:fetch_persistence_game_tests_expedition_retreats_out_of_water_after_arrow \
  -Pgame_test_verify=true
MUSHROOM_GAME_TEST_SEED=-1399513970732642707 \
  ./gradlew :mushroom-the-yorkie:runGameTestServer -Ptarget_minecraft_version=1.21.11 \
  -Pgame_test_filter=mushroom_yorkie_gametest:fetch_terrain_game_tests_expedition_stops_when_archer_leaves \
  -Pgame_test_verify=true
```

To check the last step off the hull in every orientation, run the close-owner
fixture 100 times per rotation. On the failing build in #1577, half of these
runs stopped over water even though a single run could reach the bank.

```sh
MUSHROOM_GAME_TEST_SEED=4781316967290238792 \
  ./gradlew :mushroom-the-yorkie:runGameTestServer -Ptarget_minecraft_version=1.21.11 \
  -Pgame_test_filter=mushroom_yorkie_gametest:vehicle_water_rest_game_tests_close_creative_boat_bank_swimmer_escapes \
  -Pgame_test_verify=true
```

The deck's initial wet-body/breathing-eyes assertion runs inside the recovery
observer's first sample. An independent delayed callback could run several
native ticks late and sample a normal dry bob instead. The shared bank/deck
observer rejects gaps in both world time and entity tick count, including its
first sample. Placement and initial deck observations record native ticks,
relative body/eye position, velocity, health/air, water flags and escape state.
This changes fixture observation timing; ordinary AI and physics remain active.
The clear under-deck following case also rejects escape activity at every sample,
not only at the start. Its brief native submergence occurs while it keeps making
progress; this expectation does not prohibit the separate trapped-boat escape.
Set `MUSHROOM_SURFACE_TRACE=1` with a native GameTest run to log structured
post-tick samples throughout this fixture; any present value enables tracing. Each row records precise seed/clock
strings, position/velocity, wet/eye flags, escape, passenger/flight inputs and
health/air. These read-only observations do not invoke or pin the controller.
An unexpected escape also logs the last 25 samples even with full tracing off.
Water/underwater flags and air describe the input retained from before native
movement. Position, velocity, grounded state, fall distance and eye-block contents
describe the result of movement. An eye block
containing water alone does not prove the eye is below the fluid surface.

Water movement fixtures record each entity's RNG seed. Use
`MUSHROOM_GAME_TEST_SEED=42 ./gradlew :mushroom-the-yorkie:runGameTestServer`
to replay that RNG stream. This does not pin the complete world or structure
origin; retained positions and source versions remain part of the evidence. The
far creative fixture keeps its owner well ashore so normal boarding restoration
after the ten-second grace does not confound the recovery observation. Boat
support alone does not satisfy the bank check; the feet need block support.

Two separate NoAI, no-gravity, position-pinned controls test the controller's
boundaries. A wet pet with breathing eyes stays idle beneath a deck for 45 ticks,
beyond the stall gate. A submerged pet alternates between two positions to keep
resetting progress, yet must release escape after 80 ticks and remain inactive
through the 40-tick cooldown. Native fluid flags are established before invoking
the controller. These artificial inputs do not prove free-swimming recovery;
the boat-bank and surface-following tests above provide that separate evidence.

Vehicle GameTests reproduce owner-assisted and creative-flight reboarding in boats
and minecarts on both targets. They prove the grace period, retained sit order,
refusal while the owner is flying, and restoration of normal boarding after
landing and timeout. Their isolated NoAI ticks test native boarding decisions;
the live vehicle group separately covers full entity/goal ticks. Water journeys,
moving-cart journeys now run in the live journeys group; natural approach/boarding
routes and reload journeys remain work in progress.

GameTests boot a scripted Minecraft server from the CLI. They are slower than unit tests, so keep them focused on behavior that needs a real world, entity registry, or server tick loop.

## Survival-mode GameTest players

Minecraft's built-in mock server player hardcodes creative mode, even after
`setGameMode(SURVIVAL)`. Use the shared `SurvivalGameTestPlayers` fixture for
inventory-consumption or return tests that depend on survival behavior. Shared
fixtures live in `src/gametest/java`; version-specific annotations and save/load
adapters stay under `src/versions/<version>/gametest/java`. They remain test-only.

## Local Playtest Harness

The Mineflayer harness in `tools/playtest-harness/` can join compatible local servers and LAN worlds for player-like smoke checks, live bot companionship, and artifact capture. Mushroom's Fabric registry sync requires a modded client. Use the Playtest Bridge for single-client play or the Fabric client GameTest below for the two-client check.

Install once:

```shell
make harness-install
```

Join a world and follow the human player:

```shell
make harness-companion HARNESS_PORT=<lan-or-server-port> HARNESS_TARGET=<your-player-name>
```

Run op-only smoke scenarios in a local test world:

```shell
make harness-mushroom-smoke HARNESS_PORT=<lan-or-server-port>
make harness-cops-smoke HARNESS_PORT=<lan-or-server-port>
```

The Make targets start a Prismarine viewer by default at `http://localhost:3007` and write JSON event logs/snapshots to `tools/playtest-harness/artifacts/`. Set `HARNESS_VIEWER=0` to disable the viewer.

For real Fabric modded worlds, install the local Playtest Bridge mod and use its loopback HTTP endpoints instead of Mineflayer:

```shell
make live-test-bridge
make bridge-health
make bridge-state
make bridge-smoke BRIDGE_MESSAGE="Codex bridge smoke passed."
make bridge-chat BRIDGE_MESSAGE="Codex can see the world."
make bridge-command BRIDGE_COMMAND="time set day"
make bridge-look BRIDGE_PLAYER=<your-player-name>
make bridge-give BRIDGE_ITEM=minecraft:apple BRIDGE_COUNT=1
make bridge-summon BRIDGE_ENTITY=cops_robbers:police_cruiser
make bridge-teleport BRIDGE_X=0 BRIDGE_Y=100 BRIDGE_Z=0
make bridge-use-entity BRIDGE_ENTITY=mushroom_yorkie:mushroom_yorkie BRIDGE_ITEM=mushroom_yorkie:yorkie_treat BRIDGE_RADIUS=12
make bridge-clear-entities BRIDGE_ENTITY=mushroom_yorkie:mushroom_yorkie
make bridge-set-block-near-entity BRIDGE_ENTITY=mushroom_yorkie:mushroom_yorkie BRIDGE_BLOCK=minecraft:oak_planks BRIDGE_DY=2
make bridge-set-block BRIDGE_X=0 BRIDGE_Y=100 BRIDGE_Z=0 BRIDGE_BLOCK=minecraft:air
make bridge-use-block BRIDGE_X=0 BRIDGE_Y=99 BRIDGE_Z=0 BRIDGE_ITEM=cops_robbers:bank_kit
make bridge-count-blocks BRIDGE_X1=-8 BRIDGE_Y1=100 BRIDGE_Z1=-8 BRIDGE_X2=8 BRIDGE_Y2=106 BRIDGE_Z2=8
make bridge-screenshot BRIDGE_SCREENSHOT_NAME=playtest.png
make bridge-yorkie-smoke BRIDGE_SCREENSHOT_NAME=yorkie-smoke.png
make bridge-yorkie-home-squirrel BRIDGE_SCREENSHOT_NAME=yorkie-home-squirrel
make bridge-cops-smoke BRIDGE_SCREENSHOT_NAME=cops-smoke.png
make bridge-cops-structures-smoke BRIDGE_SCREENSHOT_NAME=cops-structures.png
make bridge-cops-visual-sweep BRIDGE_SCREENSHOT_NAME=cops-visual
```

Use `make bridge-quit PLAYTEST_WORLD="<copied save>"` for a normal client shutdown
and verify new save-completion log lines plus process exit before installing jars.
An accepted quit response is not save-completion evidence.

Startup diagnostics recognize Log4j writes on the server, render thread and
resource-reload workers. A stdout pipe write is a backpressure hypothesis; the
report records the observed threads and leaves every process running. Healthy
frame waits and unrelated file writes are not evidence of console blockage.

Restart Minecraft after installing `playtest-bridge`. The bridge binds to `127.0.0.1:57321` by default and is intended only for local development profiles.
Bridge state and terrain-scan seeds are exact signed decimal strings; keep that
type in reproduction reports rather than converting to JavaScript numbers.

Test fetch interruptions, owner mode changes, and waking or landing in the live matrix. A case budget and a seed give a replayable subset. The report records the planned order, observed cases and Minecraft profile.

```shell
node tools/playtest-harness/src/bridge-cli.js yorkie-matrix \
  --expected-save "Codex Test Copy" --group transitions --seed 119 --limit 8 \
  --report-file build/playtest-reports/java-transition-seed119.json
```

Use `--prior-report <previous.json>` to prioritize a prior gameplay finding and nearby variants within the selected group. Replay uses the recorded seed and input report SHA-256. In this mode the harness ranks observed failures and retains the same case assertions. Keep the original report alongside the new one.

Run a real Java 1.21.11 client through natural bedtime, dawn, and daytime fetches with the same dog and owner. Open a disposable copy, select an empty hand, and bring a tamed, harnessed Yorkie within reach. The runner builds a guarded course near the player, stages one named ball, and starts shortly before dawn. During play the clock advances normally. The bridge drives ordinary movement, offers a treat when the dog is hungry, and stages each fetch item six blocks ahead of the owner.

```shell
node tools/playtest-harness/src/bridge-cli.js yorkie-daycare \
  --expected-save "Codex Test Copy" --seconds 1800 \
  --report-file build/playtest-reports/java-daycare.json
```

The report records each action, native walking distance, the original dog's identity, completed fetches, consumed treats, dawns, wall time, and in-game days. Use `--client-log <path>` when a dev launcher writes its Fabric startup log outside the game profile. The report tracks bridge observations and input failures separately from gameplay assertions. A failed run retains the current view and freezes the disposable fixture for investigation.

#### Two Java clients walking a borrowed Yorkie

On Java 1.21.11, start the opt-in client GameTest from one checkout. It creates a disposable server at `127.0.0.1:57341` and prints when it is ready for the dog owner.

```shell
./gradlew :mushroom-the-yorkie:runClientGameTest -Ptarget_minecraft_version=1.21.11 -Pclient_game_tests
```

Within 90 seconds, run the owner client from a separate worktree at the same commit. Prepare the second worktree and its Gradle dependencies before starting the test.

```shell
./gradlew :mushroom-the-yorkie:runClient -Ptarget_minecraft_version=1.21.11 -Pyorkie_daycare_guest
```

The first client uses the normal Use and movement bindings as a Survival guest. The test checks that a treat is consumed while the lead stays attached, the dog and guest both move, the harness stays on, and the connected owner keeps the dog. Look for `Daycare walk passed` in the first terminal and screenshots under `mods/mushroom-the-yorkie/build/run/clientGameTest/screenshots/`. The test stops the temporary server. Close the owner client after it disconnects.

For independent input on both clients, prefix the first command with
`MUSHROOM_DAYCARE_ACTIVE_OWNER=1`. Run a client GameTest from the second
worktree with `-Pclient_game_tests -Pyorkie_daycare_owner_test` instead of
`runClient -Pyorkie_daycare_guest`. The owner equips Mushroom's vest and the
guest attaches the lead through normal client controls. The server logs both
interaction ticks and requires them to be within 15 ticks. After saving the
world, the server disconnects the owner, who reconnects and verifies the vest
in the client. The server checks the same dog, owner, vest, harness, and guest
lead. Look for `Daycare concurrent use passed` and `Daycare owner rejoin passed`.

For a guest reconnect, also set `MUSHROOM_DAYCARE_GUEST_REJOIN=1` on the first
client. After the owner reconnect check, the fixture saves the world, drops
the guest connection, and uses the client to reconnect. The server confirms
the same Survival guest returns to its saved location while the owner
connection stays open. It checks the original living Yorkie, owner, harness,
and vest. The guest opens its inventory through native input and captures
`daycare-guest-rejoined`. Look for `Daycare guest rejoin passed` and successful
exit from both clients.

For an extended run, prefix the first command with `MUSHROOM_DAYCARE_SOAK_SECONDS=1800`. The guest keeps walking and feeds the dog when hungry while the owner stays connected and the clock advances in the test arena. The log records the elapsed seconds and ticks, moves with the dog, treats, and dawns. Every walk checks the original dog, owner, harness and lead.

Screenshots close the active client screen before capture by default; set `BRIDGE_SCREENSHOT_RESUME=0` to keep the current screen visible. Set `BRIDGE_SCREENSHOT_HIDE_GUI=1` and `BRIDGE_SCREENSHOT_CLEAR_CHAT=1` for clean visual inspection captures.

Launch Modrinth directly into an existing save:

```shell
make modrinth-launch-world PLAYTEST_WORLD="New World (21)"
```

Create a disposable save by copying a closed template world, then launch Modrinth directly into the copy:

```shell
make modrinth-playtest-world PLAYTEST_TEMPLATE_WORLD="Clean Template" PLAYTEST_WORLD_PREFIX="Codex Playtest"
```

Run the full local automation loop against a copied template world:

```shell
make modrinth-autoplay-smoke PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=playtest.png
```

Run Mushroom's richer live bridge scenario against a disposable world:

```shell
make modrinth-autoplay-yorkie PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=yorkie-smoke.png
make modrinth-autoplay-yorkie-home-squirrel PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=yorkie-home-squirrel
make modrinth-autoplay-yorkie-visual PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=yorkie-gallery
make modrinth-autoplay-yorkie-biome-scout PLAYTEST_WORLD="New World (21)" BRIDGE_SCREENSHOT_NAME=yorkie-biome-scout
make modrinth-autoplay-yorkie-natural-gallery PLAYTEST_TEMPLATE_WORLD="New World (21)" PLAYTEST_WORLD_PREFIX="Codex Yorkie Natural" BRIDGE_SCREENSHOT_NAME=yorkie-natural-gallery
```

The Yorkie scenario checks duplicate-claim blocking, treat taming, owner sit/follow commands, harness equip/removal, lead rejection without a harness, exact treat/toy/player-food need changes, sheltered nighttime sleep, double-click wake-up, exact shelter cleanup, dog food and water bowl use, same-day bowl refill rejection, outdoor potty relief, screenshot capture, and positive lead attach with the harness equipped.
The Yorkie home-and-squirrel scenario verifies that Mushroom walks fully into the softly lit doghouse and curls up visibly, a squirrel reaches a tree, Mushroom starts the chase and returns after 30 seconds, and he returns early when a tree-less squirrel gets more than 24 blocks from the player. It captures focused doghouse and chase screenshots and records the squirrel's tree state in the JSON report.
The Yorkie visual sweep captures gallery-ready scenes for sitting, a fence-tied leash walk, nighttime sleep, water, fetch, flying, food and water bowls, wants-outside messaging, sheep chasing, and hostile spider defense.
The Yorkie biome scout samples real worldgen in an existing save, records seed/coordinates/biomes, and captures review screenshots for natural outdoor staging candidates.
The Yorkie natural gallery scenario copies the scouted save and stages Mushroom at saved real-biome coordinates for outdoor sitting, leashed, water, fetch, flying, bowl, chase, and hostile-defense screenshots.

Run Cops and Robbers' richer live bridge scenario against a disposable world:

```shell
make modrinth-autoplay-cops PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=cops-smoke.png
make modrinth-autoplay-cops-structures PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=cops-structures.png
make modrinth-autoplay-cops-visual PLAYTEST_TEMPLATE_WORLD="Clean Template" BRIDGE_SCREENSHOT_NAME=cops-visual
```

The fast Cops scenario checks item registration, the cruiser/fire truck/cop/fireman/teller entity registrations, cruiser mounting, mounted cruiser robber capture, jail dropoff conversion into a jailed robber, bridge state assertions, and screenshot capture.
The Cops structures scenario checks real item-on-block police station, fire station, and bank kit placement, signature generated block counts, teller/fire crew spawning, robber vault theft, firefighter extinguishing, mounted fire truck water-cannon extinguishing, and screenshot capture.
The Cops visual sweep builds a clean high-altitude stage, captures HUD-free lineup, mob skin closeup, vehicle closeup, police station front, fire station front, bank front, and overview screenshots, and uses real kit placement for the buildings.

This uses Modrinth's `modrinth://launch/instance/<instance-id>?singleplayer_world=<save-folder>` deep link and avoids clicking through the launcher UI. The template save must not be the currently open world.
The launcher script uses `open -g` by default so Modrinth is not deliberately activated during launch. Minecraft can still grab mouse/keyboard focus when the game window starts or enters relative-mouse mode; press Escape to release it, or set `MODRINTH_OPEN_BACKGROUND=0` if you want the client to come forward intentionally.
The launcher also sets `pauseOnLostFocus:false` by default so singleplayer test worlds keep ticking when Minecraft is not frontmost. Set `PLAYTEST_DISABLE_PAUSE_ON_LOST_FOCUS=0` to leave that profile option unchanged.
If Modrinth was not already running, the launcher re-opens the deep link after a short cold-start delay because the app can otherwise receive the URL before its state is initialized. Set `MODRINTH_STARTUP_RETRY_SECONDS=0` to disable that retry.
Set `PLAYTEST_SCREENSHOT_DELAY_SECONDS=0` to skip the default post-smoke screenshot delay.
Set `BRIDGE_REPORT_FILE=build/playtest-reports/<name>.json` to save the full bridge scenario result for later debugging instead of relying only on terminal output.

For repeated Mac runs in a disposable Modrinth instance, install the console wrapper from the repository root:

```sh
console_dir="$HOME/Library/Application Support/MushroomQA/modrinth"
mkdir -p "$console_dir"
install -m 700 scripts/modrinth-test-console.sh "$console_dir/launcher-console.sh"
printf '"%s/launcher-console.sh"\n' "$console_dir"
```

Paste the printed, quoted path into the instance's **Launch hooks → Wrapper** field. Keeping the wrapper under Application Support lets the launcher read it when macOS blocks access to a repository under Documents. Modrinth passes the Java executable and launch arguments to the wrapper. After launch, check for a new private output file under the instance's `logs/qa-console/` directory.

## State-combination testing

For first-anomaly diagnosis, add `--investigate` to the matrix CLI. It stops before
another fixture replaces a setup/assertion/cleanup failure. Setup/assertion failure
skips scenario-level fixture cleanup; action-owned key/resource release still runs
in its own `finally`. Failure capture and guarded reset retain the frozen original
scene, owner mode and time. Reports record the policy and all requested names/inputs,
so terminal reports with unexecuted cases cannot be mistaken for full coverage.
Successful cleanup/care and ordinary run policy remain unchanged. See the harness
README for the command and capture/reset failure behavior.

The [Mushroom state matrix](../tools/playtest-harness/README.md#mushroom-state-matrix)
defines 490 cases: 144 combinations, 40 interruption/owner-mode/flight/feeding/tree-approach sequences, 36 terrain cases, 20 outdoor-care sequences, 22 water/rest sequences, eight sleep-spot controls, 100 dry vehicle cases (96 full-entity sequences plus four controlled boarding-refusal challenges), 112 controlled water/rail journeys (including 16 actual offshore immersion controls), and eight native exit-to-shore sequences in a disposable live world. It preserves partial failure
reports. Run `npm --prefix tools/playtest-harness test` for the harness's runner,
command-rejection, and save-safety regression tests. These tests also run in CI.
Gameplay assertions still need the live Minecraft client and bridge. Matrix
sprints and vehicle frozen steps wait on native gametime, not the server counter
that keeps increasing during a frozen world. Clock-wrap and stalled-world controls
run in the Node suite; snapshots include a tickAudit for completed waits. Journey
interactions also verify actual supported owner placement and ordinary
interaction reach. The bridge's decimal-coordinate teleport avoids native integer
coordinate auto-centering; invalid placement/reach is a setup failure.
Vehicle journeys record bounded motion requests during 30 frozen native travel
ticks and require two blocks of actual movement before the owner action. Offshore
controls sample every tick and stop after three blocks to retain departure room;
dock and rail controls sample every five ticks. Short travel is a setup failure,
even when the movement command succeeded.
Controlled water journeys have a submerged sea-lantern floor to prevent native
freezing in cold high-altitude arenas while retaining the biome, depth and sky.
The harness audits all 36 source cells, native block light >=10, false native
freezing eligibility, and complete bottom/wall support before travel, at travel
samples, before owner action and at the end. Light setup settling is bounded and
does not advance world ticks; changed water is never silently refilled mid-case.
Invalid environment stays a setup failure; existing pet-health assertions keep
priority. Earlier unexplained short trips are not retroactively attributed to ice.
Dock owners stand on the inner quarter of the first dry bank column, within
survival reach of a short valid trip. Actual support and reach remain setup guards;
the fixture does not move the pet or hull to satisfy them. Elevated takeoff keeps
the original point outside the nighttime doorway lintel.
The `native-shore` group separately uses ordinary native keyboard exit and walking,
with empty-hand pet help at survival reach. It verifies floor/headroom, pool
water/walls/bottom and a half-block bank step before movement, and watches fixture boundaries while keys
are held. A following pet must have 40 final consecutive native world samples
dry, grounded, fully breathing and near the owner, with actual block support at
the end. Dry sitting also requires full air, bounded movement and support on
audited blocks or the original hull; normal reboarding after 200 native world ticks
is permitted. The group records observed wet contact without guaranteeing wet-sit
coverage. Help's first native tick is inspected while frozen. Walking still uses
polling, so a transient contact between samples is an explicit limit. Native AI,
collision, gravity and damage remain active. These cases
preserve possessions and disable success-only inspection care. A defined case
count is not a completed full sweep. Investigative failures retain a frozen
fixture, owner mode and time; they do not receive the usual creative/day reset.
Player ticks can still advance while frozen. Confirm owner safety and resume
world ticks explicitly before new native input.
Failure screenshots keep the current view, screen, HUD and chat. They never aim
the camera with an owner teleport: even a same-position teleport can dismount a
rider and reset native physics. The frozen actor snapshot and current-view image
remain available together for diagnosis.
Eight squirrel starts around a partly blocked tree sample every native world tick,
retain the original healthy squirrel, require first clinging within 100 ticks,
and require 40 consecutive safe clinging ticks within a 400-tick bound. The live observer starts measuring horizontal
travel after a half-block rise within 1.25 horizontal blocks of the expected trunk; more than three blocks of travel or
more than one block of lost height fails even when the squirrel eventually
reaches safety. Ordinary contact hops remain allowed. Every case preserves its
per-tick trace and native clock audit, then unfreezes the world during cleanup.
These are gameplay observations, not success-only pet care.

Native GameTests additionally cover eight approach positions, bound horizontal
travel from the actual goal's climb handoff, and remove a climbed tree to require
released gravity and a real landing. They run complete entity ticks without
post-start positioning, manual goal ticks, NoAI gameplay substitutes or forced
success flags. Set `MUSHROOM_SQUIRREL_TRACE_DIR=/absolute/output/directory` alongside
`MUSHROOM_GAME_TEST_SEED=0` to save optional per-tick route reports. The trace reads
selected goal/path/movement state through test-only reflection and never changes
it. CI runs the behavioral assertions without writing optional trace files.
Five additional live squirrel controls check an enclosed nearer tree with an
accessible farther tree, the same nearer tree without its enclosure, the farther
tree alone, a route enclosed after walking starts, and an enclosed face with
another usable face. They share the per-tick observer and check which tree the
original squirrel reaches. Route closure verifies ground progress and body
clearance before adding the wall; invalid staging is a setup failure. Native
controls also require normal avoidance and berry tempting when no tree is
reachable, including known enclosed-tree threats. A stationary Mushroom fixture
has NoAI only to isolate squirrel avoidance; the squirrel keeps full AI, gravity,
collision and damage. Optional native traces include ordinary-goal positions,
path targets, reachability and per-process path identities. Repeated path
requests do not prove repeated full planning; vanilla can retain one cached path.
Three stepped live routes add a real one-block rise and drop at different approach
timings. The owner is moved outside the raised strip before blocks are placed,
and the trace must contain genuine airborne movement before tree contact. Normal
raised-platform travel is approach movement, not circling during a climb. Native
step controls require an uninterrupted selected approach and observed airborne
ticks; the native goal and live near-trunk distance metrics remain distinct.
Native squirrel save/load controls serialize the real entity with the matching
version's NBT API. With the trunk intact, the original UUID must resume healthy
clinging without fall damage. With the trunk removed before reload, no-gravity
must release and the same squirrel must demonstrate normal free fall and land.
The removed-tree control allows ordinary fall damage; no actor receives immunity
or healing. This proves entity serialization/recovery, not a client-world restart. A changed-lower-face control places a solid block below the original perched body before native serialization and requires full health, unchanged height and no move to another face. A top-log removal control after reload checks that the original support log still owns the perch. Four additional full-AI controls remove a remote ground log or the supporting middle log before/after native reload: both modes keep a still-supported perch and both release a missing supporting column. Modern native serialization asserts that the save/load problem collector stays empty. Artificial saved-flag boundary inputs place the initial squirrel just outside horizontal contact, above a log, or on a short column; normal native ticks must clear no-gravity, fall and land. These are rejection controls, not observed natural climbs. The live `yorkie-squirrel-restart` command separately checks a fresh real climb across a normal client-world saved restart, with optional lower-face placement.
Two live ascent-interruption controls place a solid block above the original
squirrel only after verified west-face climbing and body clearance, or retain the
same open route. They sample every native tick and require 40 healthy recovered
perch ticks within 300 ticks. Invalid staging is separate from a failed recovery.
Native controls repeat this change during ascent and below an established perch;
the latter must retain full health and height. Four controlled native sprint
attacks require empty-hand charge, actual reach/line of sight, damage and recovery.
The synthetic player fixture drives native player doTick once per world tick;
the squirrel uses full normal entity ticks. Separate controls keep an ascent
when its canopy opens or already-passed face changes, and retain a perched
squirrel when terrain below it changes. The attack assertions require newly supplied attacker-directed native momentum, climbing released on the first tick, movement away from the attacker by two ticks, and actual horizontal movement by ten ticks. A declared 16-block arena keeps the impulse away from the small template boundaries. Perched hits must accumulate ordinary native fall distance and may take only observed native landing damage; unrelated damage or healing fails. Immediate saved-hit controls also require their expected landing damage. Two controls save/load immediately after a real hit, preserving the hurt timer, momentum and original UUID. Four live command-driven hurt controls separately check both directions during ascent and while perched, including native velocity evidence, safe source reach, full normal AI, real falling and bounded re-clinging. These are controlled native damage commands, not client mouse attacks.
Successful matrix runs persist their original case observations before separately feeding
and healing the same tagged pet for inspection. The postRun record is maintenance,
not gameplay evidence; its failure cannot turn a case failure into a pass. Failed
or interrupted runs never receive this care.

The standalone `yorkie-smoke` also requires the exact copied save and a single local
Overworld player. Each summon uses fixed arena coordinates, checks the grass support
and air at that cell, then observes the new Yorkie's UUID, health and native ground
contact before interacting. Starting with a steep camera angle must produce the same
supported placement. For the night case, the runner waits for that same Yorkie to
settle into a grounded sit. It places the roof above the pet's native block position
and anchors every wall to that cell. Missing support, a misplaced spawn or a failed
shelter placement is a setup failure that retains its observations.
The smoke checkpoints original steps and, only after success, feeds/heals
the same tagged live pet for inspection. Raw observations stay unchanged; maintenance
has a separate verdict and preserves UUID, harness, leash, vehicle and native possessions.
Missing/dead/unverified fixtures and failed/interrupted runs are never repaired by care.

## Current Automated Coverage

Native client input has separate lifecycle and request tests. They cover exact
duration followed by a neutral tick, overlap, safe retry, stale cancellation,
context loss, wall timeout, shutdown, adapter failure and bounded unconfirmed
release. Harness controls reject wrong identity, unapplied native buttons and a
stalled server clock, and cancel by a known operation ID if acceptance is lost.
The [native input CLI](../tools/playtest-harness/README.md#bounded-native-client-input)
records actual input and displacement; accepting a key request alone does not
prove a walking or rowing scenario. The short dismount mode additionally proves
native Shift press/release, a client exit and the original server player on foot
with its shift flag released. A pending server acknowledgement, another vehicle
or missing source cannot pass on key acknowledgement alone. These controls do
not add matrix cases until explicit gameplay sequences use them.
Two server GameTests on both Java targets send native Shift input to a mounted
Survival player. When the press and release reach the packet handler before
riding ticks, the player stays on the original boat. When a riding tick sees
Shift held, the player dismounts and finishes with neutral input. The paired
checks reproduce the server scheduling mechanism examined in #85. To attribute
a failed real-client exit to that mechanism, use the ordered server packet and
riding trace for that attempt. A snapshot taken after key release can look the
same whether the server received the press or missed it.
The `jump` input mode holds the native jump key for 2–5 client ticks, optionally
with directional input. It requires a grounded, dry, on-foot, non-creative owner,
with no recent hurt, climbing or active effects. The native launch witness needs
an owned grounded press, upward velocity, airborne rise over 0.05 blocks and no
vertical collision at launch. A later rise after release cannot create that
witness. The starting client/server heights must agree within 0.125 blocks.
The server-origin snapshot must be fresh within one second, and a receipt's
server observation interval must fall inside the recorded input ownership window
to confirm accepted airborne rise. Later reads cannot supply missing proof.
Minecraft accepts player movement packets; this server observation confirms its
accepted position, rather than separately computing player physics. The driver
retains both observations even if the player later lands. A safe landing and any
later collision still need scenario assertions. Read-only player ground/water,
climb/effect/hurt state, crouch/pose, collision, step-height, velocity and precise
position fields help diagnose blocked movement.

Nearby living-entity snapshots also retain native air, accumulated fall distance,
hurt timer and recent damage type for diagnosing a health change. These fields
do not change damage rules, and unavailable retained history cannot identify the
cause of an older hit.

NARwhal Together:

- target cycling selects the first target when no previous target exists
- target cycling advances to the next target
- target cycling wraps back to the first target
- target cycling recovers when the previous target left the game
- empty target lists are rejected

Mushroom the Yorkie:

- live Modrinth bridge smoke covers duplicate-claim blocking, treat taming, sit/follow, harness on/off, lead gating, exact toy/player-food effects, sheltered sleep/wake, dog food/water bowl consumption, same-day bowl refill rejection, outdoor potty relief, cleanup, screenshot capture, and lead attach
- live Modrinth home-and-squirrel bridge scenario covers doghouse sleep and lighting, squirrel tree seeking, chase start, the exact 30-second give-up, the tree-less 24-block safety recall, and focused screenshots
- live Modrinth bridge visual sweep captures sitting, leash, sleep, water, fetch, flying, bowl, wants-outside, passive chase, and hostile defense screenshots for gallery review
- live Modrinth bridge biome scout records seed, coordinate, biome, water/tree/height signals, and review screenshots for real-worldgen Yorkie staging locations
- live Modrinth bridge natural gallery stages saved real-biome coordinates and captures outdoor sitting, leashed, water, fetch, flying, bowl, chase, and hostile-defense gallery screenshots
- default pet needs
- save/load value clamping
- treat effects
- indoor need ticking
- hungry potty acceleration
- sitting energy behavior
- outside potty drain and mood boost
- indoor potty warning mood penalty
- wake-up spawn policy for respawn and extreme modes
- spawn-mode config parsing defaults
- structure scent lead-point, found-distance, wait-for-owner/return-to-owner policy, and nearby default range
- domestic care policy for one bowl meal per day and bowl-gated hunger prompts
- pet-needs effects for bowl meals, normal player food, water, toy play, food bar display, and starvation state
- lost-Mushroom recovery policy after a full Minecraft day away from the owner
- daily outdoor relief state and saved passive-mob calm memory
- headless GameTests verify native carried-toy save/load, named item components, whole-stack return, repeated interruptions without duplication, guaranteed real-toy drops after environmental death, and real-versus-free-copy custody across owner mode changes, and full/partial creative-inventory wait-and-resume behavior
- saved-restart live runner checks the ball, chew toy, or bone across a normal client shutdown and relaunch, including player/carrier identity, jar hashes, and inventory/ground/held-item conservation
- headless GameTest verifies Mushroom's custom entity can spawn in a Minecraft test world

Cops and Robbers:

- live Modrinth bridge smoke covers item registration, all core Cops entity registrations, cruiser mounting, mounted cruiser robber capture, jail dropoff, jailed robber state, and screenshot capture
- live Modrinth bridge structures smoke covers real kit item use, generated station/fire station/bank block signatures, teller and fire crew spawning, robber vault theft, firefighter extinguishing, mounted fire truck water-cannon extinguishing, and screenshot capture
- live Modrinth bridge visual sweep captures clean mob skin, vehicle, police station, fire station, bank, and overview screenshots for visual regression review
- cruiser flight lift input clamps to the server-authoritative control range
- non-finite cruiser lift input becomes neutral before it can affect motion
- cruiser reverse and strafe controls use reduced handling multipliers
- captured robber counts clamp to the cruiser capacity
- capture/release count transitions do not overflow or go negative

Root layout validation:

- root `src/` does not exist
- every mod has `src/main/java`
- every mod has `src/client/java`
- every mod has `src/main/resources/fabric.mod.json`
- Gradle `mod_id` matches `fabric.mod.json`
- mod IDs are unique
- declared icons exist
- declared entrypoint classes exist
- duplicate translation keys are rejected
- non-Minecraft item model textures must exist

Quality gates:

- source text cannot have CRLF line endings, trailing whitespace, or missing final newlines
- Java files warn over 300 lines and fail over 500 lines
- common/server source cannot import client-only classes
- public declarations need Javadocs unless they override Minecraft/Fabric APIs
- Javadocs must generate successfully

Good future GameTests:

- Mushroom spawn egg creates the custom entity
- Yorkie treat tames Mushroom
- owner can toggle sit/follow
- non-owner cannot command Mushroom
- NARwhal payload registration does not fail on startup
- Cops and Robbers spawn eggs create custom entities
- police station, fire station, and bank kits place expected structures
- cruiser driver controls mutate only the currently controlled cruiser
- bank robbery/capture/recovery flow works in a real server world

## Manual Acceptance Checks

NARwhal Together:

- [ ] Minecraft 1.21.11 launches with Fabric API and NARwhal Together.
- [ ] The server or LAN host has the same NARwhal Together JAR as every client.
- [ ] With two players online, each player can teleport to the other.
- [ ] Teleporting works without operator permissions.
- [ ] Teleporting between the Overworld, Nether, and End works.
- [ ] Repeated uses cycle through three or more players alphabetically.
- [ ] Spectators are skipped.
- [ ] No errors attributed to `narwhal_together` appear in the latest log.

Mushroom the Yorkie:

- [ ] Minecraft 1.21.11 launches with Fabric API and Mushroom the Yorkie.
- [ ] The Mushroom spawn egg creates a small Yorkie entity.
- [ ] Repeated Mushroom spawn egg clicks do not create duplicate Mushrooms for the same player, including rapid creative clicks before interacting with the first one.
- [ ] Mushroom renders with pointy ears and no missing texture.
- [ ] Yorkie treats tame and feed Mushroom.
- [ ] Mutton + two bones crafts 8 Yorkie Treats.
- [ ] Creative inventory has a Mushroom the Yorkie tab.
- [ ] After a successful night in a bed, Mushroom appears near the bed already tamed.
- [ ] Empty-hand owner interaction toggles sit/follow.
- [ ] Empty-hand owner interaction shows Mushroom's food bar.
- [ ] Mushroom follows closely enough to feel like a tiny companion.
- [ ] If Mushroom enters a boat, creative flight does not trap him; owner empty-hand interaction pops him out.
- [ ] Yorkie Harness can be put on and removed by the owner without losing the item.
- [ ] A tamed, following Mushroom can catch a nearby surface structure scent, show kid-readable follow/lost/found messages, come back when the player loses him, lead close enough to stay visible, and celebrate at the destination.
- [ ] In creative mode, a tamed Mushroom does not start structure scenting, but still follows, sits, accepts treats, and uses creative flying support.
- [ ] Three copper ingots in a V shape craft a Dog Bowl; Dog Bowl plus Yorkie Treat creates a Dog Food Bowl; Dog Bowl plus Water Bucket creates a Dog Water Bowl.
- [ ] Mushroom eats one placed Dog Food Bowl per Minecraft day, drinks one placed Dog Water Bowl per Minecraft day, and each filled bowl becomes an empty Dog Bowl.
- [ ] Owner can feed Mushroom normal edible player food, and his food bar improves.
- [ ] Mushroom's food bar drains while following and drains much more slowly while sitting.
- [ ] Mushroom can starve only while the owner is nearby enough to care for him.
- [ ] A lost loaded Mushroom that has not been near the owner for a full Minecraft day returns to the player's bed after successful sleep when not already near the bed.
- [ ] Mushroom only whines for food when at least one dog bowl has been placed nearby and no filled food bowl is available.
- [ ] At night indoors, Mushroom walks to a nearby Dog Bed before curling up.
- [ ] At night, Mushroom walks fully into a nearby Mushroom's Doghouse, remains visible through the doorway, and curls up under its warm light.
- [ ] At night, waking Mushroom and then ordering him to sit leaves him seated without floor-shuffling.
- [ ] During daytime, Mushroom can rarely do a short bum-shuffle while not ordered to sit.
- [ ] When Mushroom needs outside, he relieves himself once per Minecraft day after a few seconds under open sky.
- [ ] In a cave base with a closed door, Mushroom circles the door; with an open reachable path, he searches toward outside instead.
- [ ] With debug messages enabled, the baseline state wraps into readable chat lines and outdoor relief emits `potty_relieved`.
- [ ] Calming peaceful-mob barking with a treat makes nearby passive mobs stop triggering repeat barking.
- [ ] A squirrel continually seeks a nearby reachable tree; Mushroom barks and chases it for no more than 30 seconds, then gives up without immediately restarting.
- [ ] The Squirrel Spawn Egg has its own russet, cream-speckled, bushy-tail artwork rather than reusing Mushroom's egg.
- [ ] Squirrels naturally spawn in small groups on valid peaceful-animal ground in biomes that already spawn rabbits, foxes, wolves, ocelots, pandas, or parrots.
- [ ] If a squirrel has not found a tree and gets more than 24 blocks from the player, Mushroom gives up early and returns instead of following it farther away.
- [ ] Right-clicking with a Yorkie Ball, Yorkie Chew Toy, or vanilla Bone throws it like a soft snowball; Mushroom fetches it and returns it near the owner.
- [ ] Mushroom starts chasing a thrown toy quickly, without a multi-second pause.
- [ ] Dropped Yorkie Balls, Yorkie Chew Toys, and vanilla Bones are all fetch targets, even when dropped close to the owner.
- [ ] Mushroom picks up one toy per fetch and does not immediately re-fetch the same toy he just returned.
- [ ] Survival fetch returns one toy to the owner's inventory; creative fetch completes without spawning extra duplicate toys.
- [ ] Mushroom fetches toys floating in open water, but ignores toys that are submerged or trapped in water under a low platform with no air block.
- [ ] In survival, Mushroom barks and gives up instead of jumping off a high ledge for a toy; in creative, he can still use flight support to fetch it.
- [ ] If Mushroom reaches an edge or ledge and cannot path to the toy, he barks briefly and gives up instead of staring indefinitely.
- [ ] Using the Yorkie Ball or Yorkie Chew Toy on Mushroom plays a happy toy interaction without consuming the toy.
- [ ] No errors attributed to `mushroom_yorkie` appear in the latest log.

Cops and Robbers:

- [ ] Minecraft 1.21.11 launches with Fabric API and Cops and Robbers.
- [ ] Creative inventory has Cops and Robbers items and spawn eggs.
- [ ] Police cruiser can be driven and responds to lights and siren controls.
- [ ] Creative-only cruiser flight and tricks are unavailable to non-creative players.
- [ ] Bank, fire station, and police station kits place their expected structures.
- [ ] Robber capture, jail release, and gold recovery messages are understandable.
- [ ] Fire truck and fire response behavior do not spam logs or chat.
- [ ] No errors attributed to `cops_robbers` appear in the latest log.

### Parkour in the skill dojo

Run generated courses through `tools/mushroom-dojo/dojo.py run --mode fixed --drill parkour`.
Use `--state` for the evidence directory and `--seed` plus `--level` to replay a course.
A session generates a new layout for each try. Put `--dog` in a separate session to measure
Mushroom's native follows, falls, teleports, and reunion. The player and companion versions are assisted.

The native course awards progress only after landing at the next obstacle in order. Falling
returns the player alive to the last gold checkpoint. Scoring combines obstacles cleared,
completion time, and falls. The HUD and Multiverse show the same live progress.

Run comparative parkour sessions with the production and candidate commits, using the same
platform, seed, level, number of tries, input bridge, frame cap, and HUD settings. Pass their separate
`results.jsonl` files to the existing Java gate through
`--parkour-evidence BASE_JSONL CANDIDATE_JSONL`. The gate requires a positive paired result
on at least 12 distinct course fingerprints before running the full natural S0–S8 guard suite and checking the declared improvement.
Use the existing Dojo annealing mode to explore shared agility parameters before confirming
changes with the exact committed profiles. Applying these inputs to natural Survival is a
separate candidate with its own transfer gate.


### Training curriculum and natural transfer

The Dojo catalogue lists the 30 movement, gathering, crafting, combat, survival,
and companion drills. The existing Dojo runner accepts the catalogue IDs through
`--drill`. Fixed sessions replay a course from the revision, seed, arena key, and
level. The new lessons measure server-side outcomes through the same Survival
inputs that the bot uses. Rehearsal starts are assisted.

Drills with distinct approaches use a categorical setting alongside their numeric
settings. Hot search samples unmeasured approaches and keeps the best observed
profile for each approach at each level. Each native try records the approach,
session seed and arena key. Confirm a saved alternative with `--mode confirm`
and `--champion` JSON. The confirmation records both approach labels and the
keys of the arenas that matched in both arms.

Public sessions with `MUSHROOM_DOJO_VARIETY=1` draw start conditions from the
session seed, arena key and level. Applied conditions appear in each try's
`start_conditions` receipt and in the Multiverse Dojo's recent-try filters.
The receipt keeps the recipe seed for replays. Both arms must match the
start conditions as well as the arena fingerprint. The drill keeps its
required kit and scripted objectives. The private gate uses its sealed starts.

Curriculum progress requires at least 12 distinct, fixed production courses at a
level and at least 90% completion. Progress and belts are tracked per skill and
lane. The existing hourly factory scheduler can offer one bounded practice batch
per idle lane. It uses recent scored natural failures to select the skill and
lets queued gates claim capacity first. Settled failures at a level guide the
next bet instead of consuming repeated practice on the same revision.

The assisted Java horse drill uses Survival controls to tame, saddle, and ride a
wild horse to a marker with the original Mushroom following on foot. Its server
receipt records an alert to the unfamiliar horse and any pursuit command issued
after the owner mounted it. Server GameTests check the mount
transition during a running-goal tick, an alert to a different animal, and
respect for the owner's sit order.

Once the production pin includes the curriculum, the factory selects the most
relevant practice drill and a related guard where available. It runs exact-SHA
matched preflights and forwards their receipts to the existing gate as
`--dojo-evidence BASE_JSONL CANDIDATE_JSONL`. Multiple uses add guard drills.
The gate requires a Dojo gain, rejects measured guard-drill regressions, and
still requires a declared improvement and the full natural S0–S8 guard suite
before promotion. The Multiverse Dojo chart shows every skill, and the memo
highlights the current focus and its belts.

### Skills-first capacity

When the Mac and Linux pool config sets `bench_work_mix` to 60% Dojo, 25%
exams, and 15% exploration, admissions use the same host leases and disk and
memory checks. With eight Mac leases and eleven Linux leases that rounds to
5/2/1 and 6/3/2. A role can borrow an idle seat with no waiting owner. A loan
is reconsidered after the admitted trial. Running trials finish normally.

Each practice wave fills the Dojo seats in curriculum order. Core movement
comes first, then gathering and crafting, combat, and survival habits. The
phase changes after each skill has native baseline coverage. Higher levels
still require mastery, and deterministic failures feed candidate work. A
matched Dojo gain makes a candidate eligible for the separate full S0–S8 exam.

### Dojo practice under load

Run a disposable comparison on a revision containing the practice instrumentation.
For example, run a walk with delayed inputs using the Linux worker pool.

    python3 tools/mushroom-bench/dojo_robustness.py "$MUSHROOM_QA_HOME" linux "$(git rev-parse HEAD)" walk 500000000 --axis input-jitter --count 4

Each comparison uses three separate launches with the same build, bridge, seed,
level and arena keys. A clean run comes first, followed by the perturbation and
another clean run. Omit the axis for a deterministic draw from the seed. Choose
`input-jitter` for 40–120 ms of delay before each player action, `tick-spike`
for a 160 ms integrated server stall at the start of each attempt, `low-fps`
for a 20 FPS cap, or `distance` for four render and five simulation chunks.
Natural walk, log and survive drills also accept `chunk-load` to delay requests
for unloaded terrain by 100 ms during site selection. A cap measures the configured
limit. It does not measure achieved frame rate.

Multiverse shows clean, perturbed and restored scores together for each drill.
Inspect the three arms under `dojo/<drill>/robustness` in the QA home. Missing
measurements, mismatched terrain fingerprints and settings that fail to recover
invalidate the comparison. These runs do not award belts or feed the paired gate.

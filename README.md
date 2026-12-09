# Replaying the OWVosB companion regroup

A public Mac Java 1.21.11 Survival trace recorded the player standing three blocks above the original Mushroom at 21:19:06.297Z on December 8, 2026. The [-35,28,1357] upper tunnel was separated from the dog by a copper floor. The visual incident tracks three trials that all reached the End portal room. [Original visual reviews and frames](https://github.com/alicon/minecraft-mods/issues/553#issuecomment-7537932934) · [Incident #728](https://github.com/alicon/minecraft-mods/issues/728)

| Native regroup from the recorded pose | Travel requests | Seconds | Final gap | Walkable route from dog to owner |
|---|---:|---:|---:|---|
| Main 7b5c1f0e | 41 | 27.18 | 2.24 blocks | No |
| Candidate ea6e65cd | 3 | 11.42 | 1.46 blocks | Yes |

These two native runs entered the regular companion regroup function in isolated single-player clients. Both used the original public seed, local terrain reconstructed from the block survey, the recorded pose, original dog identity, 11 dog health, 20 player health and an iron pickaxe with 71 damage. Each client used gameplay inputs through its own loopback bridge. The candidate opened a stair and crossed three different blocks. The control repeatedly walked between the same two blocks and returned with a wall still separating the pair. The JSON receipts contain every requested destination and resulting position. The PNGs are the client’s original end frames.

The first-decision receipts isolate route selection. On its first request main stayed at Y=28. An intermediate build could descend but left a wall between the player and dog. The completed stair opened a traversable passage. The first-decision tests used the public start’s full-health dog. The table uses the separate regular-entry runs with the recorded 11 dog health.

## Deterministic decision check

From this evidence directory, run the following against a checkout of the gameplay revision.

```sh
node replay.mjs /path/to/minecraft-mods
```

The public observation and local survey are in `public-decision.json`. The script supplies these blocks and simulates successful inputs to test the planner. Native input, collisions and the walkable connection are verified separately in the receipts. Main 7b5c1f0e and the frozen #301 candidate 2a5e260e both produce zero moves and fail the connection assertion. Revision ea6e65cd reaches a verified connection after three moves. On the original trace, the postmortem counted six arrivals at [-36,28,1357] in 30.5 seconds.

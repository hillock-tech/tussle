# Board read benchmark

This guide is for maintainers comparing coordination changes before rollout. Run from the repository root after installing the locked dependencies. This command saves the aggregate diagnostics locally under the ignored build directory.

```sh
mkdir -p dist && node_modules/.bin/tsx --test --test-reporter=tap tests/board-benchmark.test.ts > dist/board-benchmark.tap
```

All ten cases run in the normal test suite. The fixture uses temporary SQLite files, authenticated loopback MCP clients and scripted agents. It calls no model, reads no session logs and uploads nothing.

## What to compare

The compatibility arm calls zero-argument `list_tasks` and uses the schema from `f425dbe3c946a8b65e2af860a11028240c3f0c22`. The test pins its byte totals so a change in the baseline is visible. Version 1 reads the agent's own view one card per page to stress pagination. The reviewer retrieves evidence by ID twice. Each agent keeps separate direct and peer views. The test checks that private review text stays out of direct responses.

Seed 2 fixes the UUID prefix. Sequential card numbers determine owners in roster order. Nonempty boards contain five active cards, one dependency and a growing completed backlog. Each run starts with pre-migration rows, repeats reads without changes, and applies five transitions to one card. A reviewer checks the mix version, requests a change at 0:42 and reviews the new reference before approval and completion. The test checks the exact transition history. It closes and reopens the database, server and clients, discards all views and verifies that recovery snapshots equal the replayed views. The empty case measures idle overhead.

## Reading the counters

- `bytes` sums UTF-8 response text, serialized tool name and arguments, and one tool definition per agent per connection. This includes retries, evidence, pagination and recovery. HTTP and JSON-RPC framing, writes, other tools and conversation history are outside the measurement.
- `emptyReads` counts responses with no cards or removals. `duplicateDeliveries` counts card rows returned on unchanged retries. These are board deliveries. Peer message scheduling is outside this fixture.
- `turns` counts scripted initial, review, revision and completion turns. The test fails on a missed verification step. A failed run emits partial counters and fails CI. Idle runs have no completed goal.
- `firstActionMs` measures time from opening the seeded board to the first submission. `elapsedMs` includes recovery and verification. Both reflect local execution and vary with load.
- `estimatedTokens` uses a rough four UTF-8 bytes per token, rounded up per run. There is no provider tokenizer or billing data. `providerTokens` remains null. End-to-end model cost, latency and success rates remain unknown.

The gate requires at least 80% fewer total board read bytes on each 1,000-card case. In local runs the scoped arm saved over 99% there, and 65% or more at ten cards. **Empty boards cost more** because the compatibility response is just an empty array and version 1 adds a schema and revision envelope. Use the diagnostics to compare small cases separately. The compatibility path remains available by omitting all arguments.

### Small boards and the rollout gate

The following local sample includes schema costs. Empty boards used about 5.6 times as many bytes with version 1. Ten-card cases saved about 70–74%. The CI threshold applies only at 1,000 cards. Use the current TAP output for exact totals after schema changes.

| Agents | Cards | Compatibility bytes | Scoped bytes |
| ---: | ---: | ---: | ---: |
| 2 | 0 | 1,272 | 7,112 |
| 3 | 0 | 1,908 | 10,668 |
| 2 | 10 | 60,831 | 18,452 |
| 3 | 10 | 85,853 | 22,080 |
| 2 | 1,000 | 5,904,531 | 18,452 |
| 3 | 1,000 | 8,332,163 | 22,080 |

## Coordination cost per verified goal

The coordination test runs two scripted agents through the session store, room, peer delivery and authenticated MCP server. Both arms use the same installed tool schemas and ten completed cards. Only the board read arguments and the resulting need for detail reads differ. This isolates the effect of switching clients to scoped reads on the current harness.

Each arm attempts two goals. One completes after independent review. In the other, the fake provider denies the review write. The card must remain in review with no retry or completion. Both runs trigger the room's compaction events and deliberately discard the first snapshot. The scoped client checks that a wider-board cursor fails in its personal view. After compaction, it retries the cursor in its original scope and separately tries the previous revision. Both must request a fresh snapshot. The reviewer obtains a fresh context and snapshot, checks the criteria and opens the synthetic evidence before deciding. This exercises client recovery after memory loss. Native provider compaction is simulated.

The diagnostics count serialized tool definitions, tool calls, MCP content blocks and prompt bytes delivered to the fake adapters. They also report turns by cause, time to create the first card and elapsed time through the terminal outcome. The token estimate divides total bytes across **both attempts** by four and then by verified successes. One denial is intentional, so the 50% completion rate checks scenario parity. It cannot predict real provider performance. Unexpected failures fail the test. Only aggregate diagnostics persist after the temporary session directories are removed.

## Lost pages and duplicate delivery

A separate test repeats the two- and three-agent board matrix for both visibility modes. Each reader loses the second page of a delta. An agent then claims a card from the first page. The test retries the lost page twice before advancing the revision, applies the concurrent claim and compares each recovered view with a fresh snapshot. These injected retries stay outside the pinned byte comparison.

## Existing databases and retention

Before upgrading, stop all Tussle processes that share the workspace. Opening the task board upgrades `.tussle/tussle.db` in place across all saved sessions. Existing cards keep their UUIDs. Cards without a revision start at zero and receive a stable number within their session. Start each client with a fresh snapshot.

Tussle **preserves full task event and review history by default**. On first upgrade, SQLite records all-time event and submission counts in `task_totals` and keeps them updated on every insert. Databases previously opened by 0.3.0 have their automatic trimming triggers removed on open unless you configure retention limits, though records 0.3.0 already trimmed can only be recovered from a pre-upgrade backup. Detail reads still show up to 12 events and six review records, and `historyTotal` counts all events since creation.

To cap stored history per task, set optional positive integer limits in `~/.config/tussle/config.json`, for example `"retention": {"events": 128, "reviews": 32}` (omit a key or set it to `null` for unlimited). When a cap is set, SQLite trims older records and installs a trigger to maintain the limit in a single transaction, while submission numbers continue increasing across pruning and restarts. Back up `.tussle/` before enabling caps if you need to keep pruned text, keep backups private, and avoid running older binaries against a capped database because they may count submissions from retained events alone. Retention applies to task history only and leaves card state, decision records and shared artifacts intact.

## Rollback

Keep scoped reads opt-in until replay, visibility, evidence and outcome checks pass. If a client loses context or receives a stale cursor error, clear its saved view and fetch a fresh version 1 snapshot without `since` or `cursor`. Apply all pages before saving the new revision.

To disable scoped reads, discard the client's saved revisions, cursors and cached cards. Send `list_tasks` with an empty argument object and consume the legacy array on each read. Preserve the direct and peer visibility rules. No database downgrade or deletion is needed. Confirm the zero-argument path with the compatibility cases above before re-enabling incremental reads.

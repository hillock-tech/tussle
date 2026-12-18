# Board read benchmark

Run from the repository root after installing the locked dependencies. This command saves the aggregate diagnostics locally under the ignored build directory.

```sh
mkdir -p dist && node_modules/.bin/tsx --test --test-reporter=tap tests/board-benchmark.test.ts > dist/board-benchmark.tap
```

The same eight cases run in the normal test suite. The fixture uses temporary SQLite files, authenticated loopback MCP clients and scripted agents. It calls no model, reads no session logs and uploads nothing.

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

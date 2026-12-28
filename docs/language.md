# The SyncVibe language

A `.sync` file is a Vibe module with five contextual declarations at top level. Ordinary TypeScript and Vibe expressions, imports, schemas, effects, `data` and `match` pass through. Custom declarations export their bindings. Use separate lines for block headers, fields, operation returns and closing braces. The empty `sync` block occupies one line.

## Document and operations

```ts
schema Stage = "draft" | "released"
document Release {
  id: key string
  author: immutable string
  stage: lww Stage
  score: counter
  channels: orSet<string>
  reviewers: mvRegister<string>
}
mutation endorse(weight: number) on Release {
  return inc("score", Math.max(1, weight))
}
query popular(threshold: number) on Release -> boolean {
  return state.score >= threshold
}
sync ReleaseSync on Release {}
```

Each document generates a snapshot interface, a strategy map (`ReleaseSpec`), a `schema data` union (`ReleaseOp`), a wire schema (`ReleasePacket`) and a factory (`openRelease`). Use JSON-compatible schema types. Payloads use the schema's in-memory representation and must round-trip through JSON unchanged.

| Field | Mutation verbs | Initial value | Projection |
| --- | --- | --- | --- |
| `key T`, `immutable T` | initialize once outside mutations | absent | first by HLC |
| `lww T` | `set` | absent | last by HLC |
| `counter` | `inc`, `dec` | 0 | sum of unique positive and negative deltas |
| `orSet<T>` | `add`, `remove` | [] | distinct live values in canonical JSON order |
| `mvRegister<T>` | `write` | [] | live sibling values in HLC order |

Use `db.apply({ _tag: "init$id", value: "r1" })` to initialize a key. A second local initialization fails. Coordinate initial identity before forking replicas. Concurrent initializations resolve to the smallest HLC. The caller routes each record to its own log. The key field has no routing side effects.

A mutation is a pure proposal constructor. `endorse(3)` yields `{ _tag: "inc$score", value: 3 }`. `db.apply(endorse(3))` stamps, validates and appends it synchronously and returns its packet. Keep each `return verb("field", expression)` on one line. Use nonnegative safe integer deltas. Accumulation uses bigint internally and the public snapshot uses number, so keep totals within the safe range.

`popular(db, 4)` is a cold Effect Stream. The generated VIP-21 `effect function*` projects the current snapshot followed by updates from each fresh batch. Ending the subscription releases its listener. Duplicate packets are silent. Synchronous subscribers can also use `db.subscribe(fn)`, which returns an unsubscribe function.

Subscribers receive an initial snapshot and then a separate snapshot for each committed batch. Edits inside a subscriber queue behind the current delivery. An exception during the initial callback cancels the subscription and reaches the caller. During updates, the replica logs callback failures with `console.error` and continues delivering the committed edit. Payloads containing a Date, Map or Set fail with `Non-JSON operation`.

## Conflict resolution

`merge display(names: readonly string[]): string {` starts an ordinary typed function. The [board resolver](../examples/kanban.sync) classifies zero, one and many siblings with `data Choice` and exhaustively matches them. Display is a projection. To reconcile, apply a fresh `write` after receiving the siblings. Another concurrent write still survives.

## Transport and storage

`ReleaseSync` is a VIP-57 schema service with `exchange(batch)` accepting and returning readonly packet arrays. `ReleaseSyncLive(db)` provides a local layer. The service merges the incoming log and returns the full sorted history. Retry safely after losing a response.

- [Worker implementation](https://github.com/roninjin10/syncvibe/blob/main/test/storage.vibe) exports the live layer as default. [Pool](https://github.com/roninjin10/syncvibe/blob/main/test/pool.vibe) imports it with `with { type: "worker" }` and provides `ExperimentalNodeRpc.layer`. Use one worker per database writer. The integration test closes the pool and requests the log from a fresh worker.
- For a remote peer, provide `Experimental.Rpc.serve(ReleaseSync)` with the live layer and an Effect RPC server protocol. Supply `Experimental.Rpc.client(ReleaseSync)` with its matching client protocol and serialization at the caller. Transport, authentication, record routing and authorization belong to the host. The demo exchanges logs within one page.
- `sqlite(path, recordKey)` implements the typed Store interface using Node SQLite, a strict table, WAL, JSON validation and a composite primary key. Each batch commits before becoming visible. Reopening replays packets and restores clock bounds. Close the store when done. Without a store, state lives in memory.

## Why replicas converge

Assume honest writers with unique persistent node IDs, one writer per identity, finite valid JSON operations, identical schemas and eventual delivery of every accepted packet to every live replica. An injected `clock` supplies nonnegative integer milliseconds. A local timestamp advances to physical time or increments the logical counter at the greatest observed timestamp. The lexicographic triple `(ts, counter, nodeId)` identifies one immutable packet. An identity collision with a different payload fails.

1. Represent a history as a finite map from triples to packets. On valid histories, merge is set union of graph entries. Union is associative, commutative and idempotent. Sorting by the triple and canonicalizing object keys gives one serialization for each map.
2. A rejection adds a permanent record naming a proposal. Exclude rejected values from the projection. A remove records the observed live add IDs for the value. A register write records the sibling IDs it supersedes. An accepted write also supersedes ancestors reachable through rejected writes. For sequential writes A, B, C, rejecting B leaves C alone. Rejecting C alone restores B. Subtract observed IDs even when the covering packet arrived first. Unobserved concurrent adds and writes survive. Recompute from accepted operations on rollback, retaining subsequent edits and peer changes.
3. Registers choose deterministic extrema, counters sum each signed delta once, and sets and siblings have deterministic ordering. Equal maps therefore give byte-identical JSON snapshots. Partial delivery can temporarily expose different projections.
4. Local operations terminate without awaiting a peer. After quiescence and eventual delivery every replica has the union, so all snapshots agree. A permanent partition prevents eventual delivery. No scheduler can guarantee liveness without communication.

The log retains history and reversal records indefinitely. Full synchronization, projection and replay scale with history size. Compaction needs a separate causal stability protocol. This implementation trusts peer contexts and rejection authority. It provides no Byzantine fault tolerance.

## Compiler and CLI

`import { lower } from "syncvibe/lower"` accepts `{ fileName, source }` and returns `{ code, diagnostics, segments }` synchronously. VIP-84 is a proposal. The CLI writes temporary sibling `.sync.vibe` files exclusively, runs pinned Vibe and removes them on exit. Lines correspond one-for-one. Copied spans use one-based line and column offsets. Diagnostics in generated text fall back to column one.

| Code | Fix |
| --- | --- |
| SY1001 | Give each field a unique name and explicit strategy |
| SY1002 | Reference a document and field declared in this module |
| SY1003 | Return an allowed operation on a mutable field |
| SY1004 | Use unique declaration names |
| SY1005 | Inject time or entropy instead of direct Date.now or Math.random calls |

The deterministic check covers direct calls. Audit aliases and imported helpers separately. Standard Vibe checks handle payload types, result types and exhaustive matching.

Run `node bin/syncvibe.mjs COMMAND examples/kanban.sync` from an ESM project root. `lower` prints Vibe, `check` runs `vibe --noEmit`, `build` emits JS, declarations, `.d.vibe.ts` and standalone HTML under `dist/`. `demo` additionally renders a Chromium PNG with Playwright. Set `CHROMIUM` to an existing executable if needed. `prompt` takes no files. `verify` compiles and executes trusted modules, generates schema operations and checks the reference engine for each document. It does not infer application-specific business invariants. See [the campaign](../src/verify.mjs) for budgets, simulated delays, packet duplication and healing.

## Tested diagnostic

<!-- smithers:examples -->
- A counter cannot be overwritten with a set operation. The compiler reports `SY1003`. [Test](https://github.com/roninjin10/syncvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests 88635b483705bed3ad07ce4a2257a763c5a415581cc0fab520b7118fbfb3abb4 -->
<!-- /smithers:examples -->

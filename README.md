# SyncVibe

[![CI](https://github.com/roninjin10/syncvibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/syncvibe/actions/workflows/ci.yml)

Write a replicated document in VibeLang. Choose how each field merges, apply edits offline, then exchange operation histories in any order. SyncVibe compiles `.sync` modules with VibeLang 0.0.16 and Effect 4.2.1.

```ts
document Issue {
  title: lww string
  votes: counter
  labels: orSet<string>
  assignee: mvRegister<string>
}
mutation vote(by: number) on Issue {
  return inc("votes", by)
}
query score() on Issue -> number {
  return state.votes
}
sync IssueSync on Issue {}
```

## Try the board

Use Node 26.15.1 in a development environment.

```sh
npm ci
npm run check
npm run build
npx playwright install chromium
node bin/syncvibe.mjs demo examples/kanban.sync
```

Open `dist/examples/kanban.sync.html` directly. The self-contained page runs two independent in-memory replicas. Click **Online** on both to disconnect them. Press Enter to commit a title, vote on each side and click a label to remove it. **Reconnect & Sync** exchanges the logs. Reloading resets the experiment.

To try the cart after `npm run build`, open `dist/examples/cart.sync.html`. Change the coupon on one client and press Enter. Type an item in **+ Add** on the other client and press Enter. Both carts show the new coupon and item while connected.

### During the partition

Ada votes once and removes Mobile. Ben votes three times, removes Design and adds Mobile again. Both edit the title and claim the issue.

![Two offline clients with different titles, votes, labels and assignees](docs/evidence/offline-diverged.png)

### After reconnection

Ben's later title wins. The four votes survive, as does the concurrent Mobile add. Both assignments remain visible until someone clicks **Assign me** again.

![Two connected clients with identical snapshots and 15 operations each](docs/evidence/converged.png)

## Use a durable replica

```js
import { openIssue, vote } from "./dist/examples/kanban.sync.js"
import { sqlite } from "syncvibe/sqlite"

const store = sqlite("local.db", "SV-128")
const client = openIssue("laptop-7", { store })
const proposed = client.apply(vote(1))
console.log(client.read().votes)
client.reject(proposed) // append a replicated reversal if the edit is denied
store.close()
```

Each replica owns one document instance. Send `client.history()` to the corresponding peer and call `peer.receive(batch)`. Keep a stable unique writer ID and retain the log across restarts. See the [language and protocol guide](docs/language.md), [Kanban](examples/kanban.sync), [cart](examples/cart.sync) and [agent skill](SKILL.md).

## Verification

`npm run verify` runs these deterministic campaigns with seed 57. Each history case checks commutativity, associativity and idempotence together.

| Compiled schema | Experimental.Fuzz histories | Experimental.FuzzSimulation schedules | Result |
| --- | ---: | ---: | --- |
| Issue | 2,000 | 250 | Passed |
| Cart | 2,000 | 250 | Passed |

The simulations compare serialized histories and snapshots across three replicas after partition healing. These are bounded regression tests. The [convergence argument](docs/language.md#why-replicas-converge) explains the assumptions for arbitrary delivery order.

- `npm test` checks static diagnostics, source lines, runtime semantics, SQLite recovery, VIP-57 workers and VIP-21 streams. It also checks in-memory counter append p99 over 1,000 writes against 1 ms. Persistence, rendering and full-history reads have separate costs.
- `npm run evidence` runs the Chromium scenario after build, asserts the exact snapshots and fails on console or page errors. The PNGs above were captured at 2× scale inside Cloudflare.
- `node bin/syncvibe.mjs prompt` prints the coding skill.

MIT

## Tested diagnostic

<!-- smithers:examples -->
- A counter cannot be overwritten with a set operation. The compiler reports `SY1003`. [Test](https://github.com/roninjin10/syncvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests 88635b483705bed3ad07ce4a2257a763c5a415581cc0fab520b7118fbfb3abb4 -->
<!-- /smithers:examples -->

[Refresh this example](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the test.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci --ignore-scripts` once, then
`npm run --silent bench`. Each sample calls `lower()` from `syncvibe/lower` on
2 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject a document field
without a merge strategy (SY1001 at 2). The JSON names the failing input in
`rejected`. A missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).

---
name: syncvibe
description: Author and check .sync VibeLang documents, offline mutations, live queries, conflict resolvers and replicated SQLite operation logs.
---

# SyncVibe

Use Node 26.15.1 and a trusted ESM project. From this checkout run `npm ci`, then `node bin/syncvibe.mjs` with a command below. From an installed package use `npx syncvibe`. Read [the reference](docs/language.md) and start from [Kanban](examples/kanban.sync) or [cart](examples/cart.sync).

1. Allocate one replica per record and one durable writer identity per device. Keep records in separate storage namespaces. Never reuse a writer ID after losing its clock history.
2. Put each field on its own line. Pick `lww` for a replaceable value, `counter` for additive integer deltas, `orSet<T>` for membership, `mvRegister<T>` for explicit reconciliation and `immutable` or `key` for initialization.
3. Return one typed operation per mutation. Use a literal field name and standard Vibe expressions. Pass time and randomness as arguments. Keep I/O outside mutations and merge functions.
4. Use `query` for a projection of `state`. Handle absent registers and multiple siblings. Show conflicts using exhaustive `match`, then write the accepted resolution after observing the siblings.
5. Run `check file.sync`. Resolve SY1001–SY1005 before debugging Vibe types. Inspect `lower file.sync` at the reported line. Run `build file.sync` and import `dist/file.sync.js`.
6. Apply proposals locally, exchange complete histories, and replicate `reject(packet)` for denied proposals. Authenticate peers and enforce authorization outside the example service.
7. Run `verify file.sync` and preserve failing seeds. Add business invariants to scenario tests. In this checkout run `npm test` and `npm run build && npm run evidence`. Inspect both PNGs when changing the UI.

A passing campaign covers its generated cases. Keep the protocol assumptions in the guide intact when extending the runtime.

## Tested diagnostic

<!-- smithers:examples -->
- A counter cannot be overwritten with a set operation. The compiler reports `SY1003`. [Test](https://github.com/roninjin10/syncvibe/blob/main/test/docs.test.mjs#L23)
<!-- tests 88635b483705bed3ad07ce4a2257a763c5a415581cc0fab520b7118fbfb3abb4 -->
<!-- /smithers:examples -->

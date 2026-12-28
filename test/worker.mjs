import { Effect, Stream } from "effect";
import assert from "node:assert/strict";
import { exchange } from "../dist/test/pool.js";
import {
  openIssue,
  vote,
  rename,
  board,
  display,
  assign,
  IssueSync,
  IssueSyncLive,
} from "../dist/examples/kanban.sync.js";
const a = openIssue("offline");
a.apply(vote(3));
a.apply(rename("optimistic"));
const sent = a.history();
const validate = () => false;
const restricted = openIssue("restricted", { validate });
assert.throws(() => restricted.apply(vote(1)), /Invalid packet/);
assert.throws(() => restricted.receive(sent), /Invalid packet/);
assert.deepEqual(restricted.history(), []);
assert.throws(
  () =>
    openIssue("replay", {
      validate,
      store: { load: () => sent, append: assert.fail },
    }),
  /Invalid packet/,
);
const allowed = openIssue("allowed", { validate: () => true });
allowed.apply(vote(1));
assert.equal(allowed.read().votes, 1);
assert.throws(
  () => allowed.apply({ _tag: "set$status", value: "bogus" }),
  /Invalid packet/,
);
assert.deepEqual(await Effect.runPromise(exchange(sent)), sent);
assert.deepEqual(await Effect.runPromise(exchange([])), sent);
const b = openIssue("connected");
await Effect.runPromise(
  Effect.provide(
    Effect.flatMap(IssueSync, (s) => s.exchange(sent)),
    IssueSyncLive(b),
  ),
);
assert.deepEqual(a.read(), b.read());
const result = Effect.runPromise(
  Stream.runCollect(board(a).pipe(Stream.take(2))),
);
await new Promise((r) => setTimeout(r, 20));
a.apply(vote(1));
assert.deepEqual(
  Array.from(await result, (x) => x.votes),
  [3, 4],
);
a.apply(assign("A"));
b.apply(assign("B"));
b.receive(a.history());
assert.equal(display(b.read().assignee.sort()), "A + B");
assert.throws(() => a.apply({ _tag: "set$status", value: "bogus" }));
console.log(
  "VIP-57 SQLite worker restart, local layer and VIP-21 live query passed",
);

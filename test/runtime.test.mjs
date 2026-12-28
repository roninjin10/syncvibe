import test from "node:test";
import assert from "node:assert/strict";
import { replica, merge } from "syncvibe";
import { sqlite } from "syncvibe/sqlite";
import { Effect, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
const make = (id, store) =>
  replica(
    { v: "counter", t: "lww", s: "orSet", m: "mvRegister", i: "immutable" },
    id,
    { clock: () => 1, store },
  );
const send = (r, _tag, value) => r.apply({ _tag, value });
test("observed tags survive reordering, sibling writes, reversal and clock skew", () => {
  const a = make("a"),
    b = make("b");
  send(a, "add$s", "x");
  b.receive(a.history());
  send(a, "remove$s", "x");
  send(b, "add$s", "x");
  send(a, "write$m", "one");
  send(b, "write$m", "two");
  send(a, "inc$v", 4);
  const p = send(b, "dec$v", 2);
  a.receive([...b.history().reverse(), p]);
  b.receive(a.history());
  assert.deepEqual(a.read(), {
    s: ["x"],
    m: ["one", "two"],
    v: 2,
    t: undefined,
    i: undefined,
  });
  send(a, "write$m", "both");
  a.reject(p);
  b.receive(a.history());
  assert.deepEqual(b.read().m, ["both"]);
  assert.equal(b.read().v, 4);
  const c = make("c");
  c.receive(b.history().reverse());
  assert.deepEqual(c.read(), a.read());
  assert.deepEqual(merge(a.history(), b.history()), a.history());
  send(a, "init$i", "abc");
  assert.throws(() => send(a, "init$i", "other"));
  a.receive([{ ...p, ts: 999 }]);
  assert.equal(send(a, "set$t", "after").ts, 999);
});
test("apply returns the committed packet even if a listener changes the input", () => {
  const a = make("a"),
    b = make("b");
  const op = { _tag: "inc$v", value: 1 };
  a.subscribe(({ v }) => {
    if (v === 1) op.value = 2;
  });
  const packet = a.apply(op);
  assert.equal(op.value, 2);
  assert.equal(packet.op.value, 1);
  assert.deepEqual(a.history(), [packet]);
  b.receive([packet]);
  b.receive(a.history());
  a.receive(b.history());
  assert.deepEqual(b.read(), a.read());
  packet.op.value = 3;
  assert.equal(a.history()[0].op.value, 1);
});

test("retained storage rows cannot mutate live history", () => {
  const rows = [];
  const store = {
    load: () => rows,
    append: (batch) => rows.push(...batch),
  };
  const a = make("a", store);
  const packet = send(a, "set$t", { nested: { value: 1 } });
  store.load()[0].op.value.nested.value = 2;
  assert.deepEqual(a.read().t, { nested: { value: 1 } });
  assert.deepEqual(a.history(), [packet]);
});

test("SQLite restart, isolation and durable rollback", (t) => {
  const dir = mkdtempSync("/tmp/sync-");
  t.after(() => rmSync(dir, { recursive: true }));
  const open = (id = "1") => sqlite(dir + "/ops.db", id);
  let store = open(),
    a = make("a", store);
  const p = send(a, "inc$v", 10);
  send(a, "set$t", "offline");
  store.close();
  store = open();
  const b = make("a", store);
  assert.deepEqual(b.history(), a.history());
  b.reject(p);
  const zero = send(b, "set$t", -0);
  const live = b.read().t;
  assert.ok(Object.is(live, 0));
  assert.ok(Object.is(zero.op.value, live));
  store.close();
  store = open();
  const reopened = make("a", store);
  assert.equal(reopened.read().v, 0);
  assert.ok(Object.is(reopened.read().t, live));
  assert.deepEqual(reopened.history(), b.history());
  store.close();
  store = open("2");
  assert.deepEqual(store.load(), []);
  store.close();
  assert.throws(() => send(a, "inc$v", 1));
  assert.equal(a.read().v, 10);
});
test("Effect subscription and optimistic latency", async () => {
  const a = make("a");
  const values = Effect.runPromise(
    Stream.runCollect(a.changes().pipe(Stream.take(2))),
  );
  await new Promise((r) => setTimeout(r, 10));
  send(a, "inc$v", 1);
  assert.deepEqual(
    Array.from(await values, (v) => v.v),
    [0, 1],
  );
  const samples = [];
  for (let i = 0; i < 1000; i++) {
    let t = performance.now();
    send(a, "inc$v", 1);
    samples.push(performance.now() - t);
  }
  const p99 = samples.sort((a, b) => a - b)[990];
  console.log("in-memory inc p99 ms", p99);
  assert.ok(p99 < 1);
});
test("rollback restores observed tags and remote deliveries invalidate local context", () => {
  const a = make("a"),
    b = make("b");
  send(a, "write$m", "first");
  const p = send(a, "write$m", "second");
  a.reject(p);
  send(a, "write$m", "third");
  assert.deepEqual(a.read().m, ["third"]);
  a.receive([send(b, "write$m", "sibling")]);
  send(a, "write$m", "final");
  b.receive(a.history().reverse());
  assert.deepEqual(b.read().m, ["final"]);
  assert.throws(() => send(a, "set$t", NaN));
});

test("register writes supersede ancestors through rejected intermediates", () => {
  const a = make("a"),
    b = make("b"),
    replay = make("replay");
  send(a, "write$m", "A");
  const middle = send(a, "write$m", "B");
  const last = send(a, "write$m", "C");
  b.receive(a.history());
  b.reject(last);
  assert.deepEqual(b.read().m, ["B"]);

  a.reject(middle);
  assert.deepEqual(a.read().m, ["C"]);
  send(replay, "write$m", "sibling");
  for (const packet of a.history().reverse()) replay.receive([packet]);
  assert.deepEqual(replay.read().m, ["sibling", "C"]);
  replay.reject(last);
  assert.deepEqual(replay.read().m, ["A", "sibling"]);

  send(a, "write$m", "D");
  a.reject(last);
  assert.deepEqual(a.read().m, ["D"]);
});

test("conflicting batch identities leave state unchanged and permit a clean retry", () => {
  const a = make("a"),
    b = make("b");
  const initial = send(a, "inc$v", 3);
  const p = send(b, "inc$v", 7);
  assert.throws(
    () =>
      a.receive([
        p,
        { ...p, op: { _tag: "inc$v", value: 8 } },
      ]),
    /Conflicting HLC identity/,
  );
  assert.deepEqual(a.history(), [initial]);
  assert.equal(a.read().v, 3);
  a.receive([p]);
  assert.equal(a.read().v, 10);
  assert.deepEqual(a.history(), merge([initial], [p]));
});

test("orSet treats nested objects with reordered keys as one removable value", () => {
  const value = { a: 1, b: { c: 2, d: 3 } },
    twin = { b: { d: 3, c: 2 }, a: 1 };
  for (const removal of [value, twin]) {
    const a = make("a"),
      b = make("b");
    send(a, "add$s", value);
    send(a, "add$s", twin);
    assert.deepEqual(a.read().s, [value]);
    send(b, "add$s", twin);
    a.receive(b.history());
    b.receive(a.history());
    assert.equal(a.history().length, 3);
    assert.deepEqual(a.read().s, [value]);
    assert.deepEqual(b.read().s, [value]);
    send(a, "remove$s", removal);
    assert.deepEqual(a.read().s, []);
    b.receive(a.history());
    assert.deepEqual(b.read().s, []);
  }
});

test("nested edits leave every subscriber on the latest state", () => {
  const a = make("a"),
    seen = [];
  a.subscribe((s) => {
    if (s.v === 1) {
      send(a, "inc$v", 1);
      send(a, "inc$v", 1);
    }
    s.v = -1;
  });
  a.subscribe((s) => seen.push(s.v));
  send(a, "inc$v", 1);
  assert.deepEqual(seen, [0, 1, 2, 3]);
  assert.equal(a.read().v, 3);
});

test("resubscribing during delivery skips snapshots from the old registration", () => {
  const a = make("a"),
    seen = [];
  const listen = (s) => seen.push(s.v);
  let unsubscribe;
  a.subscribe((s) => {
    if (s.v === 1) {
      unsubscribe();
      send(a, "inc$v", 1);
      a.subscribe(listen);
    }
  });
  unsubscribe = a.subscribe(listen);
  send(a, "inc$v", 1);
  assert.deepEqual(seen, [0, 2]);
  assert.equal(a.read().v, 2);
});

test("a failed subscription leaves no listener behind", () => {
  const a = make("a");
  let calls = 0;
  assert.throws(
    () =>
      a.subscribe(() => {
        if (++calls === 1) throw Error("initial read");
      }),
    /initial read/,
  );
  send(a, "inc$v", 1);
  assert.equal(calls, 1);
});

test("a throwing subscriber cannot hide a committed edit", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const a = make("a"),
    seen = [];
  a.subscribe((s) => {
    if (s.v) throw Error("listener");
  });
  a.subscribe((s) => seen.push(s.v));
  const p = send(a, "inc$v", 1);
  assert.deepEqual(a.history(), [p]);
  assert.deepEqual(seen, [0, 1]);
  assert.equal(log.mock.callCount(), 1);
});

test("Dates, Maps and Sets are rejected instead of stored as empty objects", () => {
  const a = make("a");
  for (const value of [
    new Date(0),
    new Map([["k", 1]]),
    new Set([1]),
    { nested: new Date(0) },
  ])
    assert.throws(() => send(a, "set$t", value), /Non-JSON operation/);
  assert.deepEqual(a.history(), []);
});

test("invalid batches leave history, storage and state intact before retry", () => {
  const writes = [];
  const a = make("a", { load: () => [], append: (batch) => writes.push(batch) });
  const initial = send(a, "inc$v", 3);
  const incoming = send(make("b"), "inc$v", 7);
  const invalid = { ...incoming, ts: 10, op: { _tag: "set$v", value: 8 } };
  assert.throws(() => a.receive([incoming, invalid]), /Invalid operation/);
  assert.deepEqual(writes, [[initial]]);
  assert.deepEqual(a.history(), [initial]);
  assert.equal(a.read().v, 3);
  a.receive([incoming]);
  a.receive([incoming]);
  assert.deepEqual(writes, [[initial], [incoming]]);
  assert.equal(a.read().v, 10);
});

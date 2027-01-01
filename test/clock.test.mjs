import assert from "node:assert/strict";
import test from "node:test";
import { replica } from "syncvibe";
import { sqlite } from "syncvibe/sqlite";

const spec = { title: "lww" };
const set = (value) => ({ _tag: "set$title", value });
const packet = (nodeId, ts, counter) => ({
  nodeId,
  ts,
  counter,
  seen: [],
  op: set(nodeId),
});

// Find the least stamp strictly past the whole history and at least as
// recent as the physical clock. The initial logical clock is (0, 0).
function nextStamp(history, now) {
  const ts = Math.max(now, ...history.map((p) => p.ts));
  const counters = history.filter((p) => p.ts === ts).map((p) => p.counter);
  return { ts, counter: 1 + Math.max(-1, ...counters) };
}

test("local writes take the least clock stamp past the entire observed history", () => {
  const older = packet("older", 1, 5);
  const first = packet("first", 2, 0);
  const later = packet("later", 2, 3);
  const times = [0, 1, 2, 3];
  const steps = [
    ...times,
    [older],
    [first],
    [later],
    [later, older, first, later],
  ];

  // 8^3 prefixes, each followed by a local write at each of the four times.
  function check(schedule) {
    const trace = schedule
      .map((step) =>
        Array.isArray(step)
          ? step.map((p) => p.nodeId).join("+")
          : "write@" + step,
      )
      .join(" → ");
    let now;
    const db = replica(spec, "local", { clock: () => now });
    const history = [{ ts: 0, counter: 0 }];
    for (const step of schedule) {
      if (Array.isArray(step)) {
        db.receive(step);
        history.push(...step); // Repetitions cannot affect a maximum.
      } else {
        now = step;
        const expected = nextStamp(history, now);
        const { ts, counter } = db.apply(set("local"));
        assert.deepEqual({ ts, counter }, expected, trace);
        history.push(expected);
      }
    }
  }
  for (const a of steps)
    for (const b of steps)
      for (const c of steps) {
        for (const now of times) check([a, b, c, now]);
      }
});

test("logical clock exhaustion fails atomically until physical time advances", () => {
  let now = 7;
  const db = replica(spec, "local", { clock: () => now });
  const high = packet("remote", now, Number.MAX_SAFE_INTEGER - 1);
  db.receive([high]);
  const last = db.apply(set("last"));
  assert.equal(last.counter, Number.MAX_SAFE_INTEGER);
  const titles = [];
  db.subscribe(({ title }) => titles.push(title));
  assert.throws(() => db.apply(set("overflow")), /Invalid packet/);
  assert.deepEqual(db.history(), [high, last]);
  now++;
  assert.deepEqual(db.apply(set("local")), packet("local", 8, 0));
  assert.deepEqual(titles, ["last", "local"]);
});

test("a failed SQLite batch cannot advance the live or replayed clock", (t) => {
  const store = sqlite(":memory:", "doc");
  t.after(() => store.close());
  const open = () => replica(spec, "local", { store, clock: () => 1 });
  const db = open();
  const titles = [];
  db.subscribe(({ title }) => titles.push(title));
  const saved = packet("saved", 7, 4);
  const future = packet("future", 9, 2);

  // Make the second insert collide in SQLite, after the replica has loaded.
  store.append([saved]);
  assert.throws(() => db.receive([future, saved]), /UNIQUE constraint failed/);
  assert.deepEqual(store.load(), [saved]);
  assert.deepEqual(db.history(), []);
  assert.deepEqual(db.apply(set("local")), packet("local", 1, 0));
  assert.deepEqual(titles, [undefined, "local"]);

  const recovered = open();
  assert.deepEqual(recovered.apply(set("local")), packet("local", 7, 5));
  recovered.receive([future, saved, future]);
  assert.equal(recovered.read().title, "future");
  recovered.reject(future);

  // The newest packet is now a reversal. Its clock survives replay even
  // though the visible title comes from the much earlier local write.
  const replayed = open();
  assert.equal(replayed.read().title, "local");
  assert.deepEqual(replayed.apply(set("local")), packet("local", 9, 4));
});

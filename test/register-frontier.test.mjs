import assert from "node:assert/strict";
import test from "node:test";
import { dot, replica } from "syncvibe";

const open = (id) => replica({ owner: "mvRegister" }, id, { clock: () => 1 });
const assign = (value) => ({ _tag: "write$owner", value });

function write(name, ...parents) {
  const author = open(name);
  author.receive(parents);
  return author.apply(assign(name));
}

// A missing packet breaks a path. A rejected packet still connects its
// neighbors. In each connected segment, only the last accepted write can
// survive, and losing on any path is enough to disqualify a write.
function siblings(delivered, rejected) {
  const live = new Set(delivered.filter((name) => !rejected.includes(name)));
  for (const path of ["ABDF", "ACDF", "ABE"]) {
    let previous;
    for (const name of path) {
      if (!delivered.includes(name)) previous = undefined;
      else if (!rejected.includes(name)) {
        if (previous) live.delete(previous);
        previous = name;
      }
    }
  }
  return [...live];
}

test("every partial delivery and rollback of a fork and join preserves the register siblings", () => {
  const A = write("A");
  const B = write("B", A);
  const C = write("C", A);
  const D = write("D", B, C);
  const E = write("E", B);
  const F = write("F", D);
  // Fixed physical time gives logical levels A, BC, DE, F. Node IDs
  // break ties within each level, so this is also the expected read order.
  const writes = { A, B, C, D, E, F };
  const names = Object.keys(writes);
  const reviewer = open("reviewer");
  reviewer.receive(Object.values(writes));
  const reversals = Object.fromEntries(
    names.map((name) => [name, reviewer.reject(writes[name])]),
  );

  // Each write and its rejection can independently be present or absent.
  const subsets = Array.from({ length: 1 << names.length }, (_, mask) =>
    names.filter((_, i) => mask & (1 << i)),
  );
  for (const delivered of subsets) {
    for (const rejected of subsets) {
      const db = open("reader");
      db.receive(rejected.map((name) => reversals[name]));
      db.receive(delivered.map((name) => writes[name]).reverse());
      const expected = siblings(delivered, rejected);
      const trace = `delivered=${delivered} rejected=${rejected}`;
      assert.deepEqual(db.read().owner, expected, trace);

      const resolution = db.apply(assign("resolved"));
      assert.deepEqual(
        resolution.seen.toSorted(),
        expected.map((name) => dot(writes[name])).sort(),
        trace,
      );
      assert.deepEqual(db.read().owner, ["resolved"], trace);
    }
  }
});

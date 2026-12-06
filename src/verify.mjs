import * as Fuzz from "vibelang-runtime/experimental/Fuzz";
import * as FuzzSimulation from "vibelang-runtime/experimental/FuzzSimulation";
import { Effect, Schema } from "effect";
import { merge } from "./runtime.js";
const Experimental = { Fuzz, FuzzSimulation };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function world(open, { seed, ops }) {
  let s = seed | 0;
  const pick = (n) => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % n;
  const nodes = ["A", "B", "C"].map((id) => open(id, { clock: () => pick(4) }));
  const choices = ops.filter((op) => op._tag !== "Reject");
  function edit(r, i) {
    const op = choices[i % choices.length];
    if (!op) return;
    const [kind, key] = op._tag.split("$");
    if (kind === "init" && r.read()[key] !== undefined) return;
    if (kind === "remove" && pick(2))
      r.apply({ _tag: "add$" + key, value: op.value });
    const packet = r.apply(
      ["inc", "dec"].includes(kind) ? { ...op, value: 1 + pick(8) } : op,
    );
    if (!pick(13)) r.reject(packet);
  }
  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      let j = pick(i + 1);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  return { nodes, pick, edit, shuffle };
}
function laws(open, input) {
  const { nodes, pick, edit } = world(open, input);
  for (let i = 0; i < 12; i++) {
    const r = nodes[pick(3)];
    edit(r, i);
    if (!pick(3)) nodes[pick(3)].receive(r.history());
  }
  const [a, b, c] = nodes.map((n) => n.history());
  return (
    same(merge(a, b), merge(b, a)) &&
    same(merge(merge(a, b), c), merge(a, merge(b, c))) &&
    same(merge(a, a), a)
  );
}
function network(open, input) {
  return Effect.gen(function* () {
    const { nodes, pick, edit, shuffle } = world(open, input);
    const isolated = pick(3);
    yield* Effect.forEach(
      nodes,
      (node, i) =>
        Effect.gen(function* () {
          for (let j = 0; j < 5; j++) {
            yield* Effect.sleep(pick(8) + " millis");
            edit(node, i + 3 * j);
            const target = pick(3);
            if (i !== isolated && target !== isolated) {
              const partial = shuffle(node.history()).slice(0, pick(5));
              nodes[target].receive([...partial, ...partial]);
            }
          }
        }),
      { concurrency: "unbounded" },
    );
    const packets = nodes.flatMap((n) => n.history());
    const expected = packets.reduce(
      (m, p) => m.add(JSON.stringify(p)),
      new Set(),
    ).size;
    yield* Effect.forEach(
      nodes,
      (node) =>
        Effect.gen(function* () {
          for (const p of shuffle([...packets, ...packets])) {
            yield* Effect.yieldNow;
            node.receive([p]);
          }
        }),
      { concurrency: "unbounded" },
    );
    return nodes.every(
      (n) =>
        n.history().length === expected &&
        same(n.history(), nodes[0].history()) &&
        same(n.read(), nodes[0].read()),
    );
  });
}
export async function verify(mod, file) {
  const docs = Object.keys(mod).filter(
    (k) => k.endsWith("Spec") && mod["open" + k.slice(0, -4)],
  );
  if (!docs.length) throw Error("No documents to verify");
  for (const key of docs) {
    const name = key.slice(0, -4),
      open = mod["open" + name],
      op = mod[name + "Op"];
    const inputs = Schema.Struct({
      seed: Schema.Int,
      ops: Schema.Tuple(Array(8).fill(op)),
    });
    for (const [property, executions] of [
      [laws, 2000],
      [network, 250],
    ]) {
      const options = {
        seed: 57,
        executions,
        feedback: [],
        ...(property === network
          ? { execution: Experimental.FuzzSimulation.execution() }
          : {}),
      };
      const result = await Effect.runPromise(
        Experimental.Fuzz.run(
          inputs,
          (input) => property(open, input),
          options,
        ),
      );
      console.log(file, name, property.name, result._tag, result.stats);
      if (result._tag !== "Passed" || result.stats.executions !== executions)
        throw Error(Fuzz.formatReport(result) ?? "Incomplete campaign");
    }
  }
}

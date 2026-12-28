import { Effect, Stream, Queue } from "effect";

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const order = (a, b) =>
  cmp(a.ts, b.ts) || cmp(a.counter, b.counter) || cmp(a.nodeId, b.nodeId);
export const dot = (p) => JSON.stringify([p.ts, p.counter, p.nodeId]);
// Normalize even nested object key order before comparing, storing or projecting.
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    );
  return v === 0 ? 0 : v;
}
const bytes = (v) => JSON.stringify(canonical(v));
export function merge(a, b) {
  const map = new Map();
  for (const p of [...a, ...b]) {
    const id = dot(p);
    if (map.has(id) && bytes(map.get(id)) !== bytes(p))
      throw Error("Conflicting HLC identity " + id);
    map.set(id, canonical(p));
  }
  return [...map.values()].sort(order);
}
export const kinds = {
  lww: ["set"],
  immutable: ["init"],
  counter: ["inc", "dec"],
  orSet: ["add", "remove"],
  mvRegister: ["write"],
};
const unpack = (p) => p.op._tag.split("$");
function live(log, index) {
  const rejected = new Set(
    log.filter((p) => p.op._tag === "Reject").map((p) => p.op.value),
  );
  const active = log.filter(
    (p) => p.op._tag !== "Reject" && !rejected.has(dot(p)),
  );
  const removed = new Set(active.flatMap((p) => p.seen));
  // Accepted writes already contributed their direct context. Follow only
  // covered rejected writes, visiting each new ID once as the Set grows.
  for (const id of removed) {
    if (!rejected.has(id)) continue;
    const p = index.get(id);
    if (p && unpack(p)[0] === "write")
      for (const ancestor of p.seen) removed.add(ancestor);
  }
  return active.filter((p) => !removed.has(dot(p)));
}
function project(spec, log, index) {
  const rows = live(log, index);
  return Object.fromEntries(
    Object.entries(spec).map(([field, strategy]) => {
      const ops = rows.filter((p) => unpack(p)[1] === field);
      const values = ops.map((p) => p.op.value);
      switch (strategy) {
        case "counter":
          return [
            field,
            Number(
              ops.reduce(
                (n, p) =>
                  n + (unpack(p)[0] === "inc" ? 1n : -1n) * BigInt(p.op.value),
                0n,
              ),
            ),
          ];
        case "orSet":
          return [
            field,
            [
              ...new Map(
                ops
                  .filter((p) => unpack(p)[0] === "add")
                  .map((p) => [bytes(p.op.value), p.op.value]),
              ).entries(),
            ]
              .sort(([a], [b]) => cmp(a, b))
              .map(([, v]) => v),
          ];
        case "mvRegister":
          return [field, values];
        case "immutable":
          return [field, values[0]];
        case "lww":
          return [field, values.at(-1)];
        default:
          throw Error("Unknown strategy " + strategy);
      }
    }),
  );
}
// SQLite and worker serialization must preserve the same packet.
function assertJSON(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    Number.isFinite(value)
  )
    return;
  // Dates, Maps and Sets would otherwise canonicalize to empty objects.
  if (
    !Array.isArray(value) &&
    Object.prototype.toString.call(value) !== "[object Object]"
  )
    throw Error("Non-JSON operation");
  for (const v of Array.isArray(value) ? value : Object.values(value))
    assertJSON(v);
}
const nat = (n) => Number.isSafeInteger(n) && n >= 0;
export function replica(
  spec,
  nodeId,
  { clock = Date.now, store, validate = () => true } = {},
) {
  if (!nodeId) throw Error("Missing node id");
  const context = new Map();
  const index = new Map(),
    listeners = new Set(),
    pending = [];
  let ts = 0,
    counter = 0;
  const sorted = () => [...index.values()].sort(order);
  const read = () => structuredClone(project(spec, sorted(), index));
  // Finish one delivery pass before starting the next, so nested edits cannot
  // leave later listeners on an older snapshot. Edits are already committed here.
  function notify() {
    if (!listeners.size) return;
    pending.push({ value: read(), targets: [...listeners] });
    if (pending.length > 1) return;
    try {
      for (const { value, targets } of pending) {
        for (const f of targets) {
          if (!listeners.has(f)) continue;
          try {
            f(structuredClone(value));
          } catch (error) {
            console.error("SyncVibe listener failed", error);
          }
        }
      }
    } finally {
      pending.length = 0;
    }
  }
  function receive(batch, replay = false, local = false) {
    const fresh = new Map();
    for (const input of batch) {
      assertJSON(input);
      const p = canonical(input);
      if (
        !validate(p) ||
        !nat(p.ts) ||
        !nat(p.counter) ||
        typeof p.nodeId !== "string" ||
        !p.nodeId ||
        !Array.isArray(p.seen) ||
        !p.seen.every((s) => typeof s === "string")
      )
        throw Error("Invalid packet");
      const [kind, field, extra] = unpack(p);
      if (
        kind === "Reject"
          ? p.op._tag !== "Reject" || typeof p.op.value !== "string"
          : extra !== undefined ||
            !Object.hasOwn(spec, field) ||
            !kinds[spec[field]].includes(kind) ||
            p.op.value === undefined ||
            (spec[field] === "counter" && !nat(p.op.value))
      )
        throw Error("Invalid operation");
      if (p.seen.length && !["remove", "write"].includes(kind))
        throw Error("Invalid context");
      const id = dot(p),
        old = index.get(id) ?? fresh.get(id);
      if (old) {
        if (bytes(old) !== bytes(p)) throw Error("Conflicting HLC identity");
        continue;
      }
      fresh.set(id, p);
    }
    if (!fresh.size) return;
    if (!replay) store?.append(structuredClone([...fresh.values()]));
    for (const [id, p] of fresh) {
      index.set(id, p);
      const [kind, key] = unpack(p);
      if (kind === "Reject") {
        context.clear();
      } else if (context.has(key)) {
        const active = context.get(key);
        if (!local) context.delete(key);
        else {
          for (const tag of p.seen) active.delete(tag);
          if (["write", "init", "add"].includes(kind)) active.set(id, p);
        }
      }
      if (p.ts > ts) {
        ts = p.ts;
        counter = p.counter;
      } else if (p.ts === ts) counter = Math.max(counter, p.counter);
    }
    notify();
  }
  receive(store?.load() ?? [], true);
  function apply(op) {
    const [kind, field] = unpack({ op });
    const seen = [];
    if (["remove", "write", "init"].includes(kind)) {
      if (!context.has(field))
        context.set(
          field,
          new Map(
            live(sorted(), index)
              .filter(
                (p) => unpack(p)[1] === field && unpack(p)[0] !== "remove",
              )
              .map((p) => [dot(p), p]),
          ),
        );
      for (const p of context.get(field).values()) {
        const [k, f] = unpack(p);
        if (f !== field) continue;
        if (kind === "init") throw Error("Immutable field already initialized");
        if (
          kind === "write" ||
          (k === "add" && bytes(p.op.value) === bytes(op.value))
        )
          seen.push(dot(p));
      }
    }
    const now = clock();
    const packet = {
      ts: Math.max(ts, now),
      counter: now > ts ? 0 : counter + 1,
      nodeId,
      seen,
      op,
    };
    receive([packet], false, true);
    return structuredClone(index.get(dot(packet)));
  }
  return {
    apply,
    read,
    receive: (batch) => receive(batch),
    history: () => structuredClone(sorted()),
    reject: (p) => apply({ _tag: "Reject", value: dot(p) }),
    changes: () =>
      Stream.callback((queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const emit = (v) => Queue.offerUnsafe(queue, v);
            listeners.add(emit);
            emit(read());
            return emit;
          }),
          (emit) =>
            Effect.sync(() => {
              listeners.delete(emit);
            }),
        ).pipe(Effect.andThen(Effect.never)),
      ),
    subscribe(f) {
      const listener = (value) => f(value);
      listeners.add(listener);
      try {
        listener(read());
      } catch (error) {
        listeners.delete(listener);
        throw error;
      }
      return () => listeners.delete(listener);
    },
  };
}

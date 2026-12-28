import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replica, merge } from "syncvibe";
import { sqlite } from "syncvibe/sqlite";

const STEPS = 60;
const seeds = process.env.SYNCVIBE_SEED
  ? [Number(process.env.SYNCVIBE_SEED)]
  : [1, 2, 3, 4, 5, 6];
const spec = {
  v: "counter",
  t: "lww",
  s: "orSet",
  m: "mvRegister",
  i: "immutable",
};
const edits =
  "inc$v dec$v set$t add$s add$s remove$s write$m write$m init$i".split(" ");
// Two spellings of each set element, listed in projection order.
const tags = [
  ["x", "x"],
  ["y", "y"],
  [
    { a: 1, b: [2] },
    { b: [2], a: 1 },
  ],
];

// The model links operations by object reference and records what each author
// could see. It never reads packet.seen, so a wrong causal context shows up as
// a wrong snapshot. Packets supply only the stamps used for ordering.
const byStamp = ({ packet: p }, { packet: q }) =>
  p.ts - q.ts || p.counter - q.counter || (p.nodeId < q.nodeId ? -1 : Number(p.nodeId > q.nodeId));
const log = (known) => [...known].sort(byStamp).map((o) => o.packet);
function visible(known) {
  const undone = new Set([...known].map((o) => o.target));
  const standing = [...known].filter((o) => !o.target && !undone.has(o));
  // Descendants have later stamps. A covered write still passes its
  // observations backwards, provided the peer has received that write.
  const replaced = new Set();
  for (const o of [...known].sort(byStamp).reverse()) {
    if (undone.has(o) && !replaced.has(o)) continue;
    for (const prior of o.observed) replaced.add(prior);
  }
  return standing.filter((o) => !replaced.has(o)).sort(byStamp);
}
function snapshot(known) {
  const live = visible(known);
  const on = (field) => live.filter((o) => o.field === field);
  const added = on("s").filter((o) => o.kind === "add");
  return {
    v: on("v").reduce((n, o) => n + (o.kind === "inc" ? 1 : -1) * o.value, 0),
    t: on("t").at(-1)?.value,
    s: tags.map(([tag]) => tag).filter((v) => added.some((o) => o.value === v)),
    m: on("m").map((o) => o.value),
    i: on("i")[0]?.value,
  };
}
function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
}

function campaign(seed, path, trace) {
  const rnd = random(seed);
  const int = (n) => Math.floor(rnd() * n);
  const pick = (list) => list[int(list.length)];
  const ops = [];
  let now = 0;
  const peers = ["a", "b", "c"].map((id) => ({ id, known: new Set() }));
  const open = (peer) => {
    peer.store = sqlite(path, peer.id);
    peer.doc = replica(spec, peer.id, { clock: () => now, store: peer.store });
  };
  const restart = (peer) => {
    trace.push(`${peer.id} restart`);
    peer.store.close();
    open(peer);
  };
  const check = ({ doc, known }) => {
    assert.deepEqual(doc.history(), log(known));
    assert.deepEqual(doc.read(), snapshot(known));
  };
  const deliver = (peer, batch) => {
    trace.push(`${peer.id} receive ${batch.map((o) => "#" + ops.indexOf(o))}`);
    peer.doc.receive(batch.map((o) => o.packet));
    for (const o of batch) peer.known.add(o);
  };
  const commit = (peer, op, send) => {
    trace.push(
      `${peer.id} #${ops.length} ${op.kind} ${op.field ?? "#" + ops.indexOf(op.target)} ${JSON.stringify(op.value) ?? ""} clock=${now}`,
    );
    op.packet = send();
    ops.push(op);
    peer.known.add(op);
    // Even with a slow clock, an edit follows everything its author has seen.
    assert.deepEqual(peer.doc.history().at(-1), op.packet);
  };
  const edit = (peer) => {
    const _tag = pick(edits);
    const [kind, field] = _tag.split("$");
    const spellings = pick(tags);
    let value = `n${ops.length}`;
    if (field === "v") value = 1 + int(5);
    if (field === "s") value = spellings[0];
    const sent = field === "s" ? pick(spellings) : value;
    const send = () => peer.doc.apply({ _tag, value: sent });
    const current = visible(peer.known).filter((o) => o.field === field);
    if (kind === "init" && current.length) {
      trace.push(`${peer.id} duplicate init`);
      assert.throws(send, /already initialized/);
      return;
    }
    let observed = [];
    if (kind === "write") observed = current;
    if (kind === "remove")
      observed = current.filter((o) => o.kind === "add" && o.value === value);
    commit(peer, { kind, field, value, observed }, send);
  };

  try {
    peers.forEach(open);
    for (let step = 0; step < STEPS; step++) {
      const peer = pick(peers);
      const action = int(10);
      const targets = [...peer.known].filter((o) => !o.target);
      now = Math.max(0, step + int(9) - 4);
      if (action === 0) restart(peer);
      else if (action < 5 && ops.length) {
        // Sampling with replacement gives gaps, reordering and duplicates.
        const batch = Array.from({ length: 1 + int(6) }, () => pick(ops));
        deliver(peer, [...batch, batch[0]]);
      } else if (action === 5 && targets.length) {
        const target = pick(targets);
        commit(peer, { kind: "reject", target, observed: [] }, () =>
          peer.doc.reject(target.packet),
        );
      } else edit(peer);
      check(peer);
    }

    const [a, b] = peers;
    trace.push("merge a b");
    assert.deepEqual(
      merge(a.doc.history(), b.doc.history()),
      log(new Set([...a.known, ...b.known])),
    );
    // Heal: every peer gets every packet twice, in its own order and batches.
    for (const peer of peers) {
      const queue = [...ops, ...ops]
        .map((o) => [rnd(), o])
        .sort(([x], [y]) => x - y)
        .map(([, o]) => o);
      while (queue.length) deliver(peer, queue.splice(0, 1 + int(8)));
      assert.equal(peer.known.size, ops.length);
      check(peer);
      restart(peer);
      check(peer);
    }
  } finally {
    for (const peer of peers) peer.store?.close();
  }
}

for (const seed of seeds)
  test(`durable replicas match the causal model, seed ${seed}`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "sync-replicas-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const trace = [];
    try {
      campaign(seed, join(dir, "ops.db"), trace);
    } catch (cause) {
      throw new Error(
        `Replay: SYNCVIBE_SEED=${seed} node --test test/replicas.test.mjs\n${trace.join("\n")}`,
        { cause },
      );
    }
  });

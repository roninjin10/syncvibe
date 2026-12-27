import { lower } from "syncvibe/lower";
import fs from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
for (const [number, lines] of Object.entries({
  1001: [2],
  1002: [5, 7],
  1003: [7, 10, 13],
  1004: [7],
  1005: [5, 8],
})) {
  test("SY" + number, () => {
    const fileName = "test/fixtures/bad-" + number + ".sync";
    const result = lower({
      fileName,
      source: fs.readFileSync(fileName, "utf8"),
    });
    assert.deepEqual(
      result.diagnostics
        .map((d) => [d.code, d.line])
        .sort((a, b) => a[1] - b[1]),
      lines.map((i) => ["SY" + number, i]),
    );
  });
}
test("real Vibe type errors locate the source", () => {
  const r = spawnSync(
    process.execPath,
    ["bin/syncvibe.mjs", "check", "test/fixtures/bad-type.sync"],
    { encoding: "utf8" },
  );
  console.log(r.stderr);
  assert.equal(r.status, 1);
  for (const i of [5, 7])
    assert.ok(r.stderr.includes("bad-type.sync(" + i + ","));
  assert.match(r.stderr, /TS2322/);
});
test("plain Vibe is unchanged and every segment copies its source", () => {
  const plain =
    "const query = (document: string) => document\n/*\ndocument Fake {\n}\n*/\nconst sync = `\nmerge fake() {\n}`\n";
  assert.equal(lower({ source: plain }).code, plain);
  for (const file of ["cart", "kanban"]) {
    const source = fs.readFileSync("examples/" + file + ".sync", "utf8"),
      r = lower({ source });
    assert.equal(source.split("\n").length, r.code.split("\n").length);
    const slice = (text, x) =>
      text.split("\n")[x.line - 1].slice(x.column - 1, x.column - 1 + x.length);
    for (const s of r.segments)
      assert.equal(slice(source, s.source), slice(r.code, s.lowered));
    assert.deepEqual(lower({ source }), r);
  }
});
test("a regular expression after an arrow keeps later declarations", () => {
  const r = lower({
    source:
      "const f = (s: string) => /{/.test(s)\ndocument X {\n  v: counter\n}\n",
  });
  assert.deepEqual(r.diagnostics, []);
  assert.match(r.code, /export function openX\(/);
});
test("trailing comments stay out of lowered declarations", () => {
  const r = lower({
    source: [
      "document Issue {",
      "  votes: counter",
      "}",
      "mutation vote(by: number) on Issue { // note (one)",
      '  return inc("votes", by) // weight (max 3)',
      "}",
      "sync IssueSync on Issue {} // note",
      "",
    ].join("\n"),
  });
  assert.deepEqual(r.diagnostics, []);
  assert.equal(
    r.code.split("\n")[4],
    'return { _tag: "inc$votes", value: by }',
  );
});
test("regular expressions and multiline ambient calls", () => {
  const r = lower({
    source:
      "const brace = /{/\nmerge f(): number {\n  return Date\n   .now()\n}\n",
  });
  assert.equal(r.diagnostics[0].line, 3);
  assert.equal(r.diagnostics[0].code, "SY1005");
});

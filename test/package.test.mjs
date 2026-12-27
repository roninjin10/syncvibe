import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
test("strict TypeScript consumers can import the lowerer", () => {
  const file = path.resolve("test/consumer.mts");
  const source = [
    'import { lower } from "syncvibe/lower";',
    'const result = lower({ fileName: "a.sync", source: "" });',
    "const code: string = result.code;",
    "const line: number | undefined = result.diagnostics[0]?.line;",
    "const column: number | undefined = result.segments[0]?.source.column;",
  ].join("\n");
  const options = {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (name, ...rest) =>
    path.resolve(name) === file
      ? ts.createSourceFile(name, source, rest[0])
      : getSourceFile(name, ...rest);
  const program = ts.createProgram([file], options, host);
  assert.deepEqual(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    [],
  );
});
test("published guides link only to published files", () => {
  const { files } = JSON.parse(fs.readFileSync("package.json", "utf8"));
  for (const doc of ["SKILL.md", "docs/language.md"])
    for (const [, link] of fs
      .readFileSync(doc, "utf8")
      .matchAll(/\]\(([^)#]+)[^)]*\)/g)) {
      if (/^[a-z]+:/.test(link)) continue;
      const target = path.posix.join(path.posix.dirname(doc), link);
      assert.ok(fs.existsSync(target), doc + " links to missing " + target);
      const packed = files.some(
        (f) => target === f || target.startsWith(f + "/"),
      );
      assert.ok(packed, doc + " links to unpublished " + target);
    }
});

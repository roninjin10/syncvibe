#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { lower } from "../src/lower.mjs";
const [cmd, ...args] = process.argv.slice(2);
const read = (p) => fs.readFileSync(p, "utf8");
const root = fileURLToPath(new URL("../", import.meta.url));
function compile(files, check) {
  const cleanup = [],
    tmp = fs.mkdtempSync(".syncvibe-");
  try {
    for (const { file, code } of files) {
      const f = file + ".vibe";
      fs.writeFileSync(f, code, { flag: "wx" });
      cleanup.push(f);
    }
    const config = tmp + "/tsconfig.json";
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          target: "ES2023",
          strict: true,
          skipLibCheck: true,
          noEmitOnError: true,
          rootDir: "..",
          outDir: "../dist",
        },
        vibe: { experimental: ["builtins"], sidecarDir: "./types" },
        files: files.map(({ file }) => "../" + file + ".vibe"),
      }),
    );
    const pkg = fileURLToPath(import.meta.resolve("vibelang/package.json"));
    const bin = path.resolve(path.dirname(pkg), JSON.parse(read(pkg)).bin.vibe);
    const r = spawnSync(
      bin,
      ["-p", config, "--pretty", "false", ...(check ? ["--noEmit"] : [])],
      { encoding: "utf8", maxBuffer: 16e6 },
    );
    if (r.error) throw r.error;
    const output = (r.stdout + r.stderr).replace(
      /^(.+?\.sync)\.vibe\((\d+),(\d+)\)/gm,
      (_, f, l, c) => {
        const s = files
          .find((m) => m.file === f)
          ?.segments.find(
            ({ lowered: x }) =>
              x.line === +l && x.column <= +c && +c < x.column + x.length,
          );
        return (
          f +
          "(" +
          l +
          "," +
          (s ? s.source.column + (+c - s.lowered.column) : 1) +
          ")"
        );
      },
    );
    if (output) console.error(output.trim());
    if (r.status !== 0) throw Error("Vibe check failed");
    if (!check)
      for (const { file } of files)
        fs.copyFileSync(
          tmp + "/types/" + file + ".d.vibe.ts",
          "dist/" + file + ".d.vibe.ts",
        );
  } finally {
    for (const f of cleanup) fs.unlinkSync(f);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
async function main() {
  if (cmd === "prompt") return console.log(read(root + "SKILL.md"));
  if (
    !["check", "build", "verify", "demo", "lower"].includes(cmd) ||
    !args.length
  ) {
    console.log(
      "syncvibe lower|check|build|verify|demo <files.sync...> | prompt",
    );
    process.exitCode = cmd === "--help" ? 0 : 2;
    return;
  }
  const files = args.map((arg) => {
    const file = path.relative(".", arg);
    if (file.startsWith("../") || !file.endsWith(".sync"))
      throw Error("Expected .sync under project root");
    const result = lower({ fileName: file, source: read(file) });
    for (const d of result.diagnostics) {
      console.error(file + "(" + d.line + ",1): " + d.code + " " + d.message);
      process.exitCode = 1;
    }
    return { file, ...result };
  });
  if (process.exitCode) return;
  if (cmd === "lower")
    return files.forEach((f) => process.stdout.write(f.code));
  compile(files, cmd === "check");
  if (cmd === "check") return;
  for (const { file } of files) {
    const js = path.resolve("dist", file + ".js");
    if (cmd === "verify")
      await (
        await import("../src/verify.mjs")
      ).verify(await import(pathToFileURL(js)), file);
    else await (await import("../src/demo.mjs")).demo(js, cmd === "demo");
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});

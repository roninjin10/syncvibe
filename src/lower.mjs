import { ts } from "./typescript.cjs";
const verbs = {
  counter: ["inc", "dec"],
  lww: ["set"],
  orSet: ["add", "remove"],
  mvRegister: ["write"],
  immutable: ["init"],
};
const id = "[A-Za-z_][A-Za-z_0-9]*";
// A slash after } can start a statement or divide an object. After >
// it can follow a comparison or a type assertion. Ask the TypeScript
// parser once per source, and only if we encounter an ambiguous slash.
function regexOffsets(source) {
  const file = ts.createSourceFile("input.ts", source, ts.ScriptTarget.Latest);
  const offsets = new Set();
  const pending = [file];
  while (pending.length) {
    const node = pending.pop();
    if (ts.isRegularExpressionLiteral(node)) offsets.add(node.getStart(file));
    else ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return offsets;
}

// Keep the scanner's UTF-16 offsets. Ignore braces and keywords inside trivia.
function mask(source) {
  let regexes;
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  );
  const chars = source.split(""),
    templates = [],
    parens = [];
  let depth = 0,
    previous,
    operand = false,
    newline = false;
  for (let token; (token = scanner.scan()) !== ts.SyntaxKind.EndOfFileToken;) {
    const k = ts.SyntaxKind;
    // A slash divides after an operand. Elsewhere it opens a regex, as in /=/.
    if (token === k.SlashToken || token === k.SlashEqualsToken) {
      const ambiguous = previous === k.CloseBraceToken || previous === k.GreaterThanToken;
      const startsRegex = ambiguous
        ? (regexes ??= regexOffsets(source)).has(scanner.getTokenPos())
        : !operand;
      if (startsRegex) token = scanner.reScanSlashToken();
    }
    if (token === k.OpenBraceToken) depth++;
    if (token === k.CloseBraceToken) {
      if (templates.at(-1) === depth) {
        templates.pop();
        token = scanner.reScanTemplateToken(false);
      } else depth--;
    }
    if (token === k.TemplateHead || token === k.TemplateMiddle)
      templates.push(depth);
    if (token >= k.FirstTriviaToken && token <= k.LastTriviaToken) {
      newline ||= scanner.hasPrecedingLineBreak();
    } else {
      // Any keyword can name a property: o.in / 2, o?.if(1) / 2.
      const kind =
        (previous === k.DotToken || previous === k.QuestionDotToken) &&
        token >= k.FirstKeyword &&
        token <= k.LastKeyword
          ? k.Identifier
          : token;
      if (kind === k.OpenParenToken)
        parens.push(
          [k.IfKeyword, k.ForKeyword, k.WhileKeyword, k.WithKeyword].includes(
            previous,
          ),
        );
      if (kind === k.CloseParenToken) {
        // The closing parenthesis of a control header introduces a statement.
        operand = !parens.pop();
      } else if (kind === k.ExclamationToken) {
        // Non-null `!` follows an operand on the same line; otherwise negation.
        operand = operand && !newline;
      } else if (kind === k.OfKeyword) {
        // `x of /re/` is a loop operator; `of / 2` uses an ordinary name.
        operand = !operand;
      } else {
        operand =
          // Contextual keywords are names, except await and yield in modules.
          (kind > k.LastReservedWord &&
            kind <= k.LastKeyword &&
            kind !== k.AwaitKeyword &&
            kind !== k.YieldKeyword) ||
          [
            k.Identifier,
            k.PrivateIdentifier,
            k.NumericLiteral,
            k.BigIntLiteral,
            k.StringLiteral,
            k.RegularExpressionLiteral,
            k.NoSubstitutionTemplateLiteral,
            k.TemplateTail,
            k.CloseBracketToken,
            // Block or object is ambiguous without a parse; keep division.
            k.CloseBraceToken,
            // Only the postfix forms can precede a slash.
            k.PlusPlusToken,
            k.MinusMinusToken,
            k.ThisKeyword,
            k.SuperKeyword,
            k.NullKeyword,
            k.TrueKeyword,
            k.FalseKeyword,
          ].includes(kind);
      }
      // Keep `for` across `for await (` so its parens count as a header.
      if (kind !== k.AwaitKeyword || previous !== k.ForKeyword) previous = kind;
      newline = false;
    }
    if (
      [
        k.RegularExpressionLiteral,
        k.SingleLineCommentTrivia,
        k.MultiLineCommentTrivia,
        k.StringLiteral,
        k.NoSubstitutionTemplateLiteral,
        k.TemplateHead,
        k.TemplateMiddle,
        k.TemplateTail,
      ].includes(token)
    ) {
      for (let j = scanner.getTokenPos(); j < scanner.getTextPos(); j++)
        if (!/[\r\n]/.test(chars[j])) chars[j] = " ";
    }
  }
  return chars.join("");
}
export function lower({ source }) {
  const lines = source.split("\n"),
    out = lines.slice(),
    masked = mask(source).split("\n");
  const diagnostics = [],
    segments = [],
    docs = new Map(),
    names = new Set(),
    forms = [];
  function fail(i, n, message) {
    diagnostics.push({ line: i + 1, code: "SY100" + n, message });
  }
  // The mask keeps offsets, so it marks where code stops and a comment starts.
  function code(i) {
    const end = masked[i].trimEnd().length;
    return /^\s*(?:$|\/\/)/.test(lines[i].slice(end))
      ? lines[i].slice(0, end)
      : "";
  }
  function emit(i, result, ...copied) {
    out[i] = result;
    let a = 0,
      b = 0;
    for (const s of copied) {
      if (!s) continue;
      const x = lines[i].indexOf(s, a),
        y = result.indexOf(s, b);
      if (x < 0 || y < 0) continue;
      const pos = (j) => ({ line: i + 1, column: j + 1, length: s.length });
      segments.push({ source: pos(x), lowered: pos(y) });
      a = x + s.length;
      b = y + s.length;
    }
  }
  let depth = 0,
    active;
  for (let i = 0; i < lines.length; i++) {
    const m = masked[i];
    const start =
      !depth &&
      m.match(
        /^\s*(?:export\s+)?(document|mutation|query|merge|sync)\s+(\w+)\s*([({]|on\b)/,
      );
    if (start) {
      const [, kind, name] = start;
      if (names.has(name)) fail(i, 4, "Duplicate declaration " + name);
      names.add(name);
      active = { kind, name, i };
      forms.push(active);
    }
    for (const c of m) {
      if (c === "{") depth++;
      if (c === "}") depth--;
    }
    if (active && !depth) {
      active.end = i;
      active = undefined;
    }
  }
  if (active) fail(active.i, 1, "Unclosed declaration");
  for (const { kind, name, i, end } of forms) {
    if (kind !== "document") continue;
    const fields = new Map();
    docs.set(name, fields);
    if (
      !(end > i) ||
      !/^\s*(?:export\s+)?document\s+\w+\s*\{\s*$/.test(masked[i])
    ) {
      fail(i, 1, "Use one field per line");
      continue;
    }
    emit(
      i,
      "import {replica as make" +
        name +
        ", type Options as " +
        name +
        'Options} from "syncvibe"; export interface ' +
        name +
        " {",
      name,
    );
    const cases = [],
      spec = {};
    for (let j = i + 1; j < end; j++) {
      if (!masked[j].trim()) continue;
      const m = lines[j]
        .trim()
        .replace(/\s*\/\/.*$/, "")
        .replace(/[;,]\s*$/, "")
        .match(
          new RegExp(
            "^(" +
              id +
              ")\\s*:\\s*(?:(counter)|(lww|immutable|key)\\s+(.+)|(orSet|mvRegister)<(.+)>)$",
          ),
        );
      if (!m || fields.has(m[1]) || m[1] === "__proto__") {
        fail(j, 1, "Expected unique field with explicit merge strategy");
        continue;
      }
      const field = m[1],
        strategy = m[2] || m[3] || m[5],
        type = m[4] || m[6] || "number";
      const st = strategy === "key" ? "immutable" : strategy;
      fields.set(field, st);
      spec[field] = st;
      const many = ["orSet", "mvRegister"].includes(st);
      emit(
        j,
        "readonly " +
          field +
          (["immutable", "lww"].includes(st) ? "?" : "") +
          ": " +
          (many ? "ReadonlyArray<" + type + ">" : type) +
          ";",
        field,
        type,
      );
      for (const verb of verbs[st])
        cases.push(verb + "$" + field + " { value: " + type + " }");
    }
    const n = name;
    emit(
      end,
      "} export schema data " +
        n +
        "Op { Reject { value: string }; " +
        cases.join("; ") +
        " } export schema " +
        n +
        "Packet { ts: number; counter: number; nodeId: string; seen: readonly string[]; op: " +
        n +
        "Op } export const " +
        n +
        "Spec = " +
        JSON.stringify(spec) +
        "; export function open" +
        n +
        "(node: string, {validate, ...options}: " +
        n +
        "Options = {}) { const isPacket = Schema.is(" +
        n +
        "Packet); return make" +
        n +
        "<" +
        n +
        ", " +
        n +
        "Op>(" +
        n +
        "Spec,node,{...options,validate: (p) => isPacket(p) && (!validate || validate(p))}) }",
    );
  }
  for (const { kind, name, i, end } of forms) {
    if (kind === "document" || end === undefined) continue;
    const head = (kind === "merge" ? lines[i] : code(i))
      .trim()
      .replace(/^export\s+/, "");
    if (kind === "sync") {
      const n = head.match(/^sync \w+ on (\w+)\s*\{\s*\}$/)?.[1];
      if (!docs.has(n)) {
        fail(i, 2, "Expected sync Name on Document {}");
        continue;
      }
      const p = n + "Packet";
      emit(
        i,
        "export schema service " +
          name +
          " { exchange(batch: readonly " +
          p +
          "[]): readonly " +
          p +
          "[]!! } export const " +
          name +
          "Live = (db: ReturnType<typeof open" +
          n +
          ">) => Layer.succeed(" +
          name +
          ", {exchange: (batch) => Effect.sync(() => { db.receive(batch); return db.history() })})",
        name,
      );
      continue;
    }
    if (kind === "mutation" || kind === "merge") {
      const body = masked.slice(i, end + 1).join("\n");
      for (const match of body.matchAll(
        /\b(?:Date\s*\.\s*now|Math\s*\.\s*random)\s*\(/g,
      )) {
        fail(
          i + body.slice(0, match.index).split("\n").length - 1,
          5,
          "Inject clock or entropy as input",
        );
      }
    }
    if (kind === "merge") {
      emit(i, "export function " + head.slice(6), head.slice(6));
      continue;
    }
    const h = head.match(
      /^\w+\s+\w+\((.*)\)\s+on\s+(\w+)(?:\s*->\s*(.+?))?\s*\{\s*$/,
    );
    if (!h || !docs.has(h[2]) || end === i) {
      fail(i, 2, "Expected multiline declaration on a known document");
      continue;
    }
    const [, args, n, result] = h;
    if (kind === "query") {
      if (!result) fail(i, 2, "Missing query result");
      emit(
        i,
        "export effect function* " +
          name +
          "(db: ReturnType<typeof open" +
          n +
          ">" +
          (args ? ", " + args : "") +
          ") { for try (const state of db.changes()) { yield ((): " +
          result +
          " => {",
        name,
        args,
        result,
      );
      emit(end, "})(); } }");
      continue;
    }
    emit(
      i,
      "export function " +
        name +
        "(" +
        args +
        "): Exclude<" +
        n +
        'Op, { _tag: "Reject" | `init${string}` }> {',
      name,
      args,
    );
    for (let j = i + 1; j < end; j++) {
      if (!/\breturn\b/.test(masked[j])) continue;
      const m = code(j).match(
        /^\s*return\s+(\w+)\(\s*(["'])(\w+)\2\s*,\s*(.+)\)\s*;?$/,
      );
      if (!m) {
        fail(j, 3, "Return a single operation with a literal field");
        continue;
      }
      const [, verb, , field, value] = m,
        st = docs.get(n).get(field);
      if (!st) fail(j, 2, "Unknown field " + n + "." + field);
      else if (st === "immutable" || !verbs[st].includes(verb))
        fail(j, 3, "Cannot " + verb + " " + st + " " + field);
      emit(
        j,
        'return { _tag: "' + verb + "$" + field + '", value: ' + value + " }",
        verb,
        field,
        value,
      );
    }
  }
  for (let i = 0; i < lines.length; i++)
    if (lines[i] === out[i]) emit(i, lines[i], lines[i]);
  return {
    code: out.join("\n"),
    diagnostics,
    segments: segments.sort((a, b) => a.source.line - b.source.line),
  };
}

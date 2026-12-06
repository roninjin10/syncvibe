import { DatabaseSync } from "node:sqlite";
import { dot } from "./runtime.js";
export function sqlite(path, key) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS ops (doc TEXT, dot TEXT, packet TEXT NOT NULL CHECK(json_valid(packet)), PRIMARY KEY(doc,dot)) STRICT",
  );
  const insert = db.prepare("INSERT INTO ops VALUES (?,?,?)");
  return {
    load: () =>
      db
        .prepare("SELECT packet FROM ops WHERE doc=?")
        .all(key)
        .map((r) => JSON.parse(r.packet)),
    append(batch) {
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const p of batch) insert.run(key, dot(p), JSON.stringify(p));
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    close: () => db.close(),
  };
}

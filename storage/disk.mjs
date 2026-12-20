import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { lock, unlock } from "./vault.mjs";
import { recover, archive } from "../core/journal.mjs";
import { compile } from "../core/plan.mjs";
import { check, restore } from "../core/book.mjs";

// SQLite handles crash-atomic publication. Only encrypted bytes and a
// concurrency counter enter the database or its rollback journal.
export async function openDisk(path, password, initial, importPath) {
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS workbook (id INTEGER PRIMARY KEY CHECK(id=1), generation INTEGER NOT NULL, data BLOB NOT NULL)",
    );
    const row = db.prepare("SELECT generation, data FROM workbook WHERE id=1").get();
    if (importPath) {
      check(!row, "Import requires an empty destination");
      initial = await restore(await unlock(await readFile(importPath), password));
      compile(initial);
    }
    let generation = row?.generation ?? 0;
    const book = row ? archive(await recover(await unlock(row.data, password))) : initial;
    if (!row) db.prepare("INSERT INTO workbook VALUES (1,0,?)").run(await lock(book, password));
    async function save(next) {
      const expected = generation;
      const cipher = await lock(next, password);
      const info = db
        .prepare("UPDATE workbook SET data=?, generation=generation+1 WHERE id=1 AND generation=?")
        .run(cipher, expected);
      check(info.changes === 1, "Workbook changed on disk. Restart to synchronise.");
      generation++;
    }
    return { book, save, close: () => db.close() };
  } catch (err) {
    db.close();
    throw err;
  }
}

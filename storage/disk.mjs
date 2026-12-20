import { stat } from "node:fs/promises";
import { readDocument, writeDocument } from "./document.mjs";
import { createLog, openLog } from "./log.mjs";
import { archive } from "../core/journal.mjs";
import { check } from "../core/book.mjs";

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

// The server publishes a document only on first creation. Every subsequent
// durable commit is a single frame, even across in-memory compaction.
export async function openDisk(path, password, initial, importPath) {
  const logPath = path + ".log";
  if (await exists(path)) {
    check(!importPath, "Import requires an empty destination");
  } else {
    check(!(await exists(logPath)), "Cannot create a new document beside an orphaned log");
    const book = importPath ? await readDocument(importPath, password) : initial;
    await writeDocument(path, password, book);
  }
  const book = await readDocument(path, password);
  if (!(await exists(logPath))) await createLog(logPath, password, book);
  const log = await openLog(logPath, password, book, "writer");
  let pending = Promise.resolve(),
    closed = false;
  let revision = log.journal.state[2],
    digest = log.journal.state[5];
  function save(bundle) {
    check(!closed, "Writer closed");
    const write = pending.then(async () => {
      const first = bundle[0],
        last = bundle.at(-1);
      check(
        first[1] === book[1] && first[2] === revision + 1 && first[3] === digest,
        "Unexpected log base",
      );
      await log.write(bundle);
      revision = last[2];
      digest = last[5];
    });
    pending = write.catch(() => {});
    return write;
  }
  async function close() {
    if (closed) return;
    closed = true;
    await pending;
    await log.close();
  }
  return { book: archive(log.journal), save, close };
}

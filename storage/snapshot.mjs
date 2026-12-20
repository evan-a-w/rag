import { config, readDocument, writeDocument } from "./document.mjs";
import { openLog } from "./log.mjs";
import { check, head } from "../core/book.mjs";
import { compile } from "../core/plan.mjs";

export async function snapshotter(path, password) {
  const book = await readDocument(path, password);
  const log = await openLog(path + ".log", password, book, "reader");
  let journal = log.journal;
  let published = head(book);
  let pending = Promise.resolve();
  function flush() {
    const result = pending.then(async () => {
      journal = await log.tail(journal);
      const state = journal.state;
      if (head(state) === published) return false;
      compile(state);
      await log.sync();
      await writeDocument(path, password, state, { replace: true });
      published = head(state);
      return true;
    });
    pending = result.catch(() => {});
    return result;
  }
  return {
    flush,
    close: async () => {
      await pending;
      await log.close();
    },
  };
}

export function interval() {
  const ms = Number(process.env.RAG_SNAPSHOT_MS ?? 30000);
  check(Number.isSafeInteger(ms) && ms >= 0 && ms <= 2147483647, "Invalid RAG_SNAPSHOT_MS");
  return ms;
}

if (import.meta.main) {
  const { path, password } = await config();
  const once = process.argv.includes("--once");
  const ms = interval();
  check(once || ms > 0, "Set a positive snapshot interval or use --once");
  const reader = await snapshotter(path, password);
  let stopped = false,
    timer;
  async function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    try {
      await reader.flush();
    } finally {
      await reader.close();
      if (process.connected) process.disconnect();
    }
  }
  async function tick() {
    try {
      await reader.flush();
    } catch (error) {
      console.error("Snapshot failed", error.message);
    }
    if (!stopped) timer = setTimeout(tick, ms);
  }
  if (once) await stop();
  else {
    process.once("SIGTERM", stop);
    // For a managed reader, let the server finish syncing before the last
    // snapshot when Ctrl-C reaches the whole process group.
    if (process.argv.includes("--managed")) process.on("SIGINT", () => {});
    else process.once("SIGINT", stop);
    process.once("disconnect", stop);
    process.on("message", (message) => {
      if (message === "stop") stop();
    });
    if (process.argv.includes("--managed") && !process.connected) await stop();
    else await tick();
  }
}

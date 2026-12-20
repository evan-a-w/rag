import { check, head, replay, restore, limit } from "../core/book.mjs";
import { readDocument } from "../storage/document.mjs";
import { objectName } from "./store.mjs";
import { createKeys, digest, inspect, open, seal, unwrap } from "./envelope.mjs";

async function load(store, files, key, target, start = 0) {
  check(start >= 0, "Missing initial snapshot");
  let state,
    lastSnapshot,
    previous = start ? objectName.exec(files[start - 1])[3] : null;
  for (let sequence = start; sequence < files.length; sequence++) {
    const name = files[sequence];
    const bytes = await store.read(name);
    const { meta, value } = await open(key, bytes);
    check(meta.sequence === sequence && meta.previous === previous, "Broken archive chain");
    if (meta.kind === "snapshot") {
      const snapshot = await restore(value);
      check(!state || head(snapshot) === head(state), "Snapshot differs from replay");
      state = snapshot;
      lastSnapshot = state[2];
      check(target >= state[2], "Revision predates the archive");
    } else {
      check(
        state && meta.kind === "changes" && Array.isArray(value) && value.length,
        "Invalid changes",
      );
      const count = Math.min(value.length, target - state[2]);
      state = await replay(state, value.slice(0, count));
    }
    previous = digest(bytes);
    if (state[2] === target) break;
  }
  check(state && (target === Infinity || target === state[2]), "Revision unavailable");
  return { state, lastSnapshot, previous };
}

// No source from the archive is executed. Callers decide which trusted
// runtime should display the validated workbook.
export async function recoverArchive(store, secret, revision = Infinity) {
  const files = await store.list();
  check(files.length > 0, "Empty archive");
  const key = await unwrap(inspect(await store.read(files[0])), secret);
  return (await load(store, files, key, revision)).state;
}

export async function archiveReader({
  store,
  path,
  password,
  recovery,
  build,
  snapshotEvery = 10000,
}) {
  check(/^[0-9a-f]{40}$/.test(build.rag), "A pinned Rag build is required");
  const files = await store.list();
  let key,
    previous = null,
    state,
    lastSnapshot;
  async function write(kind, value, wraps) {
    const bytes = await seal(
      key,
      {
        kind,
        sequence: files.length,
        previous,
        build,
        created: new Date().toISOString(),
        wraps,
      },
      value,
    );
    files.push(await store.put(bytes));
    previous = digest(bytes);
  }
  if (files.length) {
    const first = await store.read(files[0]);
    key = await unwrap(inspect(first), password);
    await open(await unwrap(inspect(first), recovery), first);
    // Bound startup replay by the latest checkpoint. Full recovery still
    // verifies the chain from the first snapshot to the requested revision.
    const start = files.findLastIndex((name) => objectName.exec(name)[2] === "snapshot");
    ({ state, previous, lastSnapshot } = await load(store, files, key, Infinity, start));
  } else {
    state = await readDocument(path, password);
    const keys = await createKeys(password, recovery);
    key = keys.key;
    await write("snapshot", state, keys.wraps);
    lastSnapshot = state[2];
  }
  let pending = [],
    size = 2;
  async function publishChanges() {
    if (pending.length) {
      await write("changes", pending);
      pending = [];
      size = 2;
    }
    if (state[2] - lastSnapshot >= snapshotEvery) {
      await write("snapshot", state);
      lastSnapshot = state[2];
    }
  }
  async function collect(batch, next) {
    const length = Buffer.byteLength(JSON.stringify(batch)) - 2;
    if (size + length + 1 > limit) await publishChanges();
    size += length + (pending.length ? 1 : 0);
    pending.push(...batch);
    state = next;
    if (state[2] - lastSnapshot >= snapshotEvery) await publishChanges();
  }
  // A failure is fatal to this reader. On restart, resume at the last
  // published state and collect any outstanding batches from the live log.
  // Standalone recovery needs only Node, without the platform file-locking addon.
  const { openLog } = await import("../storage/log.mjs");
  const log = await openLog(path + ".log", password, state, "archive", collect);
  let journal = log.journal;
  return {
    async flush() {
      journal = await log.tail(journal);
      await publishChanges();
    },
    close: log.close,
  };
}

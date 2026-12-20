import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile, appendFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, change, restore, replay } from "../core/book.mjs";
import { example } from "../core/source.mjs";
import { lock, unlock } from "../storage/vault.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { snapshotter } from "../storage/snapshot.mjs";
import { recover } from "../core/journal.mjs";
import { openDisk } from "../storage/disk.mjs";
const password = "test passphrase only";
test("encrypted snapshot and diffs, wrong key, damage and truncation", async () => {
  const book = await create(example());
  const { next, patch } = await change(book, [["rename", "overview", "Private budget"]]);
  const file = await lock(book, password);
  const updates = await lock(["changes/1", [patch]], password);
  assert.notDeepEqual(file, await lock(book, password));
  const start = await restore(await unlock(file, password));
  const [, patches] = await unlock(updates, password);
  assert.deepEqual(await replay(start, patches), next);
  await assert.rejects(unlock(file, "incorrect password"));
  await assert.rejects(unlock(file.slice(0, -1), password));
  const copy = file.slice();
  copy[40] ^= 1;
  await assert.rejects(unlock(copy, password));
});
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "rag-log-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "book.rag");
  const initial = await create(example());
  return { root, path, initial, log: path + ".log" };
}

test("exclusive writer, independent reader, lagging portable document and restart", async (t) => {
  const { path, log, initial } = await setup(t);
  const { patch, next } = await change(initial, [["rename", "overview", "Sensitive label"]]);
  const writer = await openDisk(path, password, initial);
  const reader = await snapshotter(path, password);
  try {
    await assert.rejects(openDisk(path, password, initial), /active writer/);
    await assert.rejects(snapshotter(path, password), /active reader/);
    const old = await readFile(path),
      prefix = await readFile(log);
    await writer.save([patch]);
    assert.deepEqual(await readFile(path), old);
    const bytes = await readFile(log);
    assert.deepEqual(bytes.subarray(0, prefix.length), prefix);
    assert.equal(bytes.includes("Sensitive label"), false);
    assert.equal(await reader.flush(), true);
    assert.equal(await reader.flush(), false);
    assert.deepEqual(await unlock(await readFile(path), password), next);
    const b = await change(next, [["rename", "overview", "After checkpoint"]]);
    await writer.save([b.patch]);
    assert.equal(await reader.flush(), true);
    assert.deepEqual(await unlock(await readFile(path), password), b.next);
  } finally {
    await writer.close();
    await reader.close();
  }
  await assert.rejects(openDisk(path, "incorrect password", initial));
  const reopened = await openDisk(path, password, initial);
  try {
    assert.equal((await recover(reopened.book)).state[2], 2);
  } finally {
    await reopened.close();
  }
});

test("separate process catches up, ignores a short tail, writer repairs it on restart", async (t) => {
  const { root, path, log, initial } = await setup(t);
  const key = join(root, "key");
  await writeFile(key, password, { mode: 0o600 });
  const writer = await openDisk(path, password, initial);
  const a = await change(initial, [["rename", "overview", "Alpha"]]);
  const b = await change(a.next, [["rename", "overview", "Beta"]]);
  await writer.save([a.patch, b.patch]);
  await writer.close();
  const size = (await stat(log)).size;
  await appendFile(log, Buffer.from([0, 0, 0, 12, 255, 255, 255, 243, 1, 2, 3]));
  await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL("../storage/snapshot.mjs", import.meta.url)), "--once"],
    { env: { ...process.env, RAG_FILE: path, RAG_KEY_FILE: key } },
  );
  assert.deepEqual(await unlock(await readFile(path), password), b.next);
  assert.equal((await stat(log)).size, size + 11);
  const resume = await openDisk(path, password, initial);
  const c = await change(b.next, [["rename", "overview", "Gamma"]]);
  try {
    assert.equal((await stat(log)).size, size);
    await resume.save([c.patch]);
  } finally {
    await resume.close();
  }
  const reader = await snapshotter(path, password);
  try {
    await reader.flush();
  } finally {
    await reader.close();
  }
  assert.deepEqual(await unlock(await readFile(path), password), c.next);
});

test("complete damaged or misplaced frames are rejected without rewriting evidence", async (t) => {
  const { path, log, initial } = await setup(t);
  const writer = await openDisk(path, password, initial);
  const first = (await stat(log)).size;
  const { patch } = await change(initial, [["rename", "overview", "Alpha"]]);
  await writer.save([patch]);
  await writer.close();
  const valid = await readFile(log);
  const damaged = Buffer.from(valid);
  damaged[damaged.length - 1] ^= 1;
  const duplicate = Buffer.concat([valid, valid.subarray(first)]);
  for (const bytes of [damaged, duplicate]) {
    await writeFile(log, bytes);
    await assert.rejects(openDisk(path, password, initial));
    assert.deepEqual(await readFile(log), bytes);
  }
});

test("an encrypted server restart recovers the diff suffix and recalculates the workbook", async (t) => {
  const { start } = await import("../backend/main.mjs");
  const root = await mkdtemp(join(tmpdir(), "rag-restart-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "book.rag");
  const initial = await create(example());
  const { patch, next } = await change(initial, [["cell", "orders", "Invoice", "C2", "7"]]);
  async function boot() {
    const disk = await openDisk(path, password, initial);
    const service = await start({ disk });
    const key = new URLSearchParams(new URL(service.url).hash.slice(1)).get("session");
    async function request(data) {
      return fetch(service.origin + "/sync", {
        method: data ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + key,
          "x-rag-head": initial[5],
          "content-type": "application/json",
        },
        body: data ? JSON.stringify(data) : undefined,
      });
    }
    return { request, close: service.close };
  }
  const first = await boot();
  try {
    assert.equal((await first.request([patch])).status, 200);
  } finally {
    await first.close();
  }
  const second = await boot();
  try {
    const result = await (await second.request()).json();
    assert.deepEqual(result.patches, [patch]);
    assert.equal(result.head, next[5]);
    assert.equal(result.display.cells.find((c) => c.id === "overview" && c.ref === "B1").value, "84");
    assert.equal((await second.request([patch])).status, 409);
  } finally {
    await second.close();
  }
});

test("direct clients share edits and recover the snapshot plus later log entries", async (t) => {
  const { start } = await import("../backend/main.mjs");
  const { path, initial, log } = await setup(t);
  async function boot() {
    const disk = await openDisk(path, password, initial);
    const server = await start({ disk, direct: true, lsp: null });
    assert.equal(server.url, server.origin);
    return server;
  }
  const headers = { authorization: "Bearer direct", "content-type": "application/json" };
  const read = async (server) => (await fetch(server.url + "/sync", { headers })).json();
  const write = (server, patch) =>
    fetch(server.url + "/sync", { method: "POST", headers, body: JSON.stringify([patch]) });
  const first = await change(initial, [["rename", "overview", "Private totals"]]);
  const second = await change(first.next, [["cell", "orders", "Invoice", "C2", "7"]]);
  const server = await boot();
  try {
    assert.equal((await write(server, first.patch)).status, 200);
    const reader = await snapshotter(path, password);
    try {
      await reader.flush();
    } finally {
      await reader.close();
    }
    assert.deepEqual((await read(server)).snapshot, first.next);
    assert.equal((await write(server, second.patch)).status, 200);
    assert.equal((await write(server, second.patch)).status, 409);
    assert.deepEqual((await read(server)).snapshot, second.next);
  } finally {
    await server.close();
  }
  assert.deepEqual(await unlock(await readFile(path), password), first.next);
  for (const file of [path, log]) assert.ok(!(await readFile(file)).includes("Private totals"));
  const restarted = await boot();
  try {
    const recovered = await read(restarted);
    assert.deepEqual(recovered.snapshot, second.next);
    assert.equal(recovered.display.cells.find((c) => c.id === "overview" && c.ref === "B1").value, "84");
  } finally {
    await restarted.close();
  }
});

test("an exported snapshot seeds a new document only once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rag-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const backup = join(root, "backup.rag"),
    db = join(root, "copy.rag");
  const { next } = await change(await create(example()), [["rename", "overview", "Transfer"]]);
  await writeFile(backup, await lock(next, password));
  const copy = await openDisk(db, password, await create(example()), backup);
  try {
    assert.deepEqual(copy.book, next);
  } finally {
    await copy.close();
  }
  await assert.rejects(openDisk(db, password, await create(example()), backup), /empty destination/);
});

test(
  "server starts a periodic reader and flushes the last edit on shutdown",
  { timeout: 30000 },
  async (t) => {
    const { root, path } = await setup(t);
    const key = join(root, "secret");
    await writeFile(key, password, { mode: 0o600 });
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const { createInterface } = await import("node:readline");
    const { watch } = await import("node:fs/promises");
    const child = spawn(process.execPath, ["backend/main.mjs"], {
      env: {
        ...process.env,
        BACKEND: "js",
        PORT: "0",
        RAG_FILE: path,
        RAG_KEY_FILE: key,
        RAG_SNAPSHOT_MS: "100",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const done = once(child, "exit");
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    const output = createInterface({ input: child.stdout });
    const [line] = await Promise.race([
      once(output, "line"),
      done.then(() => {
        throw new Error("Server exited early");
      }),
    ]);
    const url = new URL(line.split(" ").at(-1));
    const headers = {
      authorization: "Bearer " + new URLSearchParams(url.hash.slice(1)).get("session"),
      "content-type": "application/json",
    };
    async function send(patch) {
      const res = await fetch(url.origin + "/sync", {
        method: "POST",
        headers,
        body: JSON.stringify([patch]),
      });
      assert.equal(res.status, 200);
    }
    const book = (await (await fetch(url.origin + "/sync", { headers })).json()).snapshot;
    const first = await change(book, [["rename", "overview", "First"]]);
    const last = await change(first.next, [["rename", "overview", "Last"]]);
    const published = (async () => {
      for await (const event of watch(root, { signal: t.signal })) {
        if (event.filename === "book.rag" && event.eventType === "rename") return;
      }
    })();
    await send(first.patch);
    await published;
    assert.deepEqual(await unlock(await readFile(path), password), first.next);
    await send(last.patch);
    child.kill("SIGTERM");
    assert.equal((await done)[0], 0);
    assert.deepEqual(await unlock(await readFile(path), password), last.next);
  },
);

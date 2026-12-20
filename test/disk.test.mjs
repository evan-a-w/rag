import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, change, restore, replay } from "../core/book.mjs";
import { example } from "../core/source.mjs";
import { lock, unlock } from "../storage/vault.mjs";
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
test("restart restores a complete snapshot, stale writer and wrong key cannot replace it", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rag-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "book.sqlite");
  const initial = await create(example());
  const { next } = await change(initial, [["rename", "overview", "Sensitive label"]]);
  const a = await openDisk(path, password, initial);
  const b = await openDisk(path, password, initial);
  try {
    await a.save(next);
    await assert.rejects(b.save(initial), /changed on disk/);
  } finally {
    a.close();
    b.close();
  }
  assert.equal((await readFile(path)).includes("Sensitive label"), false);
  await assert.rejects(openDisk(path, "incorrect password", initial));
  const reopened = await openDisk(path, password, initial);
  try {
    assert.deepEqual(reopened.book, next);
  } finally {
    reopened.close();
  }
});

test("an encrypted server restart recovers the diff suffix and recalculates the workbook", async (t) => {
  const { start } = await import("../backend/main.mjs");
  const root = await mkdtemp(join(tmpdir(), "rag-restart-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "book.sqlite");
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
    first.close();
  }
  const second = await boot();
  try {
    const result = await (await second.request()).json();
    assert.deepEqual(result.patches, [patch]);
    assert.equal(result.head, next[5]);
    assert.equal(result.display.cells.find((c) => c.id === "overview" && c.ref === "B1").value, "84");
    assert.equal((await second.request([patch])).status, 409);
  } finally {
    second.close();
  }
});

test("an exported snapshot seeds a new database only once", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rag-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const backup = join(root, "backup.rag"),
    db = join(root, "copy.sqlite");
  const { next } = await change(await create(example()), [["rename", "overview", "Transfer"]]);
  await writeFile(backup, await lock(next, password));
  const copy = await openDisk(db, password, await create(example()), backup);
  try {
    assert.deepEqual(copy.book, next);
  } finally {
    copy.close();
  }
  await assert.rejects(openDisk(db, password, await create(example()), backup), /empty destination/);
});

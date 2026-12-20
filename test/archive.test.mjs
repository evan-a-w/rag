import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create, change } from "../core/book.mjs";
import { example } from "../core/source.mjs";
import { openDisk } from "../storage/disk.mjs";
import { snapshotter } from "../storage/snapshot.mjs";
import { archiveReader, recoverArchive } from "../archive/history.mjs";
import { directory } from "../archive/store.mjs";
import { inspect, open, unwrap } from "../archive/envelope.mjs";
import { pushArchive } from "../archive/git.mjs";

const build = { rag: "f".repeat(40) };
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "rag-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "out");
  await mkdir(out);
  const path = join(root, "book.rag");
  const password = crypto.randomUUID(),
    recovery = crypto.randomUUID();
  const store = directory(out);
  const settings = { path, password, recovery, build, store, snapshotEvery: 2 };
  const initial = await create(example());
  const disk = await openDisk(path, password, initial);
  t.after(() => disk.close());
  const reader = await archiveReader(settings);
  t.after(() => reader.close());
  return { root, out, settings, store, reader, disk, initial, password, recovery };
}

test("archive batches, historical replay, key recovery, restart and tamper detection", async (t) => {
  const { settings, store, reader, disk, initial, password, recovery, out } = await setup(t);
  const first = await change(initial, [["rename", "orders", "Private name"]]);
  const second = await change(first.next, [["cell", "orders", "Invoice", "B2", "44"]]);
  await disk.save([first.patch, second.patch]);
  await reader.flush();
  const names = await store.list();
  assert.equal(names.length, 3);
  await reader.flush();
  assert.deepEqual(await store.list(), names);
  await reader.close();
  const third = await change(second.next, [["rename", "overview", "Also private"]]);
  await disk.save([third.patch]);
  const local = await snapshotter(settings.path, password);
  await local.flush();
  await local.close();
  const resumed = await archiveReader(settings);
  await resumed.flush();
  await resumed.close();
  assert.equal((await store.list()).length, 4);
  assert.deepEqual(await recoverArchive(store, recovery, 1), first.next);
  assert.deepEqual(await recoverArchive(store, password), third.next);
  await assert.rejects(recoverArchive(store, recovery, 4));
  await assert.rejects(recoverArchive(store, crypto.randomUUID()));
  for (const name of await store.list()) {
    const bytes = await store.read(name);
    assert.deepEqual(inspect(bytes).build, build);
    for (const text of [password, recovery, "Private name", "Also private", initial[1]])
      assert.ok(!bytes.includes(text));
  }
  const bytes = await store.read(names[0]);
  const key = await unwrap(inspect(bytes), recovery);
  bytes[bytes.indexOf(build.rag)] = 97;
  await assert.rejects(open(key, bytes));
  await writeFile(join(out, names[0]), bytes);
  await assert.rejects(recoverArchive(store, recovery), /changed/);
  await rename(join(out, names[1]), join(out, "missing"));
  await assert.rejects(store.list(), /Missing/);
});

test("Git mirror pushes only sealed objects, retries and restores from a clean clone", async (t) => {
  const { store, reader, disk, initial, root, recovery } = await setup(t);
  const repo = join(root, "checkout"),
    remote = join(root, "bare"),
    copy = join(root, "copy");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-b", "main", repo);
  git("-C", repo, "remote", "add", "origin", remote);
  await writeFile(join(repo, ".git/info/exclude"), "*.rga\n");
  await directory(repo).put(await store.read((await store.list())[0]));
  await assert.rejects(pushArchive(store, repo), /push/);
  git("init", "--bare", "-b", "main", remote);
  await pushArchive(store, repo);
  const first = git("-C", repo, "rev-parse", "HEAD");
  await pushArchive(store, repo);
  assert.equal(git("-C", repo, "rev-parse", "HEAD"), first);
  const next = await change(initial, [["rename", "orders", "Private test"]]);
  await disk.save([next.patch]);
  await reader.flush();
  const other = join(repo, "unrelated");
  await writeFile(other, "unrelated");
  await assert.rejects(pushArchive(store, repo), /Unexpected/);
  await rm(other);
  await pushArchive(store, repo);
  git("clone", remote, copy);
  assert.deepEqual(await directory(copy).list(), await store.list());
  assert.deepEqual(await recoverArchive(directory(copy), recovery), next.next);
  assert.deepEqual(await recoverArchive(directory(copy), recovery, 0), initial);
  assert.ok(!git("-C", copy, "log", "--format=%B").includes("Private test"));
});

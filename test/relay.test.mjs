import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "../backend/main.mjs";
import { create } from "../core/book.mjs";
import { example } from "../core/source.mjs";
import { lock, unlock } from "../storage/vault.mjs";

test("two relay writers cannot replace the same revision, including after restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const relayFile = join(root, "book.rag");
  const server = await start({ relayFile });
  t.after(server.close);
  const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get("relay");
  const headers = { authorization: "Bearer " + token, "content-type": "application/octet-stream" };
  const url = server.origin + "/relay";
  const pass = "local only password";
  const book = await create(example());
  const file = await lock(book, pass);
  const put = (extra, body = file) =>
    fetch(url, { method: "PUT", headers: { ...headers, ...extra }, body });
  assert.equal((await put({})).status, 412);
  const initial = await put({ "if-none-match": "*" });
  const tag = initial.headers.get("etag");
  assert.equal(initial.status, 204);
  assert.ok(tag);
  assert.equal((await put({ "if-none-match": "*" })).status, 412);
  const another = await lock(book, pass);
  const results = await Promise.all([
    put({ "if-match": tag }, another),
    put({ "if-match": tag }, another),
  ]);
  assert.equal(results.filter((r) => r.status === 204).length, 1);
  assert.deepEqual(await readFile(relayFile), Buffer.from(another));
  await assert.rejects(unlock(another, "wrong password"));
  await server.close();
  const restarted = await start({ token, relayFile });
  t.after(restarted.close);
  const response = await fetch(restarted.origin + "/relay", { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(await unlock(new Uint8Array(await response.arrayBuffer()), pass), book);
});
test("external origins require canonical HTTPS", async () => {
  for (const publicOrigin of [
    "http://example.org",
    "https://example.org/path",
    "https://example.org/",
  ]) {
    await assert.rejects(start({ publicOrigin }), /HTTPS/);
  }
});

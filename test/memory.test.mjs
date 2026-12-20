import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../backend/main.mjs";
import { change } from "../core/book.mjs";

test("default servers are independent, ephemeral and need no database or key", async (t) => {
  const open = async () => {
    const service = await start();
    t.after(service.close);
    const key = new URLSearchParams(new URL(service.url).hash.slice(1)).get("session");
    return async (patches) => {
      const response = await fetch(service.origin + "/sync", {
        method: patches ? "POST" : "GET",
        headers: { authorization: "Bearer " + key, "content-type": "application/json" },
        body: patches ? JSON.stringify(patches) : undefined,
      });
      assert.equal(response.status, 200);
      return response.json();
    };
  };
  const left = await open();
  const right = await open();
  const a = (await left()).snapshot;
  const b = (await right()).snapshot;
  assert.notEqual(a[1], b[1]);
  assert.deepEqual(a[4], [["sheet1", "Sheet1", 'let view = cells "Sheet" []', []]]);
  const { patch, next } = await change(a, [["rename", "sheet1", "Just this session"]]);
  await left([patch]);
  assert.deepEqual((await left()).snapshot, next);
  assert.deepEqual((await right()).snapshot, b);
});

test("direct sharing is opt-in and excludes relay and LSP", async (t) => {
  await assert.rejects(start({ direct: true, relayFile: "book.rag" }), /relay or LSP/);
  await assert.rejects(start({ direct: true, lsp: "stag" }), /relay or LSP/);
  for (const direct of [false, true]) {
    const server = await start({ direct, lsp: null });
    t.after(server.close);
    const html = await (await fetch(server.origin)).text();
    assert.equal(html.includes("rag-direct"), direct);
    const result = await fetch(server.origin + "/sync", { headers: { authorization: "Bearer direct" } });
    assert.equal(result.status, direct ? 200 : 401);
  }
});

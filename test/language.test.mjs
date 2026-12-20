import test from "node:test";
import assert from "node:assert/strict";
import { project, inspect } from "../backend/language.mjs";
import { workspace } from "../frontend/editor/workbook.mjs";
import { create } from "../core/book.mjs";
import { example, sample } from "../core/source.mjs";

test("editor maps bindings, references and diagnostics without modifying the book", async () => {
  const book = await create(example());
  const editor = workspace(book, "overview");
  assert.ok(editor.complete(["Orders", "Invoice"]).includes("A2"));
  assert.deepEqual(editor.definition(["Orders", "amount"]), {
    id: "orders",
    offset: sample.indexOf("amount"),
  });
  const draft = 'let foo = Int.add Orders.amount "secret"\nlet view = cells "Totals" [("A1",foo)]';
  const { rows, origins, spans } = editor.analyse(draft);
  const span = spans.find((x) => x.op === "Int.add");
  assert.equal(origins.get(span.node).definition, 4);
  assert.equal(draft.slice(span.start, span.end), 'Int.add Orders.amount "secret"');
  assert.ok(!JSON.stringify(rows).includes("secret"));
  const missing = editor.analyse("let bad = Int.add salary 2\n" + draft);
  assert.equal(missing.issues[0].message, "Unknown binding salary");
  assert.ok(!JSON.stringify(missing.rows).includes("salary"));
  project(missing.rows);
  assert.equal(missing.origins.get(missing.spans.find((x) => x.op === "Int.add").node).op, "Int.add");
  assert.throws(() => editor.analyse("let view = Orders."));
  assert.ok(editor.complete([]).includes("foo"));
  assert.deepEqual(book[4], example());
});
test("LSP projection only allows primitive types and previous operands", () => {
  for (const row of [
    ["x"],
    ["Int.mul", 0, 1],
    ["Int.add", 0, -1],
    ["Int.div", "0", 0],
    ["Int.mul", 0, 0, "extra"],
    ["let", 0, 0],
  ])
    assert.throws(() => project([["int"], row]));
  assert.equal(project([["bool"], ["string"]]), 'let n0 = false\nlet n1 = ""\n');
});
test("missing Stag executable fails without hanging", async () => {
  await assert.rejects(inspect("/no/such/stag", { rows: [["int"]] }), /unavailable/);
});
test("Stag LSP returns hover and type diagnostics", { skip: !process.env.RAG_LSP }, async () => {
  const run = (type) =>
    inspect(process.env.RAG_LSP, { rows: [["int"], [type], ["Int.mul", 0, 1]], hover: 2 });
  const good = await run("int");
  assert.deepEqual(good.diagnostics, []);
  assert.match(good.hover, /expression : int/);
  const bad = await run("string");
  assert.equal(bad.diagnostics[0].range.start.line, 2);
});

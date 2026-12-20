import test from "node:test";
import assert from "node:assert/strict";
import { create, snapshot, restore, replay, change, head } from "../core/book.mjs";
import { example, blank } from "../core/source.mjs";
import { compute } from "../core/plan.mjs";
import { session } from "../core/session.mjs";
import "../frontend/local/engine.mjs";
import { calculate } from "../frontend/local/bridge.mjs";

const edit = (raw) => ["cell", "orders", "Invoice", "B2", raw];
const output = async (state) =>
  (await compute(state, calculate)).cells.find((c) => c.id === "overview" && c.ref === "B1").value;

test("source, layout, grid edits, additions, rename, removal and clears replay from any checkpoint", async () => {
  const start = await create(example());
  const ops = [
    [edit("7"), ["add", "x", "X", blank]],
    [
      ["cell", "x", "Sheet", "A1", '"héllo ☃"'],
      ["rename", "x", "Budget"],
    ],
    [["source", "orders", example()[0][2].replace("Int.mul", "Int.add")]],
    [edit(""), ["remove", "x"]],
  ];
  const states = [start],
    patches = [];
  for (const batch of ops) {
    const { patch, next } = await change(states.at(-1), batch);
    states.push(next);
    patches.push(patch);
  }
  for (const [i, state] of states.entries()) {
    const copy = await restore(JSON.parse(JSON.stringify(snapshot(state))));
    assert.deepEqual(await replay(copy, patches.slice(i)), states.at(-1));
  }
  assert.equal(await output(start), "36");
  assert.equal(await output(states[1]), "21");
  assert.equal(await output(states[3]), "10");
  assert.equal(await output(states[4]), "15");
  assert.equal(await output(start), "36");
});

test("wrong base, duplicate, fork, malformed and edited records are rejected without mutation", async () => {
  const initial = await create(example());
  const a = await change(initial, [edit("4")]);
  const b = await change(a.next, [edit("5")]);
  const fork = await change(initial, [edit("9")]);
  await assert.rejects(replay(initial, [b.patch]));
  await assert.rejects(replay(initial, [a.patch, a.patch]));
  await assert.rejects(replay(fork.next, [b.patch]));
  await assert.rejects(replay(await create(example()), [a.patch]));
  const corrupt = structuredClone(a.patch);
  corrupt[4][0][4] = "6";
  await assert.rejects(replay(initial, [corrupt]));
  const copy = snapshot(initial);
  copy[4][0][1] = "tampered";
  await assert.rejects(restore(copy));
  for (const op of [
    ["rename", "orders", ""],
    ["cell", "x", "A", "A1", "0"],
    ["cell", "orders", "Invoice", "A0", "1"],
    ["source", "orders", "\ud800"],
    ["unknown", "orders"],
  ])
    await assert.rejects(change(initial, [edit("10"), op]));
  assert.equal(await output(initial), "36");
});

test("publish is atomic and concurrent writes require the exact head", async () => {
  const book = await create(example());
  let writable = false;
  const authority = await session(book, calculate, async () => {
    if (!writable) throw new Error("disk full");
  });
  const a = await change(book, [edit("11")]);
  const b = await change(book, [edit("13")]);
  await assert.rejects(authority.submit([a.patch]), /disk full/);
  assert.equal(authority.read(head(book)), null);
  for (const op of [
    ["source", "orders", "let view = broken"],
    ["cell", "orders", "Invoice", "D2", "12"],
    ["cell", "orders", "Missing", "D3", "1"],
  ]) {
    const bad = await change(book, [op]);
    await assert.rejects(authority.submit([bad.patch]), (err) => !err.message.includes("disk full"));
  }
  writable = true;
  const results = await Promise.allSettled([authority.submit([a.patch]), authority.submit([b.patch])]);
  assert.deepEqual(
    results.map((x) => x.status),
    ["fulfilled", "rejected"],
  );
  assert.deepEqual(authority.read(head(book)).patches, [a.patch]);
  assert.deepEqual(authority.read().snapshot, a.next);
  assert.equal(authority.read(head(a.next)), null);
});

test("integer precision, source errors, cycles and formula edits", async () => {
  const book = await create(example());
  const formula = (raw) => ["cell", "orders", "Invoice", "E2", raw];
  const { next } = await change(book, [formula("Int.div B2 0"), edit("3000000000000000001")]);
  assert.equal(await output(next), "9000000000000000003");
  assert.equal((await compute(next, calculate)).cells.find((c) => c.ref === "E2").value, "#DIV/0");
  for (const [raw, code] of [
    ["Int.add E2 1", "#CYCLE"],
    ["bogus", "#NAME"],
    ["Int.mul 2", "#PARSE"],
    ["9223372036854775808", "#RANGE"],
    ["Int.add true 2", "#TYPE"],
    ["F2", "#REF"],
  ]) {
    const { next } = await change(book, [formula(raw)]);
    const cell = (await compute(next, calculate)).cells.find((c) => c.ref === "E2");
    assert.equal(cell.value, code);
    assert.ok(cell.error);
    assert.equal(await output(next), "36");
  }
});

test("compact a large suffix atomically, then return a snapshot to a lagging peer", async () => {
  const book = await create(example());
  const app = await session(book, calculate);
  let state = book;
  const batch = [];
  for (let i = 0; i < 1024; i++) {
    const { next, patch } = await change(state, [edit(String(i))]);
    state = next;
    batch.push(patch);
  }
  await app.submit(batch);
  const { next, patch } = await change(state, [edit("12")]);
  await app.submit([patch]);
  assert.deepEqual(app.read(head(book)).snapshot, next);
  assert.equal(await output(next), "36");
});

test("source and cell expressions share local names, module paths and dependency updates", async () => {
  const book = await create([
    ["base", "Rates", 'let factor = input 2 let view = cells "Data" [("A1",factor)]', []],
    [
      "calc",
      "Annual report",
      'let quantity = 5 let gross = Int.mul quantity Rates.factor let view = cells "Report" [("B1",gross)]',
      [
        ["Report", "A1", "Int.add quantity Rates.Data.A1"],
        ["Report", "A2", "Int.mul gross Rates.A1"],
        ["Report", "A3", '"Rates.factor"'],
      ],
    ],
    ["total", "Total", 'let view = cells "Summary" [("C1",Annual_report.gross)]', []],
  ]);
  const values = async (b) => (await compute(b, calculate)).cells.map((c) => c.value);
  assert.deepEqual(await values(book), ["2", "10", "7", "20", "Rates.factor", "10"]);
  const { next } = await change(book, [["cell", "base", "Data", "A1", "Int.add 2 3"]]);
  assert.deepEqual(await values(next), ["5", "25", "10", "125", "Rates.factor", "25"]);
  const moved = await change(next, [["rename", "base", "New rates"]]);
  assert.deepEqual(await values(moved.next), await values(next));
  assert.match(moved.next[4][1][2], /New_rates\.factor/);
  assert.equal(moved.next[4][1][3][0][2], "Int.add quantity New_rates.Data.A1");
  assert.deepEqual(await replay(next, [moved.patch]), moved.next);
  for (const [op, reason] of [
    [["cell", "base", "Data", "A1", "Annual_report.gross"], /Circular/],
    [["cell", "calc", "Report", "A2", "=quantity"], /Unsupported/],
    [["remove", "base"], /Unknown view/],
    [["rename", "total", "Rates"], /Ambiguous/],
  ]) {
    const changed = await change(book, [op]);
    const { cells } = await compute(changed.next, calculate);
    assert.ok(cells.some((c) => c.error && reason.test(c.error)));
  }
});
test("legacy snapshots keep literal text and old changes replay before upgrading", async () => {
  const oldSource = 'let text = input "hello" let view = cells "Sheet" [("B1", text)]';
  const make = async (rev, parent, raw) => {
    const body = [
      "rag/1",
      "old",
      rev,
      parent,
      [
        [
          "v",
          "Old",
          oldSource,
          [
            ["Sheet", "A1", raw],
            ["Sheet", "A2", "=Int.add 2 3"],
            ["Sheet", "B1", "=text"],
          ],
        ],
      ],
    ];
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(body)));
    return [...body, Buffer.from(digest).toString("hex")];
  };
  const initial = await restore(await make(0, null, "bare words"));
  const updated = await make(1, head(initial), "no quotes");
  const legacy = await replay(initial, [
    ["diff/1", "old", 1, head(initial), [["cell", "v", "Sheet", "A1", "no quotes"]], head(updated)],
  ]);
  assert.deepEqual(
    (await compute(legacy, calculate)).cells.map((c) => c.value),
    ["=text", "no quotes", "5"],
  );
  const { patch, next } = await change(legacy, [["cell", "v", "Sheet", "C1", "text"]]);
  assert.equal(next[0], "rag/2");
  assert.deepEqual(await replay(legacy, [patch]), next);
  assert.deepEqual(
    (await compute(next, calculate)).cells.map((c) => c.value),
    ["=text", "no quotes", "5", "=text"],
  );
});

test("late bindings heal across views and checkpoints without rewriting formulas", async () => {
  const book = await create(example());
  const app = await session(book, calculate);
  const broken = await change(book, [edit("salary"), ["cell", "orders", "Invoice", "F1", '"#NAME"']]);
  const result = await app.submit([broken.patch]);
  assert.equal(result.display.cells.find((c) => c.ref === "F1").error, undefined);
  const saved = await restore(snapshot(broken.next));
  assert.equal(await output(saved), "#NAME");
  const changed = await change(saved, [edit("wages")]);
  const updated = await app.submit([changed.patch]);
  assert.equal(
    updated.display.cells.find((c) => c.id === "overview" && c.ref === "B1").error,
    "Unknown binding wages",
  );
  const fix = await change(changed.next, [["source", "orders", "let wages = 10\n" + example()[0][2]]]);
  await app.submit([fix.patch]);
  const restored = await replay(saved, [changed.patch, fix.patch]);
  assert.equal(await output(restored), "30");
  assert.deepEqual(restored[4][0][3], changed.next[4][0][3]);
  assert.deepEqual(app.read().display, await compute(restored, calculate));
});

test("disambiguating a view restores references to the remaining module", async () => {
  const book = await create(example());
  const duplicate = await change(book, [["add", "copy", "Orders", blank]]);
  assert.equal(await output(duplicate.next), "#REF");
  const fixed = await change(duplicate.next, [["rename", "copy", "Copy"]]);
  assert.equal(await output(fixed.next), "36");
});

test("broken text survives renames and references recover after edits", async () => {
  const start = await create([
    [
      "x",
      "X",
      blank,
      [
        ["Sheet", "A1", "Int.add Y.rate"],
        ["Sheet", "A2", "Y.rate"],
        ["Sheet", "A3", "B3"],
        ["Sheet", "B3", "A3"],
      ],
    ],
  ]);
  const values = async (b) => (await compute(b, calculate)).cells.map((c) => c.value);
  assert.deepEqual(await values(start), ["#PARSE", "#REF", "#CYCLE", "#CYCLE"]);
  const { next } = await change(start, [
    ["add", "y", "Y", "let rate = 4 " + blank],
    ["cell", "x", "Sheet", "B3", "7"],
  ]);
  const renamed = await change(next, [["rename", "y", "New rates"]]);
  assert.equal(renamed.next[4][0][3][0][2], "Int.add Y.rate");
  assert.deepEqual(await values(renamed.next), ["#PARSE", "4", "7", "7"]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { create, snapshot, restore, replay, change, head } from "../core/book.mjs";
import { example, blank } from "../core/source.mjs";
import { compile, compute } from "../core/plan.mjs";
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
    edit("x"),
    ["source", "orders", "let view = broken"],
    ["cell", "orders", "Invoice", "D2", "12"],
    ["cell", "orders", "Invoice", "D3", "D3"],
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
  for (const raw of ["Int.add E2 1", "bogus", "Int.mul 2", "9223372036854775808"]) {
    const { next } = await change(book, [formula(raw)]);
    assert.throws(() => compile(next));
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
  const moved=await change(next,[["rename","base","New rates"]]);
  assert.deepEqual(await values(moved.next),await values(next));
  assert.match(moved.next[4][1][2],/New_rates\.factor/);
  assert.equal(moved.next[4][1][3][0][2],"Int.add quantity New_rates.Data.A1");
  assert.deepEqual(await replay(next,[moved.patch]),moved.next);
  for (const [op, reason] of [
    [["cell", "base", "Data", "A1", "Annual_report.gross"], /Circular/],
    [["cell", "calc", "Report", "A2", "=quantity"], /Unsupported/],
    [["remove", "base"], /Unknown view/],
    [["rename", "total", "Rates"], /Ambiguous/],
  ]) {
    const changed = await change(book, [op]);
    assert.throws(() => compile(changed.next), reason);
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

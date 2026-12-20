// Portable editor subset until Stag exposes its parser at runtime.
// This only produces data. Never execute workbook source in the host.
import { check, address, id } from "./schema.mjs";

export const blank = 'let view = cells "Sheet" []';
export const initialViews = (withExample = false) =>
  withExample ? example() : [["sheet1", "Sheet1", blank, []]];

export const sample = `let price = input 12
let count = input 3
let amount = Int.mul price count

let view = vbox [
  cells "Invoice" [
    ("A1", "Item"); ("B1", "Price"); ("C1", "Units"); ("D1", "Total");
    ("B2", price); ("C2", count); ("D2", amount)
  ];
  hbox [
    cells "Notes" [("A1", "Notes")];
    cells "Summary" [("A1", "Subtotal"); ("B1", amount)]
  ]
]`;
export const example = () => [
  ["orders", "Orders", sample, [["Invoice", "A2", '"Notebooks"']]],
  ["overview", "Overview", 'let view = cells "Totals" [("A1", "Orders"); ("B1", Orders.amount)]', []],
];

const integer = /^-?\d+$/;
const name = /^[a-z_][a-zA-Z0-9_]*$/;
export const operations = Object.freeze(["Int.add", "Int.sub", "Int.mul", "Int.div"]);
const ops = new Set(operations);

class ParseError extends Error {}
function reader(source, onModule) {
  function check(valid, message) {
    if (!valid) throw new ParseError(message);
  }
  const token = /\s+|\(\*[\s\S]*?\*\)|"(?:[^"\\]|\\.)*"|-?\d+|[a-zA-Z_][\w.]*|[\[\]();,=]|./gy;
  let t,
    lastEnd,
    line = 1;
  function step() {
    do {
      if (t) line += t[0].split("\n").length - 1;
      t = token.exec(source);
    } while (t && (/^\s/.test(t[0]) || t[0].startsWith("(*")));
  }
  step();
  const at = () => "line " + line;
  const take = (expected) => {
    check(
      t && (!expected || t[0] === expected),
      "Expected " + (expected || "expression") + " at " + at(),
    );
    const word = t[0];
    lastEnd = t.index + word.length;
    step();
    return word;
  };
  function string() {
    const word = take();
    check(word.startsWith('"'), "Expected a quoted string at " + at());
    let s;
    try {
      s = JSON.parse(word);
    } catch {
      throw new ParseError("Invalid quoted string at " + at());
    }
    check(s.isWellFormed(), "Invalid text");
    return s;
  }
  function list(item) {
    take("[");
    const xs = [];
    while (t && t[0] !== "]") {
      xs.push(item());
      if (t?.[0] !== ";") break;
      step();
    }
    take("]");
    return xs;
  }
  function expr(depth = 0) {
    const start = t?.index;
    const x = expression(depth);
    return { ...x, start, end: lastEnd };
  }
  function expression(depth) {
    check(depth <= 48, "Expression too deep");
    if (t?.[0].startsWith('"')) return { literal: string() };
    const start = t?.index;
    const word = take();
    if (integer.test(word)) return { literal: [word] };
    if (word === "true" || word === "false") return { literal: word === "true" };
    if (word === "(") {
      const x = expr(depth + 1);
      take(")");
      return x;
    }
    if (ops.has(word)) return { op: word, a: expr(depth + 1), b: expr(depth + 1) };
    if (word === "cell") return { ref: [string(), string(), string()] };
    if (address(word)) return { here: word };
    if (/^[A-Z]\w*\./.test(word)) {
      const parts = word.split(".");
      const member = parts.pop();
      check(
        (parts.length === 1 && (name.test(member) || address(member))) ||
          (parts.length === 2 && id(parts[1]) && address(member)),
        "Invalid module path at " + at(),
      );
      onModule?.(parts[0], start);
      return { path: parts, member };
    }
    check(name.test(word), "Unsupported expression at " + at());
    return { name: word };
  }
  const end = () => check(!t, "Unexpected syntax at " + at());
  function view() {
    const names = new Map(),
      grids = new Map();
    function layout(depth) {
      check(depth < 12, "Layout too deep");
      const kind = take();
      if (kind === "hbox" || kind === "vbox") {
        const children = list(() => layout(depth + 1));
        check(children.length, "Empty box");
        return { kind, children };
      }
      check(kind === "cells", "Expected cells, hbox or vbox at " + at());
      const grid = string();
      check(id(grid) && !grids.has(grid), "Invalid or duplicate grid");
      check(grids.size < 32, "Use at most 32 grids per view");
      const fixed = new Map();
      list(() => {
        take("(");
        const ref = string();
        take(",");
        const start = t?.index;
        const x = expr();
        x.source = source.slice(start, t?.index).trimEnd();
        take(")");
        check(address(ref) && !fixed.has(ref), "Invalid or duplicate address");
        fixed.set(ref, x);
      });
      grids.set(grid, fixed);
      return { kind, grid };
    }
    for (;;) {
      take("let");
      const definition = t?.index;
      const key = take();
      take("=");
      if (key === "view") {
        const root = layout(0);
        end();
        return { names, grids, root };
      }
      check(
        name.test(key) && !names.has(key) && !["input", "cell", "let", "true", "false"].includes(key),
        "Invalid or duplicate binding at " + at(),
      );
      const input = t?.[0] === "input";
      if (input) step();
      const x = expr();
      check(!input || Object.hasOwn(x, "literal"), "Inputs need a literal");
      names.set(key, { ...(input ? { input: x.literal, start: x.start, end: x.end } : x), definition });
    }
  }
  return {
    view() {
      try {
        return view();
      } catch (error) {
        error.offset = t?.index ?? source.length;
        throw error;
      }
    },
    formula() {
      try {
        const x = expr();
        end();
        return x;
      } catch (error) {
        if (!(error instanceof ParseError)) throw error;
        return { fault: ["#PARSE", error.message] };
      }
    },
  };
}

export const parseView = (source) => reader(source).view();
export const parseEntry = (source) => reader(source).formula();

export function moduleName(title) {
  const word = title.trim().replace(/\s+/g, "_");
  if (!/^[A-Za-z]\w*$/.test(word)) return null;
  return word[0].toUpperCase() + word.slice(1);
}

// Keep old digests verifiable. Convert v1 raw text only for display and
// when taking the first v2 edit, after any legacy diffs have replayed.
export function viewsOf(book) {
  if (book[0] === "rag/2") return book[4];
  return book[4].map(([key, title, source, edits]) => {
    const { names, grids } = parseView(source);
    const cells = edits.map(([grid, ref, raw]) => {
      const variable = grids.get(grid)?.get(ref)?.name;
      const initial = names.get(variable)?.input;
      let expr;
      if (typeof initial === "string") expr = JSON.stringify(raw);
      else if (integer.test(raw)) expr = raw;
      else if (raw.startsWith("=")) expr = raw.slice(1);
      else expr = JSON.stringify(raw.startsWith("'") ? raw.slice(1) : raw);
      return [grid, ref, expr];
    });
    return [key, title, source, cells];
  });
}

// Rebind paths by the original view identity, once per atomic batch.
// Parser spans preserve comments, string literals and original formatting.
export function renameModules(previous, views) {
  const titles = new Map(views.map(([id, title]) => [id, moduleName(title)]));
  const changes = new Map(),
    seen = new Set();
  for (const [id, title] of previous) {
    const from = moduleName(title);
    // An ambiguous module has no unique identity to follow through a rename.
    if (seen.has(from)) changes.delete(from);
    else if (from && titles.has(id) && titles.get(id) !== from) changes.set(from, titles.get(id));
    seen.add(from);
  }
  if (!changes.size) return;
  function update(source, mode) {
    const refs = [];
    const parsed = reader(source, (name, offset) => refs.push({ name, offset }))[mode]();
    // Preserve malformed cell text verbatim until it can be parsed.
    if (parsed.fault) return source;
    let start = 0;
    const chunks = [];
    for (const { name, offset } of refs) {
      if (!changes.has(name)) continue;
      const to = changes.get(name);
      check(to && to !== "Int", "Use a valid module name for a referenced view");
      chunks.push(source.slice(start, offset), to);
      start = offset + name.length;
    }
    chunks.push(source.slice(start));
    return chunks.join("");
  }
  for (const view of views) {
    view[2] = update(view[2], "view");
    for (const entry of view[3]) entry[2] = update(entry[2], "formula");
  }
}

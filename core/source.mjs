// Portable editor subset until Stag exposes its parser at runtime.
// This only produces data. Never execute workbook source in the host.
import { check, address, id } from "./book.mjs";

export const blank = 'let view = cells "Sheet" []';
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
  ["orders", "Orders", sample, [["Invoice", "A2", "Notebooks"]]],
  [
    "overview",
    "Overview",
    'let view = cells "Totals" [("A1", "Orders"); ("B1", cell "orders" "Invoice" "D2")]',
    [],
  ],
];

const integer = /^-?\d+$/;
const name = /^[a-z_][a-zA-Z0-9_]*$/;
const ops = new Set(["Int.add", "Int.sub", "Int.mul", "Int.div"]);

function reader(source) {
  const token = /\s+|\(\*[\s\S]*?\*\)|"(?:[^"\\]|\\.)*"|-?\d+|[a-zA-Z_][\w.]*|[\[\]();,=]|./gy;
  let t,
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
    step();
    return word;
  };
  function string() {
    const word = take();
    check(word.startsWith('"'), "Expected a quoted string at " + at());
    const s = JSON.parse(word);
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
    check(depth <= 48, "Expression too deep");
    if (t?.[0].startsWith('"')) return { literal: string() };
    const word = take();
    if (integer.test(word)) return { literal: [word] };
    if (word === "(") {
      const x = expr(depth + 1);
      take(")");
      return x;
    }
    if (ops.has(word)) return { op: word, a: expr(depth + 1), b: expr(depth + 1) };
    if (word === "cell") return { ref: [string(), string(), string()] };
    if (address(word)) return { here: word };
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
        const x = expr();
        take(")");
        check(address(ref) && !fixed.has(ref), "Invalid or duplicate address");
        fixed.set(ref, x);
      });
      grids.set(grid, fixed);
      return { kind, grid };
    }
    for (;;) {
      take("let");
      const key = take();
      take("=");
      if (key === "view") {
        const root = layout(0);
        end();
        return { names, grids, root };
      }
      check(
        name.test(key) && !names.has(key) && !["input", "cell", "let"].includes(key),
        "Invalid or duplicate binding at " + at(),
      );
      const input = t?.[0] === "input";
      if (input) step();
      const x = expr();
      check(!input || Object.hasOwn(x, "literal"), "Inputs need an integer or text literal");
      names.set(key, input ? { input: x.literal } : x);
    }
  }
  return {
    view,
    formula() {
      const x = expr();
      end();
      return x;
    },
  };
}

export const parseView = (source) => reader(source).view();
export function parseEntry(raw) {
  if (raw.startsWith("=")) return reader(raw.slice(1)).formula();
  if (raw.startsWith("'")) return { literal: raw.slice(1) };
  return { literal: integer.test(raw) ? [raw] : raw };
}

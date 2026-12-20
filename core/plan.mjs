import { check, encode, limit } from "./book.mjs";
import { parseView, parseEntry } from "./source.mjs";

const key = (...parts) => JSON.stringify(parts);
const inputKey = (view, name) => key(view, name);
const position = (view, grid, ref) => key(view, grid, ref);

// Lower the whole workbook at once so view boundaries do not affect
// dependencies. Source-owned cells can only be edited through input slots.
export function compile(book) {
  const definitions = new Map(),
    cells = new Map(),
    overrides = new Map();
  const views = [];
  for (const [id, title, source, edits] of book[4]) {
    const { names, grids, root } = parseView(source);
    views.push({ id, title, root, grids: [...grids.keys()] });
    for (const [name, x] of names) definitions.set(inputKey(id, name), { id, x });
    for (const [grid, fixed] of grids) {
      for (const [ref, x] of fixed) {
        const input = names.get(x.name)?.input;
        const entry = { id, grid, ref, x, locked: input === undefined };
        if (!entry.locked) entry.slot = inputKey(id, x.name);
        cells.set(position(id, grid, ref), entry);
      }
    }
    for (const [grid, ref, raw] of edits) {
      check(grids.has(grid), "Clear edited cells before removing their grid");
      const k = position(id, grid, ref);
      const entry = cells.get(k);
      check(!entry?.locked, "Clear the edited cell before defining a formula there");
      if (entry) {
        const initial = definitions.get(entry.slot).x.input;
        check(!overrides.has(entry.slot), "Only one edit location per input is allowed");
        if (Array.isArray(initial)) check(/^-?\d+$/.test(raw), "Expected an integer");
        overrides.set(entry.slot, Array.isArray(initial) ? [raw] : raw);
      } else {
        cells.set(k, { id, grid, ref, x: parseEntry(raw), locked: false });
      }
    }
  }
  check(cells.size <= 4096, "This editor supports 4096 populated cells");
  const instructions = [],
    values = [],
    visiting = new Set(),
    cache = new Map();
  function emit(...args) {
    check(instructions.length < 12000, "Too many expressions");
    const n = String(instructions.length);
    instructions.push([n, ...args]);
    return n;
  }
  function literal(value) {
    if (Array.isArray(value)) {
      const digits = value[0];
      check(
        digits.length <= 20 && BigInt.asIntN(64, BigInt(digits)) === BigInt(digits),
        "Expected a signed 64-bit integer",
      );
      value = [String(BigInt(digits))];
    }
    values.push(value);
    return emit();
  }
  function resolve(k, depth) {
    if (cache.has(k)) return cache.get(k);
    check(!visiting.has(k), "Circular reference");
    const entry = definitions.get(k) ?? cells.get(k);
    check(entry, "Unknown binding or cell " + k);
    visiting.add(k);
    const node = lower(entry.x, entry, depth + 1, k);
    visiting.delete(k);
    cache.set(k, node);
    return node;
  }
  function lower(x, entry, depth, k) {
    check(depth < 128, "Dependency chain too deep");
    if ("literal" in x) return literal(x.literal);
    if ("input" in x) return literal(overrides.get(k) ?? x.input);
    if (x.op) return emit(x.op, lower(x.a, entry, depth + 1), lower(x.b, entry, depth + 1));
    if (x.name) return resolve(inputKey(entry.id, x.name), depth);
    if (x.here) return resolve(position(entry.id, entry.grid, x.here), depth);
    return resolve(position(...x.ref), depth);
  }
  for (const k of definitions.keys()) resolve(k, 0);
  const outputs = [...cells.keys()].map((k) => resolve(k, 0));
  const indices = [...new Set(outputs)];
  const request = [[instructions, indices], values];
  encode(request);
  return {
    views,
    cells: [...cells.values()].map(({ id, grid, ref, locked }) => ({ id, grid, ref, locked })),
    outputs,
    indices,
    message: JSON.stringify(request),
  };
}

export async function compute(book, evaluate) {
  const { views, cells, message, outputs, indices } = compile(book);
  const values = await evaluate(message);
  check(
    Array.isArray(values) &&
      values.length === indices.length &&
      values.every((x) => typeof x === "string"),
    "Invalid calculation response",
  );
  const byKey = new Map(indices.map((k, i) => [k, values[i]]));
  let size = 0;
  const result = {
    views,
    cells: cells.map((c, i) => {
      const value = byKey.get(outputs[i]);
      size += value.length;
      check(size <= limit, "Calculated display exceeds 4 MiB");
      return { ...c, value };
    }),
  };
  encode(result);
  return result;
}

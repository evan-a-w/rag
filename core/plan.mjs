import { check, encode, limit } from "./book.mjs";
import { parseView, parseEntry, moduleName, viewsOf } from "./source.mjs";

export const isFault = (value) =>
  Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string");

const key = (...parts) => JSON.stringify(parts);
const inputKey = (view, name) => key(view, name);
const position = (view, grid, ref) => key(view, grid, ref);

// Lower the whole workbook at once so view boundaries do not affect
// dependencies. Source-owned cells can only be edited through input slots.
export function compile(book) {
  return compileViews(viewsOf(book));
}

export function compileViews(sources, trace) {
  const definitions = new Map(),
    cells = new Map(),
    overrides = new Set(),
    modules = new Map(),
    byId = new Map();
  const views = [];
  for (const [id, title, source, edits] of sources) {
    const { names, grids, root } = parseView(source);
    const view = { id, title, root, grids: [...grids.keys()] };
    views.push(view);
    byId.set(id, view);
    const module = moduleName(title);
    if (module) modules.set(module, modules.has(module) ? null : view);
    for (const [name, x] of names) definitions.set(inputKey(id, name), { id, x });
    for (const [grid, fixed] of grids) {
      for (const [ref, x] of fixed) {
        const input = names.get(x.name)?.input;
        const expression =
          input === undefined ? x.source : Array.isArray(input) ? input[0] : JSON.stringify(input);
        const entry = { id, grid, ref, x, expression, locked: input === undefined };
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
        check(!overrides.has(entry.slot), "Only one edit location per input is allowed");
        overrides.add(entry.slot);
        definitions.set(entry.slot, { id, grid, edited: true, x: parseEntry(raw) });
      } else {
        cells.set(k, { id, grid, ref, edited: true, x: parseEntry(raw), locked: false });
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
  // Two strings encode a Stag Fault. Integers have exactly one element.
  function fault(code, message) {
    values.push([code, message.length > 200 ? message.slice(0, 199).toWellFormed() + "…" : message]);
    return emit();
  }
  function literal(value) {
    if (Array.isArray(value)) {
      const digits = value[0];
      if (digits.length > 20 || BigInt.asIntN(64, BigInt(digits)) !== BigInt(digits))
        return fault("#RANGE", "Expected a signed 64-bit integer");
      value = [String(BigInt(digits))];
    }
    values.push(value);
    return emit();
  }
  function resolve(k, depth, missing) {
    if (cache.has(k)) return cache.get(k);
    if (visiting.has(k)) return fault("#CYCLE", "Circular reference");
    const entry = definitions.get(k) ?? cells.get(k);
    if (!entry) return fault(...missing);
    visiting.add(k);
    const node = lower(entry.x, entry, depth + 1);
    visiting.delete(k);
    cache.set(k, node);
    return node;
  }
  function lower(x, entry, depth) {
    if (!trace) return lowerExpression(x, entry, depth);
    try {
      const node = lowerExpression(x, entry, depth);
      if (!entry.edited) trace(entry.id, x, Number(node));
      return node;
    } catch (error) {
      error.location ??= { id: entry.id, edited: entry.edited, start: x.start, end: x.end };
      throw error;
    }
  }
  function lowerExpression(x, entry, depth) {
    check(depth < 128, "Dependency chain too deep");
    if (x.fault) return fault(...x.fault);
    if ("literal" in x) return literal(x.literal);
    if ("input" in x) return literal(x.input);
    if (x.op) return emit(x.op, lower(x.a, entry, depth + 1), lower(x.b, entry, depth + 1));
    if (x.name)
      return resolve(inputKey(entry.id, x.name), depth, ["#NAME", "Unknown binding " + x.name]);
    if (x.here || x.path) {
      const view = x.path ? modules.get(x.path[0]) : byId.get(entry.id);
      if (view === null) return fault("#REF", "Ambiguous view " + x.path[0]);
      if (!view) return fault("#REF", "Unknown view " + x.path[0]);
      if (x.path && /^[a-z_]/.test(x.member))
        return resolve(inputKey(view.id, x.member), depth, [
          "#NAME",
          "Unknown binding " + x.path[0] + "." + x.member,
        ]);
      const grid = x.path ? x.path[1] : entry.grid;
      if (!grid && view.grids.length !== 1)
        return fault("#REF", "Specify the grid name in " + view.title);
      const target = grid ?? view.grids[0],
        ref = x.member ?? x.here;
      return resolve(position(view.id, target, ref), depth, [
        "#REF",
        "Unknown cell " + view.title + "." + target + "." + ref,
      ]);
    }
    return resolve(position(...x.ref), depth, ["#REF", "Unknown cell " + x.ref.join(".")]);
  }
  for (const k of definitions.keys()) resolve(k, 0);
  const outputs = [...cells.keys()].map((k) => resolve(k, 0));
  const indices = [...new Set(outputs)];
  const request = [[instructions, indices], values];
  encode(request);
  return {
    views,
    cells: [...cells.values()].map(({ id, grid, ref, locked, expression }) => ({
      id,
      grid,
      ref,
      locked,
      expression,
    })),
    outputs,
    indices,
    instructions,
    values,
    message: JSON.stringify(request),
  };
}

export async function compute(book, evaluate) {
  const { views, cells, message, outputs, indices } = compile(book);
  const values = await evaluate(message);
  check(
    Array.isArray(values) &&
      values.length === indices.length &&
      values.every((x) => typeof x === "string" || isFault(x)),
    "Invalid calculation response",
  );
  const byKey = new Map(indices.map((k, i) => [k, values[i]]));
  let size = 0;
  const result = {
    views,
    cells: cells.map((c, i) => {
      const output = byKey.get(outputs[i]);
      const [value, error] = Array.isArray(output) ? output : [output];
      size += value.length + (error?.length ?? 0);
      check(size <= limit, "Calculated display exceeds 4 MiB");
      return error ? { ...c, value, error } : { ...c, value };
    }),
  };
  encode(result);
  return result;
}

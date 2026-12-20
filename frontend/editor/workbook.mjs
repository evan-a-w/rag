import { parseView, moduleName, operations, viewsOf } from "../../core/source.mjs";
import { compileViews, isFault } from "../../core/plan.mjs";

// Retain the last valid symbol table while a path or expression is incomplete.
export function workspace(book, id) {
  const views = viewsOf(book);
  const modules = new Map();
  let current;
  for (const [key, title, source, edits] of views) {
    const view = { key, edits, parsed: parseView(source) };
    if (key === id) current = view;
    const name = moduleName(title);
    if (name) modules.set(name, modules.has(name) ? null : view);
  }
  function complete(path) {
    if (!path.length)
      return [
        ...current.parsed.names.keys(),
        ...Array.from(modules)
          .filter(([, v]) => v)
          .map(([name]) => name),
        "Int",
        "let",
        "input",
        "view",
        "cells",
        "hbox",
        "vbox",
        "true",
        "false",
        "cell",
      ];
    if (path.length === 1 && path[0] === "Int") return operations.map((op) => op.split(".")[1]);
    const view = modules.get(path[0]);
    if (!view || path.length > 2) return [];
    const { names, grids } = view.parsed;
    const result = new Set(path.length === 1 ? [...names.keys(), ...grids.keys()] : []);
    const grid = path[1] ?? (grids.size === 1 ? grids.keys().next().value : null);
    for (const ref of grids.get(grid)?.keys() ?? []) result.add(ref);
    for (const [g, ref] of view.edits) if (g === grid) result.add(ref);
    return [...result];
  }
  function definition(parts) {
    const target = parts.length === 1 ? current : modules.get(parts[0]);
    if (!target) return;
    const { names, grids } = target.parsed;
    const grid = parts.length === 3 ? parts[1] : grids.size === 1 ? grids.keys().next().value : null;
    const name = parts.at(-1);
    const offset =
      (parts.length < 3 ? names.get(name)?.definition : undefined) ?? grids.get(grid)?.get(name)?.start;
    if (offset !== undefined) return { id: target.key, offset };
  }
  function analyse(source) {
    current.parsed = parseView(source);
    const draft = views.map((view) => (view[0] === id ? [id, view[1], source, view[3]] : view));
    const traced = [];
    const { instructions, values } = compileViews(draft, (key, x, node) => {
      if (key === id) traced.push({ ...x, node });
    });
    // Don't invent Stag types for faults. Omit affected subgraphs and
    // translate the remaining node numbers to language-server lines.
    const rows = [],
      lines = [],
      faults = new Map();
    let i = 0;
    for (const [key, op, a, b] of instructions) {
      let row;
      if (op) {
        if (lines[a] === undefined || lines[b] === undefined) continue;
        row = [op, lines[a], lines[b]];
      } else {
        const value = values[i++];
        if (isFault(value)) {
          faults.set(Number(key), value[1]);
          continue;
        }
        row = [Array.isArray(value) ? "int" : typeof value === "boolean" ? "bool" : "string"];
      }
      lines[key] = rows.length;
      rows.push(row);
    }
    const issues = [],
      spans = [],
      origins = new Map();
    for (const x of traced) {
      const node = lines[x.node];
      if (faults.has(x.node)) issues.push({ ...x, message: faults.get(x.node) });
      if (node === undefined) continue;
      spans.push({ ...x, node });
      if (x.op || "literal" in x || "input" in x) origins.set(node, x);
    }
    return { rows, origins, spans, issues };
  }
  return { complete, definition, analyse };
}

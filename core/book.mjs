import { check, id, address, text, isSnapshot, isDiff } from "./schema.mjs";
import { viewsOf, renameModules } from "./source.mjs";
export { check } from "./schema.mjs";
// Canonical workbook state contains only ordered arrays, strings and safe
// integers. Caches, observers, passwords and per-window selection stay outside.
const encoder = new TextEncoder();
export const limit = 4 * 1024 * 1024;

export function encode(value) {
  const bytes = encoder.encode(JSON.stringify(value));
  check(bytes.length <= limit, "Workbook or history exceeds 4 MiB");
  return bytes;
}
const tuple = (row, n) => Array.isArray(row) && row.length === n;
const hash = (value) => text(value, 64) && /^[0-9a-f]{64}$/.test(value);
const validName = (v) => text(v, 80) && v.trim() && !/[\x00-\x1f]/.test(v);
const lookup = (rows, key) => rows.find(([k]) => k === key);
const freeze = (a) => {
  if (Array.isArray(a)) {
    for (const x of a) freeze(x);
    Object.freeze(a);
  }
  return a;
};

async function digest(body) {
  const bytes = await crypto.subtle.digest("SHA-256", encode(body));
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, "0")).join("");
}

function validate(views) {
  check(Array.isArray(views) && views.length > 0 && views.length <= 64, "Use 1–64 views");
  const ids = new Set();
  for (const view of views) {
    check(tuple(view, 4));
    const [key, name, source, cells] = view;
    check(id(key) && !ids.has(key) && validName(name) && text(source, 65536));
    ids.add(key);
    check(Array.isArray(cells) && cells.length <= 10000);
    const keys = new Set();
    for (const entry of cells) {
      check(tuple(entry, 3));
      const [grid, ref, raw] = entry;
      const k = grid + ":" + ref;
      check(id(grid) && address(ref) && !keys.has(k) && text(raw, 8192) && raw.length);
      keys.add(k);
    }
  }
}

async function seal(bookId, revision, parent, views, version = "rag/2") {
  validate(views);
  check(id(bookId) && Number.isSafeInteger(revision) && revision >= 0);
  check(revision === 0 ? parent === null : hash(parent));
  const body = freeze([version, bookId, revision, parent, views]);
  const state = Object.freeze([...body, await digest(body)]);
  encode(state);
  return state;
}

export const create = (views, key = crypto.randomUUID()) => seal(key, 0, null, structuredClone(views));
export const head = (state) => state[5];
export const snapshot = (state) => structuredClone(state);

export async function restore(raw) {
  check(tuple(raw, 6) && isSnapshot(raw), "Unsupported snapshot");
  const [, key, revision, parent, views, expected] = structuredClone(raw);
  const book = await seal(key, revision, parent, views, raw[0]);
  check(head(book) === expected, "Snapshot digest mismatch");
  return book;
}

// Apply all operations to a private candidate. Publishing is the caller's
// responsibility, after the complete change has validated and persisted.
function apply(views, op) {
  check(Array.isArray(op) && id(op[1]));
  const [kind, key, value] = op;
  const view = lookup(views, key);
  if (kind === "add") {
    check(!view && tuple(op, 4) && validName(value) && text(op[3], 65536));
    views.push([key, value, op[3], []]);
    return;
  }
  check(view, "Unknown view");
  switch (kind) {
    case "rename":
      check(tuple(op, 3) && validName(value));
      view[1] = value;
      break;
    case "source":
      check(tuple(op, 3) && text(value, 65536));
      view[2] = value;
      break;
    case "remove":
      check(tuple(op, 2));
      views.splice(views.indexOf(view), 1);
      break;
    case "cell": {
      const [, , grid, ref, raw] = op;
      check(tuple(op, 5) && id(grid) && address(ref) && text(raw, 8192));
      const cells = view[3];
      const index = cells.findIndex(([g, r]) => g === grid && r === ref);
      if (index < 0) {
        if (raw) cells.push([grid, ref, raw]);
      } else if (raw) cells[index][2] = raw;
      else cells.splice(index, 1);
      break;
    }
    default:
      throw new Error("Unknown operation");
  }
}

export const change = (base, ops) => transition(base, ops, "diff/2");
async function transition(base, ops, format) {
  const legacy = format === "diff/1";
  check(!legacy || base[0] === "rag/1", "Cannot downgrade a workbook");
  check(Array.isArray(ops) && ops.length && ops.length <= 1000);
  const edits = structuredClone(ops);
  const views = structuredClone(legacy ? base[4] : viewsOf(base));
  for (const op of edits) apply(views, op);
  if (!legacy && edits.some((op) => op[0] === "rename")) renameModules(base[4], views);
  const next = await seal(base[1], base[2] + 1, head(base), views, legacy ? "rag/1" : "rag/2");
  const patch = freeze([format, base[1], next[2], head(base), edits, head(next)]);
  encode(patch);
  return { next, patch };
}

export async function replay(state, patches) {
  check(Array.isArray(patches));
  for (const patch of patches) {
    check(tuple(patch, 6) && isDiff(patch), "Unsupported diff");
    check(
      patch[1] === state[1] && patch[2] === state[2] + 1 && patch[3] === head(state),
      "History conflict. Load the matching snapshot or synchronise first.",
    );
    const { next } = await transition(state, patch[4], patch[0]);
    check(head(next) === patch[5], "Diff digest mismatch");
    state = next;
  }
  return state;
}

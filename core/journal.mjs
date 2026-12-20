import { isSnapshot } from "./schema.mjs";
import { check, head, replay, restore, limit, encode } from "./book.mjs";

// A checkpoint plus a bounded ordered suffix. On compaction peers older
// than the checkpoint get a complete snapshot instead of a partial suffix.
export const maxPatches = 1024;
export function checkpoint(state) {
  return { base: state, state, patches: [], bytes: 0 };
}
export function archive(journal) {
  return journal.patches.length ? ["journal/1", journal.base, journal.patches] : journal.base;
}
export async function recover(record) {
  if (isSnapshot(record)) return checkpoint(await restore(record));
  check(
    Array.isArray(record) && record.length === 3 && record[0] === "journal/1",
    "Unsupported journal",
  );
  encode(record);
  const [, base, patches] = record;
  return append(checkpoint(await restore(base)), patches);
}
export async function append(journal, bundle) {
  check(
    Array.isArray(bundle) && bundle.length > 0 && bundle.length <= maxPatches,
    "Expected an ordered diff bundle",
  );
  const bytes = journal.bytes + encode(bundle).length;
  const state = await replay(journal.state, bundle);
  if (
    journal.patches.length + bundle.length > maxPatches ||
    encode(journal.base).length + bytes + 32 > limit
  )
    return checkpoint(state);
  return { base: journal.base, state, patches: journal.patches.concat(bundle), bytes };
}
export function since(journal, digest) {
  if (digest === head(journal.state)) return [];
  const i = journal.patches.findIndex((p) => p[3] === digest);
  return i < 0 ? null : journal.patches.slice(i);
}

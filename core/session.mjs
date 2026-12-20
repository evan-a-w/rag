import { head } from "./book.mjs";
import { recover, append, archive, since } from "./journal.mjs";
import { compute } from "./plan.mjs";

// One writer per session. Publish only after validation, calculation and
// optional durable storage have all succeeded. On failure keep the old root.
export async function session(initial, evaluate, save = async () => {}) {
  let journal = await recover(initial);
  let display = await compute(journal.state, evaluate);
  let tail = Promise.resolve();
  function read(base) {
    const patches = since(journal, base);
    if (patches?.length === 0) return null;
    return structuredClone({
      display,
      head: head(journal.state),
      ...(patches ? { patches } : { snapshot: journal.state }),
    });
  }
  function submit(bundle) {
    const copy = structuredClone(bundle);
    const task = tail.then(async () => {
      const before = head(journal.state);
      const next = await append(journal, copy);
      const rendered = await compute(next.state, evaluate);
      await save(archive(next));
      journal = next;
      display = rendered;
      return read(before);
    });
    tail = task.catch(() => {});
    return task;
  }
  return { read, submit };
}

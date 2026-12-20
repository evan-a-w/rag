import { head, create, replay, change, check, encode } from "../core/book.mjs";
import { recover, checkpoint, append } from "../core/journal.mjs";
import { session } from "../core/session.mjs";
import { example } from "../core/source.mjs";

function remote(token) {
  let enabled = false;
  async function call(body, base, path = "/sync", signal) {
    const headers = { authorization: "Bearer " + token };
    if (base) headers["x-rag-head"] = base;
    if (body) headers["content-type"] = "application/json";
    const response = await fetch(path, {
      signal,
      method: body ? "POST" : "GET",
      headers,
      body: body ? encode(body) : undefined,
      cache: "no-store",
    });
    if (!response.ok) throw new Error((await response.text()) || "Reopen the private session link");
    enabled = response.headers.get("x-rag-language") === "stag";
    return response.status === 204 ? null : response.json();
  }
  return {
    get inspect() {
      return enabled ? (body, signal) => call(body, null, "/language", signal) : undefined;
    },
    read: (base) => call(null, base),
    submit: (patches) => call(patches),
  };
}

export async function connect(token, initial) {
  let link;
  if (token) link = remote(token);
  else {
    await import("./local/engine.mjs");
    const { calculate } = await import("./local/bridge.mjs");
    link = await session(initial ?? (await create(example())), calculate);
  }
  let journal,
    display,
    anchored = false;
  async function receive(update) {
    if (!update) return false;
    const candidate = update.snapshot
      ? await recover(update.snapshot)
      : await append(journal, update.patches);
    check(head(candidate.state) === update.head, "Replica mismatch");
    if (!journal) anchored = !!initial || !!token;
    else if (candidate.base !== journal.base) anchored = false;
    journal = candidate;
    display = update.display;
    return true;
  }
  await receive(await link.read());
  return {
    inspect: link.inspect,
    get state() {
      return journal.state;
    },
    get display() {
      return display;
    },
    get since() {
      return journal.base[2];
    },
    get dirty() {
      return anchored && journal.patches.length > 0;
    },
    checkpoint() {
      journal = checkpoint(journal.state);
      anchored = true;
    },
    patches() {
      check(anchored && journal.patches.length, "Save a snapshot first or make changes");
      return ["changes/1", structuredClone(journal.patches)];
    },
    refresh: async (ready) => {
      const update = await link.read(head(journal.state));
      if (!ready()) return false;
      return receive(update);
    },
    edit: async (ops) => receive(await link.submit([(await change(journal.state, ops)).patch])),
    importChanges: async (bundle) => {
      check(
        Array.isArray(bundle) && bundle.length === 2 && bundle[0] === "changes/1",
        "Expected a changes file",
      );
      await replay(journal.state, bundle[1]);
      await receive(await link.submit(bundle[1]));
    },
  };
}

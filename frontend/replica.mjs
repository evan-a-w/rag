import { head, create, change, check, encode } from "../core/book.mjs";
import { recover, checkpoint, append, maxPatches } from "../core/journal.mjs";
import { compile, compute } from "../core/plan.mjs";
import { initialViews } from "../core/source.mjs";
import { transport, Offline, Conflict } from "./sync.mjs";

async function calculate(state) {
  await import("./local/engine.mjs");
  const { calculate } = await import("./local/bridge.mjs");
  return compute(state, calculate);
}

export async function connect(token, initial, { sealed = false, password, store, saved, withExample } = {}) {
  const link = token ? transport({ token, sealed, password }) : null;
  let journal,
    display,
    version,
    pending = [],
    anchored = !!initial || !!token || !!saved;
  let storage = store,
    secret = password,
    problem = "";
  async function persist(state, queue, tag) {
    if (storage) await storage.save({ token, sealed, state, pending: queue, version: tag }, secret);
  }
  async function publish(candidate, rendered, queue, tag) {
    const result = rendered ?? (await calculate(candidate.state));
    await persist(candidate.state, queue, tag);
    install(candidate, result, queue, tag);
  }
  function install(candidate, result, queue, tag) {
    if (journal && candidate.base !== journal.base) anchored = false;
    journal = candidate;
    display = result;
    version = tag;
    pending = queue;
  }
  async function receive(update, replace = false) {
    const candidate = update.snapshot
      ? await recover(update.snapshot)
      : await append(journal, update.patches);
    check(head(candidate.state) === update.head, "Replica mismatch");
    if (journal && !replace) {
      check(candidate.state[1] === journal.state[1], "The server is hosting a different workbook");
      check(candidate.state[2] > journal.state[2], "Unexpected or older workbook revision");
    }
    await publish(candidate, update.display, [], update.version);
  }
  if (saved) {
    journal = await recover(saved.state);
    display = await calculate(journal.state);
    pending = saved.pending;
    version = saved.version;
    if (pending.length) check(pending.at(-1)[5] === head(journal.state), "Invalid pending edits");
  } else {
    const update = await link?.read();
    if (update) await receive(update);
    else {
      const state = initial ?? (await create(initialViews(withExample)));
      const result = await calculate(state);
      const created = await link?.write(state, [], null);
      await publish(checkpoint(state), result, [], created?.version);
    }
  }

  function defer(error) {
    if (error instanceof Offline) problem = "Offline";
    else if (error instanceof Conflict) problem = "Conflict";
    else throw error;
  }
  async function submit(bundle) {
    const next = await append(journal, bundle);
    const queue = link ? pending.concat(bundle) : [];
    check(queue.length <= maxPatches, "Reconnect or save a snapshot before adding more offline edits");
    encode(queue);
    // A remembered copy is written before sending, so a killed tab can
    // reconcile a lost acknowledgement by comparing workbook heads.
    if (!link || pending.length) {
      await publish(next, null, queue, version);
      return;
    }
    // A rejected layout or locked cell must never enter the outbox.
    if (!storage && !sealed) compile(next.state);
    const rendered = storage || sealed ? await calculate(next.state) : null;
    await persist(next.state, queue, version);
    if (storage) install(next, rendered, queue, version);

    try {
      const ack = await link.write(next.state, bundle, version);
      check(ack.head === head(next.state), "Unexpected acknowledgement");
      await publish(next, ack.display ?? rendered, [], ack.version);
      problem = "";
      return;
    } catch (error) {
      if (storage && !(error instanceof Conflict || error instanceof Offline)) {
        problem = "Sync failed";
      } else defer(error);
    }
    if (!storage) await publish(next, rendered, queue, version);
  }
  async function refresh(ready) {
    if (!link || (pending.length && problem === "Conflict")) return false;
    const before = journal;
    try {
      const base = pending[0]?.[3] ?? head(journal.state);
      const update = await link.read(pending.length && !sealed ? undefined : base, version);
      if (journal !== before || !ready()) return false;
      if (pending.length) {
        if (update?.head === head(journal.state)) {
          await publish(journal, update.display ?? display, [], update.version);
        } else if (update && update.head !== base) {
          problem = "Conflict";
          return false;
        } else {
          const ack = await link.write(journal.state, pending, update?.version ?? version);
          check(ack.head === head(journal.state), "Unexpected acknowledgement");
          await publish(journal, ack.display ?? display, [], ack.version);
        }
      } else if (update) await receive(update);
      problem = "";
      return !!update;
    } catch (error) {
      if (before === journal) defer(error);
      return false;
    }
  }
  return {
    get inspect() {
      return link?.inspect;
    },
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
    get pending() {
      return pending.length;
    },
    get problem() {
      return problem;
    },
    get conflicted() {
      return problem === "Conflict";
    },
    get remembered() {
      return !!storage;
    },
    async remember(device, pass) {
      if (sealed) check(pass === password, "Use the workbook passphrase");
      await device.save({ token, sealed, state: journal.state, pending, version }, pass);
      storage = device;
      secret = pass;
    },
    async forget() {
      await storage.forget();
      storage = undefined;
    },
    async useServer() {
      const latest = await link.read();
      check(latest, "No server copy available");
      await receive(latest, true);
      problem = "";
    },
    checkpoint() {
      journal = checkpoint(journal.state);
      anchored = true;
    },
    patches() {
      check(anchored && journal.patches.length, "Save a snapshot first or make changes");
      return ["changes/1", structuredClone(journal.patches)];
    },
    refresh,
    edit: async (ops) => submit([(await change(journal.state, ops)).patch]),
    importChanges: async (bundle) => {
      check(
        Array.isArray(bundle) && bundle.length === 2 && bundle[0] === "changes/1",
        "Expected a changes file",
      );
      await submit(bundle[1]);
    },
  };
}

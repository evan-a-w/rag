import { lock, unlock } from "../storage/vault.mjs";
import { check } from "../core/book.mjs";

// One opt-in encrypted working copy per origin. Never persist the passphrase.
// A concurrent tab must reopen the copy before replacing another tab's writes.
export async function deviceStore() {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open("rag-device", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("copies");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  function access(update) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("copies", update ? "readwrite" : "readonly");
      const store = tx.objectStore("copies");
      const req = store.get("current");
      let result;
      req.onsuccess = () => {
        try {
          result = req.result;
          if (update) update(store, result);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error("Device storage unavailable"));
    });
  }
  let current = await access();
  async function replace(record) {
    await access((store, old) => {
      check(old?.id === current?.id, "Device copy changed in another tab. Save a separate snapshot.");
      if (record) store.put(record, "current");
      else store.delete("current");
    });
    current = record;
  }
  return {
    get saved() {
      return !!current;
    },
    async load(password) {
      const [kind, data] = await unlock(current.bytes, password);
      check(kind === "device/1", "Invalid device copy");
      return data;
    },
    async save(data, password) {
      const bytes = await lock(["device/1", data], password);
      await replace({ id: crypto.randomUUID(), bytes });
    },
    forget: () => replace(null),
  };
}

import { lock, unlock, maxBytes } from "../storage/vault.mjs";
import { encode, head, check, restore } from "../core/book.mjs";

export class Offline extends Error {}
export class Conflict extends Error {}
export function transport({ token, sealed, password }) {
  const headers = { authorization: "Bearer " + token };
  let language = false;
  async function request(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        ...options,
        headers: { ...headers, ...options.headers },
      });
    } catch {
      throw new Offline("Offline");
    }
    if (response.status === 304) return response;
    if (response.status === 401) throw new Error("Reopen the current private link");
    if (response.status === 412 || response.status === 409)
      throw new Conflict((await response.text()) || "Workbook changed on another device");
    check(response.ok, "Server unavailable (" + response.status + ")");
    return response;
  }
  async function json(path, body, base, signal) {
    const options = { headers: {} };
    if (signal) options.signal = signal;
    if (base) options.headers["x-rag-head"] = base;
    if (body) {
      options.method = "POST";
      options.headers["content-type"] = "application/json";
      options.body = encode(body);
    }
    const response = await request(path, options);
    if (path === "/sync") language = response.headers.get("x-rag-language") === "stag";
    return response.status === 204 ? null : response.json();
  }
  if (!sealed)
    return {
      get inspect() {
        return language ? (body, signal) => json("/language", body, null, signal) : undefined;
      },
      read: (base) => json("/sync", null, base),
      write: (_, patches) => json("/sync", patches),
    };
  return {
    async read(base, version) {
      const response = await request("/relay", { headers: version ? { "if-none-match": version } : {} });
      if (response.status === 304) return null;
      if (response.status === 204) {
        check(!base, "Encrypted workbook is missing");
        return null;
      }
      check(Number(response.headers.get("content-length")) <= maxBytes, "Workbook too large");
      const snapshot = await restore(
        await unlock(new Uint8Array(await response.arrayBuffer()), password),
      );
      return { snapshot, head: head(snapshot), version: response.headers.get("etag") };
    },
    async write(state, _, version) {
      const body = await lock(state, password);
      const response = await request("/relay", {
        method: "PUT",
        headers: {
          "content-type": "application/octet-stream",
          ...(version ? { "if-match": version } : { "if-none-match": "*" }),
        },
        body,
      });
      return { head: head(state), version: response.headers.get("etag") };
    },
  };
}

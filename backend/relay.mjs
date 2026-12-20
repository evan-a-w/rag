import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import ext from "fs-native-extensions";
import { maxBytes } from "../storage/vault.mjs";
import { publish } from "../storage/document.mjs";

const version = (bytes) => '"' + createHash("sha256").update(bytes).digest("hex") + '"';

// One opaque, portable .rag document. Compare the ciphertext version under
// a writer lock before atomically replacing it, including on first creation.
export async function relay(path, req, res, send) {
  if (!["GET", "PUT"].includes(req.method)) return send(405);
  const write = req.method === "PUT";
  const chunks = [];
  if (write) {
    if (req.headers["content-type"] !== "application/octet-stream") return send(415);
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) return send(413);
      chunks.push(chunk);
    }
    if (size <= 48) return send(400);
  }
  const lock = write ? await open(path + ".writer", "a", 0o600) : null;
  try {
    if (lock && !ext.tryLock(lock.fd)) return send(409);
    let current;
    try {
      current = await readFile(path);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    const tag = current ? version(current) : null;
    if (!write) {
      if (!current) return send(204);
      res.setHeader("ETag", tag);
      if (req.headers["if-none-match"] === tag) return send(304);
      return send(200, current, "application/octet-stream");
    }
    if (current ? req.headers["if-match"] !== tag : req.headers["if-none-match"] !== "*")
      return send(412);
    const bytes = Buffer.concat(chunks);
    await publish(path, bytes, !!current);
    res.setHeader("ETag", version(bytes));
    return send(204);
  } finally {
    await lock?.close();
  }
}

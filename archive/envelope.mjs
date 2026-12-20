import { createHash, randomBytes } from "node:crypto";
import { check, encode, limit } from "../core/book.mjs";
import { lock, unlock } from "../storage/vault.mjs";

const magic = Buffer.from("RGA1");
const maxHeader = 8192;
export const maxObject = 8 + maxHeader + limit + 16;
export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const decode = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

export async function createKeys(password, recovery) {
  check(password !== recovery, "Use a distinct archive recovery key");
  const raw = randomBytes(32);
  const wrap = async (secret) =>
    Buffer.from(await lock(["rag-archive-key/1", raw.toString("hex")], secret)).toString("base64");
  const wraps = await Promise.all([wrap(password), wrap(recovery)]);
  return { key: await importKey(raw), wraps };
}

function importKey(bytes) {
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function unwrap({ wraps }, secret) {
  check(Array.isArray(wraps) && wraps.length === 2, "Missing archive key envelopes");
  for (const wrap of wraps) {
    const result = await unlock(Buffer.from(wrap, "base64"), secret).catch(() => null);
    if (result?.[0] === "rag-archive-key/1" && /^[0-9a-f]{64}$/.test(result[1]))
      return importKey(Buffer.from(result[1], "hex"));
  }
  throw new Error("Cannot unlock archive");
}

// Treat all metadata as untrusted until open() authenticates the entire prefix.
export function inspect(bytes) {
  check(
    bytes.length <= maxObject && bytes.subarray(0, 4).equals(magic) && bytes.length >= 24,
    "Unsupported Rag archive",
  );
  const n = bytes.readUInt32BE(4);
  check(n <= maxHeader && 8 + n + 16 <= bytes.length, "Invalid archive header length");
  return decode(bytes.subarray(8, 8 + n));
}

export async function seal(key, metadata, value) {
  const iv = randomBytes(12);
  const json = Buffer.from(JSON.stringify({ ...metadata, iv: iv.toString("hex") }));
  check(json.length <= maxHeader, "Archive header too large");
  const prefix = Buffer.alloc(8);
  magic.copy(prefix);
  prefix.writeUInt32BE(json.length, 4);
  const additionalData = Buffer.concat([prefix, json]);
  const body = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    key,
    encode(value),
  );
  return Buffer.concat([additionalData, Buffer.from(body)]);
}

export async function open(key, bytes) {
  const meta = inspect(bytes);
  check(/^[0-9a-f]{24}$/.test(meta.iv), "Invalid archive IV");
  const offset = 8 + bytes.readUInt32BE(4);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: Buffer.from(meta.iv, "hex"),
      additionalData: bytes.subarray(0, offset),
    },
    key,
    bytes.subarray(offset),
  );
  return { meta, value: decode(plain) };
}

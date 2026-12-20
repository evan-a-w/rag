// A single authenticated envelope for either a snapshot or an ordered
// patch bundle. The version fixes the KDF parameters and byte layout.
import { check, encode, limit } from "../core/book.mjs";

const utf8 = new TextEncoder();
const magic = utf8.encode("RAG1");
const header = 4 + 16 + 12;
export const maxBytes = limit + header + 16;

export async function derive(password, salt) {
  check(
    typeof password === "string" && password.isWellFormed() && password.length >= 12,
    "Use a passphrase of at least 12 characters",
  );
  const key = await crypto.subtle.importKey("raw", utf8.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt },
    key,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function lock(value, password) {
  const bytes = encode(value);
  const prefix = crypto.getRandomValues(new Uint8Array(header));
  prefix.set(magic);
  const key = await derive(password, prefix.subarray(4, 20));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: prefix.subarray(20), additionalData: prefix },
    key,
    bytes,
  );
  const file = new Uint8Array(header + cipher.byteLength);
  file.set(prefix);
  file.set(new Uint8Array(cipher), header);
  return file;
}

export async function unlock(file, password) {
  check(
    file instanceof Uint8Array &&
      file.length <= maxBytes &&
      file.length > header + 16 &&
      magic.every((x, i) => file[i] === x),
    "Unsupported or incomplete Rag file",
  );
  const prefix = file.slice(0, header);
  const key = await derive(password, prefix.subarray(4, 20));
  try {
    const bytes = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: prefix.subarray(20), additionalData: prefix },
      key,
      file.subarray(header),
    );
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Wrong passphrase or damaged Rag file");
  }
}

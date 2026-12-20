import { isDiff } from "../core/schema.mjs";
import { open } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import ext from "fs-native-extensions";
import { derive } from "./vault.mjs";
import { publish } from "./document.mjs";
import { check, encode, head, limit } from "../core/book.mjs";
import { append, checkpoint } from "../core/journal.mjs";

const magic = Buffer.from("RGL1");
const prefixSize = magic.length + 16;
const overhead = 12 + 16; // random IV and GCM tag

// Binding the position and the complete log prefix to each record prevents
// copying a valid ciphertext to another offset or another log.
function parameters(prefix, offset, header, iv) {
  const position = Buffer.alloc(8);
  position.writeBigUInt64BE(BigInt(offset));
  return { name: "AES-GCM", iv, additionalData: Buffer.concat([prefix, position, header]) };
}

async function frame(key, prefix, offset, value) {
  const bytes = encode(value);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(bytes.length);
  header.writeUInt32BE(~bytes.length >>> 0, 4);
  const iv = randomBytes(12);
  const cipher = await crypto.subtle.encrypt(parameters(prefix, offset, header, iv), key, bytes);
  return Buffer.concat([header, iv, Buffer.from(cipher)]);
}

async function readAt(file, position, size) {
  const buffer = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(buffer, offset, size - offset, position + offset);
    check(bytesRead, "Log changed during read");
    offset += bytesRead;
  }
  return buffer;
}

async function readFrame(file, key, prefix, offset, end) {
  if (end - offset < 8) return null;
  const header = await readAt(file, offset, 8);
  const n = header.readUInt32BE();
  check(n > 0 && n <= limit && header.readUInt32BE(4) === ~n >>> 0, "Invalid log frame length");
  const next = offset + 8 + overhead + n;
  if (next > end) return null;
  const body = await readAt(file, offset + 8, n + overhead);
  const bytes = await crypto.subtle.decrypt(
    parameters(prefix, offset, header, body.subarray(0, 12)),
    key,
    body.subarray(12),
  );
  return { value: JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)), next };
}

export async function createLog(path, password, book) {
  const prefix = Buffer.concat([magic, randomBytes(16)]);
  const base = await frame(await derive(password, prefix), prefix, prefixSize, [
    "base/1",
    book[1],
    book[2],
    head(book),
  ]);
  await publish(path, Buffer.concat([prefix, base]));
}

// macOS only supports whole-file locks here. The writer locks the log,
// the snapshotter locks a stable sidecar across document replacements.
// Closing the descriptor (including on process death) releases its lock.
export async function openLog(path, password, book, role, onBatch) {
  const writer = role === "writer";
  const archive = role === "archive";
  check(writer || role === "reader" || archive, "Unknown log role");
  const file = await open(path, writer ? "a+" : archive ? "r" : "r+", 0o600);
  let readerLock;
  async function close() {
    try {
      await file.close();
    } finally {
      await readerLock?.close();
    }
  }
  try {
    if (!writer) readerLock = await open(path + "." + role + ".lock", "a+", 0o600);
    check(ext.tryLock((readerLock ?? file).fd), "An active " + role + " already owns this log");
    const prefix = await readAt(file, 0, prefixSize);
    check(prefix.subarray(0, magic.length).equals(magic), "Unknown Rag log format");
    const key = await derive(password, prefix);
    const end = (await file.stat()).size;
    const base = await readFrame(file, key, prefix, prefixSize, end);
    check(base && base.value[0] === "base/1" && base.value[1] === book[1], "Wrong workbook log");
    let [, , revision, digest] = base.value;
    let offset = base.next;
    // The portable document contains no machine-local offset. Find its
    // authenticated boundary once on startup, then read only new bytes.
    while (revision < book[2]) {
      const record = await readFrame(file, key, prefix, offset, end);
      check(record, "Log ends before the saved snapshot");
      for (const patch of record.value) {
        check(
          isDiff(patch) && patch[1] === book[1] && patch[2] === revision + 1 && patch[3] === digest,
          "Discontinuous log",
        );
        revision = patch[2];
        digest = patch[5];
      }
      offset = record.next;
    }
    check(revision === book[2] && digest === head(book), "Document and log diverged");

    async function tail(current) {
      const boundary = (await file.stat()).size;
      check(boundary >= offset, "The active log was truncated");
      let cursor = offset;
      while (cursor < boundary) {
        const record = await readFrame(file, key, prefix, cursor, boundary);
        if (!record) break;
        current = await append(current, record.value);
        if (archive) await onBatch(record.value, current.state);
        cursor = record.next;
      }
      offset = cursor;
      return current;
    }

    const journal = await tail(checkpoint(book));
    if (writer && offset < (await file.stat()).size) {
      // The only recoverable damage is a short final write. Complete
      // frames with invalid authentication or history have already failed.
      await file.truncate(offset);
      await file.sync();
    }
    let failed = false;
    async function write(bundle) {
      check(writer && !failed, "Reopen the log before writing");
      const bytes = await frame(key, prefix, offset, bundle);
      try {
        check((await file.stat()).size === offset, "Unexpected log size");
        await file.writeFile(bytes);
        await file.sync();
        offset += bytes.length;
      } catch (error) {
        failed = true;
        throw error;
      }
    }
    return { journal, tail, write, sync: () => file.sync(), close };
  } catch (error) {
    await close();
    throw error;
  }
}

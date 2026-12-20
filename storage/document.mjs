import { open, link, rename, unlink, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { lock, unlock, maxBytes } from "./vault.mjs";
import { restore, check } from "../core/book.mjs";
import { compile } from "../core/plan.mjs";

// Publish only a complete, flushed file. Creation uses link for atomic
// no-replace semantics, even when two servers start for the first time.
export async function publish(path, bytes, replace = false, mode = 0o600) {
  const temp = path + "." + randomUUID() + ".tmp";
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(bytes);
      if (mode !== 0o600) await file.chmod(mode);
      await file.sync();
    } finally {
      await file.close();
    }
    if (replace) await rename(temp, path);
    else await link(temp, path);
    const dir = await open(dirname(path), "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  } finally {
    await unlink(temp).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
  }
}

export async function readDocument(path, password) {
  const file = await open(path, "r");
  try {
    check((await file.stat()).size <= maxBytes, "Document too large");
    const book = await restore(await unlock(await file.readFile(), password));
    compile(book);
    return book;
  } finally {
    await file.close();
  }
}

export async function writeDocument(path, password, book, { replace = false } = {}) {
  await publish(path, await lock(await restore(book), password), replace);
}

export async function config() {
  const { RAG_FILE: path, RAG_KEY_FILE: key } = process.env;
  check(path && key, "Set RAG_FILE and RAG_KEY_FILE");
  return { path, password: (await readFile(key, "utf8")).replace(/\r?\n$/, "") };
}

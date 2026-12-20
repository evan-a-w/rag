import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath, lstat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { check } from "../core/book.mjs";
import { directory } from "./store.mjs";

const run = promisify(execFile);

// A dedicated checkout. Only immutable objects from the sealed outbox can
// enter commits. Never add an entire directory or resolve divergent history.
export async function pushArchive(source, repo) {
  check(repo && (await realpath(repo)) === resolve(repo), "Use the real backup checkout path");
  check((await lstat(join(repo, ".git"))).isDirectory(), "Expected a dedicated Git checkout");
  async function git(...args) {
    try {
      const { stdout } = await run("git", ["-c", "core.hooksPath=/dev/null", ...args], {
        cwd: repo,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 110000,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      return stdout.trimEnd();
    } catch {
      // Git's stderr can contain private remote URLs.
      throw new Error(
        "Archive Git " + args[0] + " failed. Check the checkout, upstream and SSH access.",
      );
    }
  }
  const branch = await git("symbolic-ref", "--short", "HEAD");
  check(branch === "main", "Use the main branch of a dedicated archive");
  const names = await source.list();
  check(names.length > 0, "Archive has no initial snapshot");
  const present = new Set(names);
  const tracked = (await git("ls-files", "-z")).split("\0").filter(Boolean);
  check(
    tracked.every((name) => present.has(name)),
    "Checkout contains unrelated or newer history",
  );
  const pending = (await git("status", "--porcelain=v1", "-z", "--untracked-files=all")).split(
    "\0",
  );
  for (const item of pending.filter(Boolean)) {
    check(
      ["?? ", "A  "].includes(item.slice(0, 3)) && present.has(item.slice(3)),
      "Unexpected changes in backup repository",
    );
  }
  const dest = directory(repo);
  const local = await dest.list();
  check(
    local.every((name, i) => names[i] === name),
    "Divergent archive",
  );
  const additions = new Set(pending.filter(Boolean).map((s) => s.slice(3)));
  const indexed = new Set(tracked);
  for (const name of local) if (!indexed.has(name)) additions.add(name);
  for (const name of additions) await dest.read(name);
  for (const name of names.slice(local.length)) {
    const bytes = await source.read(name);
    check((await dest.put(bytes)) === name, "Inconsistent archive copy");
    additions.add(name);
  }
  if (additions.size) {
    const paths = [...additions];
    for (let i = 0; i < paths.length; i += 256) await git("add", "-f", "--", ...paths.slice(i, i + 256));
    await git(
      "-c",
      "user.name=Rag",
      "-c",
      "user.email=rag@localhost",
      "commit",
      "--no-gpg-sign",
      "-m",
      "Archive encrypted workbook changes",
    );
  }
  // A failed push leaves the remote-tracking ref behind HEAD. Retry on
  // the next tick, without contacting the remote every idle minute.
  const remote = await git("for-each-ref", "--format=%(objectname)", "refs/remotes/origin/main");
  if (remote !== (await git("rev-parse", "HEAD")))
    await git("push", "origin", "HEAD:refs/heads/main");
}

if (import.meta.main) {
  const { RAG_OUTBOX, RAG_BACKUP_REPO } = process.env;
  check(RAG_OUTBOX && RAG_BACKUP_REPO, "Set RAG_OUTBOX and RAG_BACKUP_REPO");
  await pushArchive(directory(RAG_OUTBOX), RAG_BACKUP_REPO);
}

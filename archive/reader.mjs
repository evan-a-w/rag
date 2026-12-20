import { readFile, mkdir, chmod } from "node:fs/promises";
import { config } from "../storage/document.mjs";
import { check } from "../core/book.mjs";
import { directory } from "./store.mjs";
import { archiveReader } from "./history.mjs";

const { RAG_OUTBOX: root, RAG_RECOVERY_FILE: recoveryFile } = process.env;
check(root && recoveryFile, "Set RAG_OUTBOX and RAG_RECOVERY_FILE");
const { path, password } = await config();
const recovery = (await readFile(recoveryFile, "utf8")).trimEnd();
const build = JSON.parse(await readFile(new URL("./build.json", import.meta.url), "utf8"));
await mkdir(root, { recursive: true, mode: 0o700 });
// Only the dedicated publication directory under the private service state
// is exposed through the publisher's read-only bind mount.
const shared = process.env.RAG_SHARE_OUTBOX === "1";
if (shared) await chmod(root, 0o755);
const store = directory(root, shared ? 0o644 : 0o600);
const reader = await archiveReader({ store, path, password, recovery, build });
let timer,
  stopping = false;
let flushing = Promise.resolve();
async function tick() {
  flushing = reader.flush();
  await flushing;
  if (!stopping) timer = setTimeout(tick, 60000);
}
async function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  await flushing;
  await reader.flush();
  await reader.close();
  if (process.connected) process.disconnect();
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.once("disconnect", stop);
process.on("message", (message) => {
  if (message === "stop") stop();
});
await tick();

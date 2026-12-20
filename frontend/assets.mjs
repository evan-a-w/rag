import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Both modes expose precisely these modules. Never serve the project tree.
export const assets = new Set([
  "frontend/index.html",
  "frontend/icon-192.png",
  "frontend/icon-512.png",
  "frontend/rag.webmanifest",
  "vendor/offline.js",
  "frontend/device.mjs",
  "frontend/sync.mjs",
  "frontend/mobile.mjs",
  "vendor/editor/editor.js",
  "vendor/editor/worker.js",
  "vendor/editor/editor.css",
  "frontend/style.css",
  "frontend/app.mjs",
  "frontend/grid.mjs",
  "frontend/quick-open.mjs",
  "frontend/local/engine.mjs",
  "frontend/local/bridge.mjs",
  "frontend/replica.mjs",
  "core/book.mjs",
  "core/journal.mjs",
  "core/source.mjs",
  "core/schema.mjs",
  "core/session.mjs",
  "core/plan.mjs",
  "storage/vault.mjs",
  "vendor/web/browser-host.mjs",
]);

if (import.meta.main && process.argv.includes("--worker")) {
  const code = await readFile(new URL("./offline.js", import.meta.url), "utf8");
  const hash = createHash("sha256").update(code);
  const shell = [];
  for (const path of assets) {
    if (path === "vendor/offline.js") continue;
    hash.update(path).update(await readFile(new URL("../" + path, import.meta.url)));
    shell.push(path === "frontend/index.html" ? "/" : "/" + path);
  }
  const version = "rag-shell-" + hash.digest("hex");
  await writeFile(
    new URL("../vendor/offline.js", import.meta.url),
    "const version=" + JSON.stringify(version) + ",shell=" + JSON.stringify(shell) + ";\n" + code,
  );
} else if (import.meta.main) {
  const root = new URL("../dist/", import.meta.url);
  for (const path of assets) {
    const destination = new URL(
      path === "frontend/index.html" ? "index.html" : path === "vendor/offline.js" ? "offline.js" : path,
      root,
    );
    await mkdir(dirname(fileURLToPath(destination)), { recursive: true });
    await copyFile(new URL("../" + path, import.meta.url), destination);
  }
}

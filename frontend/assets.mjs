import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Both modes expose precisely these modules. Never serve the project tree.
export const assets = new Set([
  "frontend/index.html",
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

if (import.meta.main) {
  const root = new URL("../dist/", import.meta.url);
  for (const path of assets) {
    const destination = new URL(path === "frontend/index.html" ? "index.html" : path, root);
    await mkdir(dirname(fileURLToPath(destination)), { recursive: true });
    await copyFile(new URL("../" + path, import.meta.url), destination);
  }
}

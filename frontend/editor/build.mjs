import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const stag = process.env.STAG_ROOT || "../stag";
const grammar = await readFile(resolve(stag, "editors/vscode/syntaxes/stag.tmLanguage.json"), "utf8");
await build({
  entryPoints: {
    editor: "frontend/editor/index.mjs",
    worker: "node_modules/monaco-editor/esm/vs/editor/editor.worker.js",
  },
  outdir: "vendor/editor",
  format: "esm",
  bundle: true,
  minify: true,
  external: ["../../core/*.mjs"],
  loader: { ".ttf": "dataurl", ".wasm": "binary" },
  define: { STAG_GRAMMAR: grammar },
  legalComments: "inline",
});

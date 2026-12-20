import { fork } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { inspect } from "./language.mjs";
import { calculator } from "./calculator.mjs";
import { create, limit } from "../core/book.mjs";
import { session } from "../core/session.mjs";
import { initialViews } from "../core/source.mjs";

import { relay } from "./relay.mjs";
import { assets } from "../frontend/assets.mjs";

export async function start({
  port = 0,
  mode = "js",
  disk,
  lsp = process.env.RAG_LSP,
  publicOrigin,
  relayFile,
  direct = false,
  withExample = false,
  token = randomBytes(32).toString("hex"),
} = {}) {
  if (
    publicOrigin &&
    (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith("https://"))
  )
    throw new Error("RAG_ORIGIN must be an HTTPS origin without a path");
  if (!/^[a-f0-9]{64}$/.test(token))
    throw new Error("Expected a random 32-byte session key in lowercase hex");
  if (relayFile && disk) throw new Error("Choose only one storage mode");
  if (direct && (relayFile || lsp)) throw new Error("Direct mode cannot use a relay or LSP");
  const worker = relayFile ? null : calculator(mode);
  let authority;
  try {
    if (!relayFile)
      authority = await session(disk?.book ?? (await create(initialViews(withExample))), worker.evaluate, disk?.save);
  } catch (err) {
    worker?.close();
    await disk?.close();
    throw err;
  }
  let origin,
    running = 0;
  const server = createServer(async (req, res) => {
    const nonce = randomBytes(18).toString("base64");
    const send = (code, data = "", type = "text/plain") => {
      res.writeHead(code, {
        "content-type": type + "; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "content-security-policy":
          "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; worker-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-" +
          nonce +
          "'",
      });
      res.end(data);
    };
    try {
      if (
        req.headers.host !== new URL(origin).host ||
        (req.headers.origin && req.headers.origin !== origin)
      )
        return send(403);
      if (req.url === "/relay") {
        if (!relayFile) return send(404);
        if (req.headers.authorization !== "Bearer " + token) return send(401);
        return await relay(relayFile, req, res, send);
      }
      const language = req.url === "/language";
      if (req.url === "/sync" || language) {
        if (relayFile) return send(404);
        if (req.headers.authorization !== "Bearer " + (direct ? "direct" : token)) return send(401);
        let update;
        if (lsp) res.setHeader("x-rag-language", "stag");
        if (!language && req.method === "GET") update = authority.read(req.headers["x-rag-head"]);
        else if (req.method === "POST" && req.headers["content-type"] === "application/json") {
          const chunks = [];
          let n = 0;
          for await (const bytes of req) {
            n += bytes.length;
            if (n > limit) return send(413);
            chunks.push(bytes);
          }
          const body = JSON.parse(
            new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)),
          );
          if (language) {
            if (!lsp) return send(204);
            if (running >= 2) return send(429);
            const controller = new AbortController();
            res.once("close", () => controller.abort());
            running++;
            try {
              update = await inspect(lsp, body, controller.signal);
            } finally {
              running--;
            }
          } else update = await authority.submit(body);
        } else return send(405);
        if (update === null) return send(204);
        return send(200, JSON.stringify(update), "application/json");
      }
      const file =
        req.url === "/"
          ? "frontend/index.html"
          : req.url === "/offline.js"
            ? "vendor/offline.js"
            : req.url.slice(1);
      if (req.method !== "GET" || !assets.has(file)) return send(404);
      const mime = file.endsWith(".png")
        ? "image/png"
        : file.endsWith(".webmanifest")
          ? "application/manifest+json"
          : file.endsWith(".mjs") || file.endsWith(".js")
            ? "text/javascript"
            : file.endsWith(".css")
              ? "text/css"
              : "text/html";
      const content = await readFile(new URL("../" + file, import.meta.url));
      if (mime !== "text/html") return send(200, content, mime);
      const html = content.toString().replace("rag-imports", nonce);
      const mode = (direct ? '<meta name="rag-direct">' : "") +
        (withExample ? '<meta name="rag-example">' : "");
      send(200, html.replace("<!-- rag-mode -->", mode), mime);
    } catch (err) {
      if (req.url === "/language") return send(503, "Stag language server unavailable");
      if (req.url !== "/sync") return send(500, "Unable to load application");
      send(
        err.code ? 503 : 409,
        err instanceof SyntaxError || err.code ? "Could not apply changes" : err.message,
      );
    }
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
    worker?.close();
    return disk?.close();
  };
  try {
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    origin = publicOrigin ?? "http://127.0.0.1:" + server.address().port;
    return { origin, url: direct ? origin : origin + (relayFile ? "/#relay=" : "/#session=") + token, close };
  } catch (error) {
    await close();
    throw error;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== "example"))
    throw new Error("Usage: rag [example]");
  const withExample = args[0] === "example";
  let disk,
    managed = false;
  if (
    process.env.RAG_RELAY_FILE &&
    (process.env.RAG_FILE || process.env.RAG_KEY_FILE || process.env.RAG_IMPORT)
  )
    throw new Error("Relay mode cannot use server decryption or imports");
  if (process.env.RAG_OUTBOX && (!process.env.RAG_FILE || !process.env.RAG_RECOVERY_FILE))
    throw new Error("Archive requires RAG_FILE and RAG_RECOVERY_FILE");
  if (process.env.RAG_IMPORT && !process.env.RAG_FILE)
    throw new Error("RAG_IMPORT needs a new RAG_FILE");
  if (process.env.RAG_FILE) {
    const { config } = await import("../storage/document.mjs");
    const { path, password } = await config();
    const { openDisk } = await import("../storage/disk.mjs");
    const { interval } = await import("../storage/snapshot.mjs");
    managed = interval() > 0;
    disk = await openDisk(path, password, await create(initialViews(withExample)), process.env.RAG_IMPORT);
  }
  const service = await start({
    withExample,
    port: Number(process.env.PORT ?? 8080),
    mode: process.env.BACKEND,
    relayFile: process.env.RAG_RELAY_FILE,
    direct: process.env.RAG_DIRECT === "1",
    publicOrigin: process.env.RAG_ORIGIN,
    token: process.env.RAG_SESSION_FILE
      ? (await readFile(process.env.RAG_SESSION_FILE, "utf8")).trim()
      : undefined,
    disk,
  });
  if (service.url === service.origin) console.log("Direct shared workbook", service.origin);
  else {
    console.log("Shared workbook (keep link private)", service.url);
    console.log("Browser-only workbook", service.origin);
  }
  let stopping = false;
  const readers = [];
  function supervise(name, path) {
    let child, retry;
    function launch() {
      child = fork(new URL(path, import.meta.url), ["--managed"]);
      child.on("error", (err) => console.error(name, "reader error", err.message));
      child.once("close", () => {
        if (stopping) return;
        console.error(name, "reader stopped. Retrying in 5 seconds. Edits still append to the log.");
        retry = setTimeout(() => { if (!stopping) launch(); }, 5000);
      });
    }
    launch();
    readers.push(() => {
      clearTimeout(retry);
      if (child.connected) child.send("stop");
    });
  }
  if (managed) supervise("Snapshot", "../storage/snapshot.mjs");
  if (process.env.RAG_OUTBOX) supervise("Archive", "../archive/reader.mjs");
  async function stop() {
    if (stopping) return;
    stopping = true;
    await service.close();
    for (const stopReader of readers) stopReader();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

import { spawn } from "node:child_process";
import { check, languageNodeLimit } from "../core/schema.mjs";
import { operations } from "../core/source.mjs";

// Only generate fixed Stag syntax. A client can select types and operations,
// never submit arbitrary code, file paths, macros or LSP methods.
export function project(rows, hover) {
  const binding = (i) => (i === hover ? "expression" : "n" + i);
  check(Array.isArray(rows) && rows.length <= languageNodeLimit, "Too many language service nodes");
  const primitives = new Map([
    ["int", "0"],
    ["string", '""'],
    ["bool", "false"],
  ]);
  return rows
    .map((row, i) => {
      check(Array.isArray(row), "Invalid instruction");
      const [op, a, b] = row;
      let rhs;
      if (row.length === 1 && primitives.has(op)) rhs = primitives.get(op);
      else {
        const valid = (x) => Number.isInteger(x) && x >= 0 && x < i;
        check(row.length === 3 && operations.includes(op) && valid(a) && valid(b), "Invalid operation");
        rhs = op + " " + binding(a) + " " + binding(b);
      }
      return "let " + binding(i) + " = " + rhs + "\n";
    })
    .join("");
}

// A request owns one untitled document. No workspace, user paths or other
// clients' buffers are shared between language-server instances.
export async function inspect(binary, { rows, hover }, signal) {
  const text = project(rows, hover);
  if (!text) return { diagnostics: [] };
  check(
    hover === undefined || (Number.isInteger(hover) && hover >= 0 && hover < rows.length),
    "Invalid position",
  );
  signal?.throwIfAborted();
  const uri = "untitled:rag.stag";
  const child = spawn(binary, ["lsp"], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: process.env.PATH },
  });
  let buffer = Buffer.alloc(0),
    diagnostics = [];
  function send(message) {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    child.stdin.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  }
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error("Stag language server unavailable"));
      child.on("error", fail);
      child.once("exit", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      const cancellation = AbortSignal.any([
        signal ?? new AbortController().signal,
        AbortSignal.timeout(8000),
      ]);
      cancellation.addEventListener("abort", fail, { once: true });
      function receive(message) {
        if (message.error) return fail();
        if (message.id === 1) {
          send({ method: "initialized", params: {} });
          send({
            method: "textDocument/didOpen",
            params: { textDocument: { uri, languageId: "stag", version: 1, text } },
          });
          // Hover flushes pending checks. Stag suppresses an initially empty diagnostic set.
          send({
            id: 2,
            method: "textDocument/hover",
            params: { textDocument: { uri }, position: { line: hover ?? 0, character: 4 } },
          });
        } else if (message.method === "textDocument/publishDiagnostics") {
          if (message.params.uri === uri) diagnostics = message.params.diagnostics;
        } else if (message.id === 2) {
          resolve({
            diagnostics,
            hover: hover === undefined ? undefined : message.result?.contents?.value,
          });
        }
      }
      child.stdout.on("data", (chunk) => {
        try {
          buffer = Buffer.concat([buffer, chunk]);
          check(buffer.length < 4 * 1024 * 1024);
          for (;;) {
            const split = buffer.indexOf("\r\n\r\n");
            if (split < 0) return;
            const length = Number(
              /Content-Length:\s*(\d+)/i.exec(buffer.toString("ascii", 0, split))?.[1],
            );
            check(Number.isSafeInteger(length));
            const end = split + 4 + length;
            if (buffer.length < end) return;
            const msg = JSON.parse(buffer.toString("utf8", split + 4, end));
            buffer = buffer.subarray(end);
            receive(msg);
          }
        } catch {
          fail();
        }
      });
      send({
        id: 1,
        method: "initialize",
        params: { processId: null, rootUri: null, capabilities: {} },
      });
    });
  } finally {
    child.kill();
  }
}

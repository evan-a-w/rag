import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export function calculator(mode = "js") {
  const command = {
    js: [process.execPath, "backend/worker/engine.mjs"],
    native: ["./backend/worker/engine.exe"],
    interpreted: [
      process.env.STAG_BUILD || "../stag/_build/default/bin/stag_build/main.exe",
      "exec",
      "worker",
    ],
  }[mode];
  if (!Array.isArray(command)) throw new Error("Unknown backend");
  const [bin, ...args] = command;
  const child = spawn(bin, args, {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    stdio: ["pipe", "pipe", "inherit"],
  });
  let current,
    ended = false;
  const lines = createInterface({ input: child.stdout });
  function close() {
    ended = true;
    if (current) {
      clearTimeout(current.timer);
      current.reject(new Error("Calculator stopped"));
      current = undefined;
    }
    child.kill();
  }
  child.on("error", close);
  child.stdin.on("error", close);
  child.once("exit", close);
  lines.on("line", (line) => {
    if (!current) return close();
    try {
      current.resolve(JSON.parse(line));
      clearTimeout(current.timer);
      current = undefined;
    } catch {
      close();
    }
  });
  function evaluate(message) {
    return new Promise((resolve, reject) => {
      if (ended || current) return reject(new Error("Calculator unavailable"));
      current = { resolve, reject, timer: setTimeout(close, 90000) };
      child.stdin.write(message + "\n");
    });
  }
  return { evaluate, close };
}

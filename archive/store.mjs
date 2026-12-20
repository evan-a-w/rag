import { readdir, open } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { check } from "../core/book.mjs";
import { publish } from "../storage/document.mjs";
import { digest, inspect, maxObject } from "./envelope.mjs";

export const objectName = /^(\d{12})-(snapshot|changes)-([0-9a-f]{64})\.rga$/;

// The archive only requires list, read and immutable put. A publisher sees
// these files, never the writer's document, change log or unwrapped keys.
export function directory(root, mode = 0o600) {
  return {
    async list() {
      const files = (await readdir(root)).filter((f) => f.endsWith(".rga")).sort();
      for (const [i, name] of files.entries()) {
        const fields = objectName.exec(name);
        check(fields && Number(fields[1]) === i, "Missing, duplicate or invalid archive object");
      }
      return files;
    },
    async read(name) {
      const fields = objectName.exec(name);
      check(fields, "Invalid archive name");
      const file = await open(
        join(root, name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await file.stat();
        check(stat.isFile() && stat.size <= maxObject, "Invalid archive object size");
        const bytes = await file.readFile();
        check(digest(bytes) === fields[3], "Archive object changed");
        const meta = inspect(bytes);
        check(
          meta.sequence === Number(fields[1]) && meta.kind === fields[2],
          "Misplaced archive object",
        );
        return bytes;
      } finally {
        await file.close();
      }
    },
    async put(bytes) {
      const { sequence, kind } = inspect(bytes);
      const name = String(sequence).padStart(12, "0") + "-" + kind + "-" + digest(bytes) + ".rga";
      check(objectName.test(name), "Invalid archive name");
      await publish(join(root, name), bytes, false, mode);
      return name;
    },
  };
}

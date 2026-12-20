# Encrypted Git backups

Backups are optional. A separate process reads the encrypted local log and
writes immutable objects to a private directory. A publisher copies only
sealed objects to a dedicated Git checkout. Neither the checkout nor its
remote needs a workbook key. A failed upload leaves local edits intact.

## Configuration

Use a clean Git revision built with Nix. Configure [disk storage](state.md)
first. Use a fresh outbox and a separate recovery secret for each workbook.
Keep both secrets and the outbox outside source trees and the Nix store.

```sh
nix build
umask 077
export RAG_OUTBOX="$HOME/.local/share/rag/archive"
export RAG_RECOVERY_FILE="$HOME/.config/rag/archive.recovery"
mkdir -p "$RAG_OUTBOX" "$(dirname "$RAG_RECOVERY_FILE")"
# Once, before the first start. Never overwrite an existing key.
(set -C; openssl rand -hex 32 > "$RAG_RECOVERY_FILE")
./result/bin/rag
```

Store a verified copy of the recovery secret separately, for example in
a password manager. The live document uses the server key. Either that key
or the recovery secret opens the archive. Losing both makes it unrecoverable.
The server can decrypt the data. Protect the host and its backups.

Point `RAG_BACKUP_REPO` at the absolute path of an empty private Git clone
on branch `main`, with its remote configured as `origin`. Run
`./result/bin/rag-publish` every minute with `RAG_OUTBOX` and
`RAG_BACKUP_REPO` set. Use a single publisher and a dedicated checkout.
The publisher rejects unrelated changes, retries failed pushes and never
force-pushes. Check service logs and the remote branch for progress.
Removing the publishing schedule pauses uploads. Local archiving continues.

## Format and recovery

Each `.rga` starts with `RGA1`, a four-byte big-endian header length and a
UTF-8 JSON header. The header records the exporting Rag commit, source hash,
flake lock hash, dependency revisions, system, timestamp, sequence, kind,
previous object hash and nonce. The first snapshot includes two encrypted
copies of the random archive key, wrapped separately using the server
and recovery secrets with the [vault](../storage/vault.mjs) format.
AES-256-GCM authenticates the complete prefix as associated data. Object
names include sequence, kind and SHA-256 of the sealed bytes. The repository
reveals timing, sizes and build metadata. Workbook IDs, revision numbers,
cell contents and changes remain inside the ciphertext.

The first snapshot is the local document when archiving starts. Earlier
versions are unavailable. Every minute the reader batches new diffs, splitting
at the workbook size limit. It also writes a snapshot after at least 10,000
edits. Local durability precedes acknowledgement. Remote durability follows
a successful push. Keep all objects, including the first one. Both copies
grow over time. A missing tail or rollback to an older authentic repository
requires a separate trusted commit or object digest to detect.

Use a trusted checkout of Rag with Node 24 for recovery. `inspect(bytes)`
in [envelope.mjs](../archive/envelope.mjs) reads the header without a key.
Treat it as untrusted until verified. The revision identifies the exporter,
not necessarily the version that originally authored each edit. Never
execute code selected automatically by an archive.

From the Rag checkout, use a clean archive clone and a **new** output path.
Set `RAG_BACKUP_REPO`, `RAG_RECOVERY_FILE`, and optionally `REVISION`.
The following creates an encrypted standalone file with the recovery secret.

```sh
node --input-type=module <<'JS'
import { readFile } from "node:fs/promises";
import { directory } from "./archive/store.mjs";
import { recoverArchive } from "./archive/history.mjs";
import { writeDocument } from "./storage/document.mjs";
const key = (await readFile(process.env.RAG_RECOVERY_FILE, "utf8")).trimEnd();
const revision = process.env.REVISION === undefined ? Infinity : Number(process.env.REVISION);
const state = await recoverArchive(directory(process.env.RAG_BACKUP_REPO), key, revision);
await writeDocument(process.env.HOME + "/recovered.rag", key, state);
JS
```

Open the result via Files in a browser-only workbook. Validate the recovered
revision before using it. A restore never needs to modify the live database.

# Workbook state and recovery

## One portable document

A `.rag` file is a complete, encrypted snapshot. Open it directly in the
browser through **Files**, or set `RAG_FILE` to its path. Browser downloads and
server snapshots use the same format. For offline tools the API is
`readDocument(path,password)` and `writeDocument(path,password,book)`
in [document.mjs](../storage/document.mjs). Writes create a new file by
default. Only use `{replace:true}` on an offline copy without a live log.

## Optional server storage

With no `RAG_FILE`, the backend stays in memory. For persistence, use
a trusted machine with a local filesystem supporting advisory locks and
atomic rename. Run `nix build` in the checkout to package the server and
snapshot reader. Keep the key outside the checkout and
separate from the document. Set owner-only permissions. The key file
contains the UTF-8 passphrase (at least 12 characters, no trailing
whitespace). Back it up securely. Never put its contents on the command line.

```sh
export RAG_FILE="$HOME/Documents/workbook.rag"
export RAG_KEY_FILE="$HOME/.config/rag/workbook.rag-key"
./result/bin/rag
```

For a shared workbook at the bare URL, also set `RAG_DIRECT=1` before
starting. Only use this on a trusted network. Anyone who can reach the
service can read and edit the workbook. Encryption protects the files on
disk. The backend holds plaintext in memory and clients never need the key.

Create the parent directories and key file first. A missing document starts
with a blank grid by default. Set `RAG_IMPORT` to a snapshot path for the first
run to initialise a new destination from a copy with the same passphrase.
To migrate a database from the old SQLite version, export a snapshot from
its **Files** menu on that version and use the exported file here. Keep the
old database until you have verified the result.

The server appends each accepted batch as one encrypted frame to
`workbook.rag.log` and syncs it before acknowledging. A separate process
reads newly completed frames and publishes the latest state every 30 seconds
by default. It writes a private file in the same directory, syncs it, renames
it atomically and syncs the directory. Unchanged snapshots are skipped.
The empty `.log.reader.lock` file coordinates publishers. Both locks are
released on process death. Leave the files in place while running.

Set `RAG_SNAPSHOT_MS` to change the interval in milliseconds. Set it to 0
to disable the managed reader and run a reader independently with the same
file and key environment variables. For example, in another terminal run

```sh
RAG_SNAPSHOT_MS=10000 ./result/bin/rag-snapshot
```

A reader also flushes on graceful shutdown. If the managed reader exits unexpectedly, the server
continues logging and restarts the reader after five seconds. For a guaranteed current, standalone document, stop the
writer and reader, then run `./result/bin/rag-snapshot --once`. Copy the
resulting `.rag` to a new location. Copying a live document alone may miss
recent edits. Restore a crash backup with the matching log. Never combine
a document with an unrelated log.

## Recovery and retention

Each log starts with RGL1, a random 16-byte salt, and an authenticated base
record identifying the starting workbook, revision and digest. The log uses
a separately derived AES-GCM key with the whole prefix as PBKDF2 salt.
Each frame has a big-endian 32-bit plaintext length, its bitwise complement,
a fresh 12-byte random IV, ciphertext and a 16-byte tag. Associated data
binds the prefix, 64-bit byte offset and length fields. A batch contains
the same JSON array of diffs sent by the client.

Startup scans the log to verify the document boundary and replays only
newer changes. A reader tracks its byte position in memory. It ignores an
incomplete final frame until more bytes arrive. Only a restarting writer
truncates a short final frame. Authentication, header or history errors
stop recovery. After an uncertain write, reopen the workbook and check the
revision before retrying. Recovery can include a complete but unacknowledged
batch. As with snapshots, removing a whole valid suffix after the last
snapshot cannot be detected without a separate trusted head.

The log retains past edits, including deleted secrets. It grows until
rotated. To rotate offline, flush with `--once`, verify the snapshot and
start the next session from a new copy of that document at a fresh path.
Keep old logs and backups protected. No running reader deletes history.

## Canonical data

All durable state lives in the ordered views, their source, and sparse raw
inputs including formula text. The snapshot includes the workbook ID,
revision, parent digest and current digest. View IDs survive renaming. Grid
names and addresses are local to their view. A cell edit identifies all three.
Selection, scroll offsets, unsaved editor drafts, session tokens, passwords,
calculated results and live Sink handles are transient. The calculator
rebuilds from a validated workbook. Preserve the version's calculation
semantics when changing the runtime or introduce an explicit migration.

The v2 wire representation uses UTF-8 JSON arrays. Field order is part of
the format. The canonical encoding uses ECMAScript JSON.stringify without
whitespace. Raw inputs remain strings, including large integers.

```text
snapshot = ["rag/2", bookId, revision, parent, views, head]
view     = [viewId, title, source, cells]
cell     = [grid, address, raw]
diff     = ["diff/2", bookId, targetRevision, parent, operations, head]
changes  = ["changes/1", diffs]
journal  = ["journal/1", snapshot, diffs]
```

Each v2 cell contains expression source, including quoted string literals.
The reader understands v1 snapshots and diffs. The first v2 edit upgrades
the old text and formula conventions while preserving the prior digest.

The first parent is null. The head is SHA-256 over the encoded first five
snapshot fields. Operations are add, rename, source, remove and cell.
A cell operation with empty raw text clears an override. Each nonempty
batch advances one revision. The reducer validates the base ID, revision
and digest, applies the operations to a copy and checks the resulting digest.
Digests detect divergent states and accidental changes. They provide no
author authentication. There is no automatic merge or conflict resolution.

The session serialises writes. It validates and recalculates the complete
candidate before publication. A failed batch never publishes partially.
The in-memory sync cache keeps up to 1,024 trailing diffs. It folds into a
fresh checkpoint at its count or byte limit independently of the disk log.

The browser reads `/sync` with its last digest in `X-Rag-Head` and a bearer
token from the shared URL fragment. Unchanged reads return 204. A known
digest gets the ordered suffix, otherwise a complete snapshot. Responses
include the current calculated display. POST carries an array of the same
diffs. After an uncertain write, refresh before deciding whether to retry.
Cancel a stale draft with Escape to let synchronisation resume. Polling
pauses during edits. Files in local mode never use this transport.

## Encryption and trust

Each RAG1 file contains a four-byte ASCII version, 16 random salt bytes,
12 random IV bytes and AES-256-GCM ciphertext with a 128-bit tag. The
entire 32-byte header is authenticated as additional data. Web Crypto
derives a non-exportable key from the UTF-8 passphrase using PBKDF2-HMAC-
SHA-256 with 600,000 iterations. Each save gets a new salt and IV.
Authentication precedes decoding. File sizes, timing and revision-related
metadata may be visible. There is no key recovery.

This protects files at rest. The application, devices and any shared server
that calculates values must be trusted. The private URL grants read/write
access to the entire workbook. Keep it out of shared logs. The loopback
service uses HTTP and has no user accounts. Do not expose it to a network.
Use trusted static files in local mode when a remote server must never see
the content. Memory, browser extensions, clipboard, crash dumps, malicious
application updates, compromised devices and rollback of an entire valid
file are outside this protection. This is not an audited secret manager.

## Current limits

The format caps snapshots and transfers at 4 MiB and workbooks at 64 views.
The editor supports 32 grids per view, 4,096 populated cells, 12,000 calculation instructions,
addresses A1 through ZZZ9999999 and 1,000 operations in a batch. The
calculator represents missing references, circular dependencies and invalid
cell expressions as faults. Snapshots and diffs store the original expressions.
Replaying them recalculates faults from the current bindings. Older clients can
reject workbooks containing these formulas. Invalid layouts and excessively deep
dependency chains still block publication.
Computed values use Stag integer arithmetic. Use a new version before
changing these semantics. Clients applying changes after compaction may
need a new matching snapshot.

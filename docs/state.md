# Workbook state and recovery

## Saving the shared workbook

Use Node 24 on a trusted machine. Build with `make web`. Put the key and
database outside the checkout, preferably on separate protected storage.
`RAG_KEY_FILE` must contain a high-entropy passphrase as UTF-8 text.
Trailing whitespace is stripped. Protect it with owner-only permissions.
Do not put a passphrase on the command line. Back up the key separately.

```sh
export RAG_FILE="$HOME/Documents/workbook.sqlite"
export RAG_KEY_FILE="$HOME/.config/rag/workbook.rag-key"
node backend/main.mjs
```

The first run creates a sample workbook. To initialise a **new** database
from a browser snapshot instead, supply the snapshot passphrase in the key
file and run the following once.

```sh
RAG_IMPORT="$HOME/Downloads/rag-snapshot-3.rag" node backend/main.mjs
```

Existing workbooks reject import. Subsequent starts use only the database and
key file. Opening with a wrong key fails. If the server cannot persist a
change, the client gets an error and the last published revision stays active.
Run one server per database. SQLite generation checks prevent a second
server that read an older generation from silently replacing a newer one.

## Canonical data

All durable state lives in the ordered views, their source, and sparse raw
inputs including formula text. The snapshot includes the workbook ID,
revision, parent digest and current digest. View IDs survive renaming. Grid
names and addresses are local to their view. A cell edit identifies all three.
Selection, scroll offsets, unsaved editor drafts, session tokens, passwords,
calculated results and live Sink handles are transient. The calculator
rebuilds from a validated workbook. Preserve the version's calculation
semantics when changing the runtime or introduce an explicit migration.

The v1 wire representation uses UTF-8 JSON arrays. Field order is part of
the format. The canonical encoding uses ECMAScript JSON.stringify without
whitespace. Raw inputs remain strings, including large integers.

```text
snapshot = ["rag/1", bookId, revision, parent, views, head]
view     = [viewId, title, source, cells]
cell     = [grid, address, raw]
diff     = ["diff/1", bookId, targetRevision, parent, operations, head]
changes  = ["changes/1", diffs]
journal  = ["journal/1", snapshot, diffs]
```

The first parent is null. The head is SHA-256 over the encoded first five
snapshot fields. Operations are add, rename, source, remove and cell.
A cell operation with empty raw text clears an override. Each nonempty
batch advances one revision. The reducer validates the base ID, revision
and digest, applies the operations to a copy and checks the resulting digest.
Digests detect divergent states and accidental changes. They provide no
author authentication. There is no automatic merge or conflict resolution.

The session serialises writes. It validates and recalculates the complete
candidate before publication. A failed batch never publishes partially.
The encrypted database contains a snapshot plus up to 1,024 trailing diffs.
The journal folds into a fresh snapshot when the next entry would exceed
the count or byte budget. Deleted values can survive in old diffs, backups
and retired database pages. A fresh exported snapshot only contains the
current logical values and source. Keep old files protected.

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
Authentication precedes decoding. SQLite stores an encrypted envelope plus
a plaintext concurrency counter. File sizes, timing and revision-related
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
The editor supports 4,096 populated cells, 12,000 calculation instructions,
addresses A1 through ZZZ9999999 and 1,000 operations in a batch. The
calculator rejects missing references, cycles and excessively deep chains.
Computed values use Stag integer arithmetic. Use a new version before
changing these semantics. Clients applying changes after compaction may
need a new matching snapshot.

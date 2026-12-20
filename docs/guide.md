# Rag guide

Rag is a programmable spreadsheet built around Stag and Sink. A workbook
contains named views. Each view has layout source and editable grids.
You can calculate in the browser or share one backend across devices.
See [phone setup and NetBird access](mobile.md) for HTTPS, offline editing,
and an optional encrypted relay.

## Quick start on Apple Silicon or Linux

Install [Nix](https://nixos.org/download/). All inputs are public. Enable
flakes if necessary, then run

```sh
export NIX_CONFIG='experimental-features = nix-command flakes'
nix run github:evan-a-w/rag
```

From a Rag checkout, use `nix run .` instead. Nix fetches the revisions in
`flake.lock`, builds the Stag compiler and packages Rag with Node 24, the
editor and both JavaScript and native workers. The first build can take a
while. Subsequent runs reuse the build. No sibling clones or manual npm
install are required. To keep a local executable, run `nix build` and
start `./result/bin/rag`.

Open **http://127.0.0.1:8080** for an in-memory local workbook. To run a
shared workbook open the private link printed by the server in two tabs.
Anyone with that link and access to the server can read and change the
whole workbook. Reopen the original private link after a reload. Stop with
Ctrl-C. Save a snapshot before closing. Persistence is opt-in. Each
server gets a fresh workbook unless you supply `RAG_FILE` or use the
[encrypted relay](mobile.md). Encrypted
downloads work independently of server storage.

The flake targets x86-64 and ARM64 Linux and Apple Silicon. Tested on
x86-64 Linux. On Intel Macs use a Linux VM. Keep secrets and workbook files
outside the flake. Nix store paths are readable by local users.

## Try the web editor

Press **?** or click **? for help** to see the shortcuts. The actions in the popup
also work with a mouse or touchscreen.

Start the example with `nix run . -- example` (or `rag example` when installed).
Existing saved workbooks take precedence. Select B2 in Invoice, press **E**, type `5` and press Enter. Press **V** and
choose Overview to see the subtotal change
to 15. Try `Int.add price count` or `Int.add B2 C2` in an empty Invoice
cell. Every nonempty cell is an expression. Enter `42` for a number,
`"42"` for text or `"Notebooks"` for a label. Omit the equals sign.
Use arrow keys
to navigate, Enter or double click to edit, Escape to cancel, and Delete to
clear. Paste a tab-separated rectangle as a single atomic edit.

Press **V** to switch, create or rename views. **Alt+E** or **Cmd+E** opens
the source editor. When both panes are visible, click back into the grid to
edit cells without closing the editor. Changes to cells take effect immediately.
Draft source takes effect when you choose **Apply source**. **Alt+P** or **Cmd+P** opens the file switcher from the grid
or editor. Type part of a view name, use ↑/↓ to select and press Enter to open.
Escape cancels. On Mac this replaces the browser’s print shortcut in the workbook.
You can also use the source dropdown. Try

```ocaml
let price = input 12
let quantity = input 3
let total = Int.mul price quantity
let view = hbox [
  cells "Invoice" [("A1", price); ("B1", quantity); ("C1", total)];
  cells "Notes" []
]
```

Cells and source share the same names and expression parser. For example,
in Overview, `Orders.amount` reads the binding from Orders, and
`Orders.Invoice.D2` reads the cell. `Overview.B1` works for a view with
one grid. The source panel shows the module name and stable view ID.
The module name capitalises the first letter and replaces whitespace with
underscores. Prefer simple, unique Stag module names. Renaming a view updates parsed module references in source and cells.
Use `cell "orders" "Invoice" "D2"` for a stable ID reference across
renames. Entered expressions override input defaults at
their grid and address. Clear an override to restore its default. Cells
defined by formulas are read-only. Clear entered cells before deleting their
grid or replacing them with source formulas.

### Formula errors

You can save a cell before its dependencies exist. For example, enter
`salary` and the cell shows `#NAME`. Add `let salary = 5000` above
`let view` in that view's source. Applying the source recalculates the
cell and its dependants. Hover over an error or press **E** to read the
reason and see the original expression.

Missing or ambiguous cell or view references show `#REF`, circular references
show `#CYCLE`, and malformed cell expressions show `#PARSE`. Quoted text
such as `"#NAME"` stays ordinary text. View source must still parse and
define a valid layout.

### Source editor

Monaco loads Stag’s TextMate grammar from the local build. Press Ctrl+Space
for completions, or type `Orders.` or `Orders.Invoice.`. F12 or Cmd/Ctrl-click
on a binding or source-defined cell jumps to its definition. Switching views
asks before discarding a draft. Syntax and reference checks work offline.

For optional type diagnostics and hover in shared sessions, run from the Rag checkout

```sh
RAG_LSP="$(nix build .#compiler --no-link --print-out-paths)/bin/stag" nix run .
```

Use the private session link. Rag sends the server a type-only representation
of the draft workbook’s calculation graph. It contains operations, operand
indices and primitive types. The server generates a temporary Stag document
in memory for each check. The language server sees generated names and
placeholder literals. These checks are advisory, cover up to 2,048 graph
nodes and do not validate layout or extend the expression language.
Browser-only workbooks never call this service. Applying an edit in a shared
session still sends that edit to the server.

The live editor parses a **limited subset** in [core/source.mjs](../core/source.mjs).
It accepts quoted text, booleans, signed 64-bit integers, `input`, names, `Int.add`, `Int.sub`,
`Int.mul`, `Int.div`, cell references, `hbox`, `vbox` and `cells`. The Stag
calculator builds a Sink graph, reusing nodes for value-only changes.
The editor never runs arbitrary code. Full Stag syntax, typed user functions
and diagnostics depend on an embeddable compiler. The compiled macro below
is a separate path for trusted Stag files.

## Save and replicate

1. Press **Alt+F** and choose **Save snapshot** with a strong unique passphrase. Verify
   the download and keep a separate copy of the passphrase.
2. Make more edits and choose **Save changes**. Each changes file covers the
   complete interval since the snapshot. After history compaction, save a new
   snapshot. A changes file alone cannot restore the workbook.
3. On another machine, open a local workbook. In **Files**, enter the
   passphrase, choose the snapshot and click **Open file**. Repeat with
   the latest matching changes file. Diverged histories are rejected.
   A shared session accepts matching changes, keeping its own identity.

The server keeps state in memory unless configured for [encrypted disk
storage](state.md). The server appends encrypted changes to a log. A separate
process periodically replaces the portable `.rag` document. The running app sees plaintext. Use test data until
the design has had security review. There is no protection against a
compromised host or replacing a complete file with an old authentic copy.

## Deployment options

Use `BACKEND=native nix run .` for the compiled worker. JavaScript is the
default. For the interpreter, use `nix develop -c env BACKEND=interpreted make serve`
from a checkout so Stag can read the project sources. Node hosts loopback HTTP and
storage in all three cases. For browser-only hosting, run `nix develop -c make static` and
serve just `dist/` at the root of a trusted HTTPS or localhost origin.

## Terminal example and compiled Stag macro

Run `make example` after the setup below. Enter `A1=5` to change the price,
then `B1=10` to change the quantity. The total in C1 changes from 36 to 15
to 50. Type `quit` to exit. This uses the Stag interpreter in a terminal.

[The invoice](../example/main.stag) uses a Stag whole-block macro. Its core
calculation is ordinary typed Stag.

```ocaml
include%apply.(Rag.Formula.define "invoice") (struct
  let price = input 12
  let quantity = input 3
  let total = Int.mul price quantity
  let view = (price, quantity, total)
end)
```

Calling `invoice state` builds a fresh model in a Sink state. Each `input`
creates a mutable Sink variable. Each formula creates a node that reads the
earlier bindings it uses, including only the active branch of a match.
The last declaration, `view`, receives the handles directly. The example
uses `Rag.Grid.create` there to assign handles to cells. The grid only
converts to and from text at the display and editing boundary.

Use canonical uppercase addresses such as A1 or AA10. Each populated
address is declared once. Edits to missing or calculated cells return
errors. Call `Sink.Incr.State.stabilize` after a batch of input changes.
For this compiled path only inputs change at runtime. Rebuild after editing the Stag file.

The macro's formula subset includes literals, names, named function calls,
tuples, constructors and simple matches. Define pure helper functions outside
the block. Bindings are ordered and unannotated. The names `input`, `view`
and the prefix `__rag_` are reserved.

## Development

[core/](../core) holds the workbook format, reducer, journal, view planning,
Stag calculator and macro library. [frontend/](../frontend) contains the editor,
grid and replica. [backend/](../backend) owns the loopback server and worker.
[storage/](../storage) handles documents, the append-only log and the snapshot process.

From the checkout, use the pinned development shell

```sh
nix develop
make check test native
make web
npm test
npx playwright install chromium
npm run browser
npm run mobile
```

Run `make serve` in the shell for local edits. Make runs `npm ci --ignore-scripts`
when dependencies change. With sibling clones you can also use Make directly
with Node 24, Make and a built Stag compiler in `../stag`.

To work against local Sink changes, use `nix develop --override-input sink path:../sink`.
To advance one pin, run `nix flake update sink` (or `stag`, `stdlib`, `web`).
After changing the npm lockfile, update `npmDepsHash` in `flake.nix` using
`nix run nixpkgs#prefetch-npm-deps -- package-lock.json`. Run `nix flake check`
before committing the updated pins.

The test target runs the interpreter and JavaScript suites. Native tests
require Clang. Make stages the Sink sources in ignored `vendor/sink/`.
Override `SINK`, `STDLIB`, `STAG_WEB`, `STAG_ROOT` or `STAG_BUILD` for alternate checkouts.

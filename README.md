# Rag

Rag is a programmable spreadsheet built around Stag and Sink. This first
release provides reactive formulas, a sparse grid and a terminal example.

## Quick start on Apple Silicon or Linux

Install [Nix](https://nixos.org/download/) and Git. From the Rag checkout,
reuse sibling clones from Vision if you already have them.

```sh
export NIX_CONFIG='experimental-features = nix-command flakes'
test -d ../stag || git clone https://github.com/evan-a-w/stag.git ../stag
test -d ../sink || git clone https://github.com/evan-a-w/sink.git ../sink
(cd ../stag && nix develop -c dune build bin/stag_build/main.exe)
nix shell nixpkgs#gnumake -c make example
```

The example only needs Stag and Sink. The first compiler build can take a
while. Tested on Linux with Stag `355ac33a` and Sink `805a1bf`. The compiler
flake supports Apple Silicon. On Intel Macs use a Linux VM.

## Try the first sheet

Run `make example` after the setup below. Enter `A1=5` to change the price,
then `B1=10` to change the quantity. The total in C1 changes from 36 to 15
to 50. Type `quit` to exit. This uses the Stag interpreter in a terminal.

[The invoice](example/main.stag) uses a Stag whole-block macro. Its core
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
Only inputs change at runtime. Source edits currently require rebuilding.

The initial formula subset includes literals, names, named function calls,
tuples, constructors and simple matches. Define pure helper functions outside
the block. Bindings are ordered and unannotated. The names `input`, `view`
and the prefix `__rag_` are reserved. The web editor, persistence and
multi-view layout are future work.

## Development

Keep the [Stag compiler](https://github.com/evan-a-w/stag) in a sibling
directory named `stag` and [Sink](https://github.com/evan-a-w/sink) in
`../sink`. From the Rag root, build the compiler once and
check the project with

```sh
(cd ../stag && nix develop -c dune build bin/stag_build/main.exe)
make check
make test
nix develop ../stag -c make native
```

The test target runs the interpreter and JavaScript suites. Native tests
require Clang. Make stages the Sink sources in ignored `vendor/sink/`.
Set `SINK` to override `../sink/sink` and `STAG_BUILD` to use an existing stag-build executable elsewhere.

# Rag

Rag is a programmable spreadsheet built around a live Stag environment.
Each view pairs editable Stag source with a display defined by that source.
The initial layout model places grids of cells in horizontal and vertical boxes.

## Development

This checkout contains the project scaffolding. The workbook engine and web
interface are still to come.

Keep the [Stag compiler](https://github.com/evan-a-w/stag) in a sibling
directory named `stag`. From the Rag root, build the compiler once and
check the project with

```sh
(cd ../stag && nix develop -c dune build bin/stag_build/main.exe)
make check
```

Set `STAG_BUILD` to use an existing stag-build executable elsewhere.

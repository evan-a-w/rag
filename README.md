# Rag

Rag is a programmable spreadsheet built with Stag and Sink. Each view has
editable cells and source code that defines its layout and calculations.

```sh
nix run github:evan-a-w/rag
```

From a checkout, run `nix run .` for a blank sheet or `nix run . -- example`
for a sample invoice. Open **http://127.0.0.1:8080** for browser-only use
or follow the private link printed by the server to share a workbook.
By default the workbook lives in memory.

Press **E** to edit a cell, **V** to switch views, **Cmd/Alt+E** to edit
source and **?** for help. Try `21` in A1 and `Int.mul A1 2` in B1.
Quote text and omit the leading equals sign.

[Guide and development](docs/guide.md) · [Mobile and NetBird](docs/mobile.md) ·
[Storage and recovery](docs/state.md) · [Encrypted Git backups](docs/archive.md)

import { mount } from "../vendor/editor/editor.js";
import { isSnapshot } from "../core/schema.mjs";
import { connect } from "./replica.mjs";
import { column, coordinate, node, render } from "./grid.mjs";
import { blank, viewsOf, moduleName } from "../core/source.mjs";
import { lock, unlock, maxBytes } from "../storage/vault.mjs";
import { check } from "../core/book.mjs";

const $ = (id) => document.getElementById(id);
const editor = document.querySelector("aside"),
  dialog = document.querySelector("dialog");
const token = new URLSearchParams(location.hash.slice(1)).get("session");
if (token) history.replaceState(null, "", location.pathname + "#shared");
$("mode").textContent = token ? "Shared · backend" : "Local · in memory";
let replica,
  active,
  focus,
  busy = false,
  unsaved = false,
  editing = false;
let sourceEditor;
const canvas = $("canvas");
function hideEditor() {
  sourceEditor?.dispose();
  sourceEditor = undefined;
  editor.hidden = true;
  canvas.inert = false;
}
const windows = new Map();
const current = () => viewsOf(replica.state).find(([id]) => id === active);
const layout = () => replica.display.views.find((v) => v.id === active);
const selected = () => document.querySelector("td[aria-selected=true]");
const raw = (grid, ref) => current()[3].find(([g, r]) => g === grid && r === ref)?.[2];

function report(message, error = false) {
  const el = dialog.open ? $("fileMessage") : $("status");
  el.classList.toggle("error", error);
  el.textContent = message;
}
async function run(action) {
  if (busy) return;
  busy = true;
  try {
    await action();
  } catch (err) {
    report(err.message, true);
  } finally {
    busy = false;
  }
}
function choose(grid, ref, move = false, type = false, redraw = false) {
  if (move && editing && !confirm("Discard this cell edit?")) {
    $("entry").focus();
    return;
  }
  const [row, col] = coordinate(ref);
  windows.set(grid, [row - ((row - 1) % 10), col - ((col - 1) % 6)]);
  focus = { grid, ref };
  editing = false;
  const cells = replica.display.cells.filter((c) => c.id === active);
  const cell = cells.find((c) => c.grid === grid && c.ref === ref);
  const target =
    !redraw &&
    document.querySelector(`td[data-grid="${CSS.escape(grid)}"][data-ref="${CSS.escape(ref)}"]`);
  if (target) {
    const previous = selected();
    previous.tabIndex = -1;
    previous.setAttribute("aria-selected", "false");
    target.tabIndex = 0;
    target.setAttribute("aria-selected", "true");
  } else {
    const offsets = [...document.querySelectorAll(".scroll")].map((s) => s.scrollLeft);
    $("grids").replaceChildren(render(layout().root, cells, focus, choose, windows));
    document.querySelectorAll(".scroll").forEach((s, i) => (s.scrollLeft = offsets[i] || 0));
  }
  $("ref").textContent = grid + " · " + ref;
  $("entry").value = raw(grid, ref) ?? cell?.expression ?? cell?.value ?? "";
  $("entry").disabled = !!cell?.locked;
  $("bar").querySelector("button").disabled = !!cell?.locked;
  if (move) selected()?.focus();
  if (type && !cell?.locked) $("entry").select();
}
function draw(id = active, move = false) {
  const next = replica.display.views.find((v) => v.id === id) ?? replica.display.views[0];
  if (active !== next.id) {
    focus = null;
    windows.clear();
  }
  active = next.id;
  const nav = document.querySelector("nav");
  nav.replaceChildren(
    ...replica.display.views.map((v) => {
      const b = node("button", v.title);
      b.setAttribute("aria-current", String(v.id === active));
      b.onclick = () => {
        if (!busy && discard()) {
          hideEditor();
          draw(v.id);
        }
      };
      return b;
    }),
  );
  if (!focus || !next.grids.includes(focus.grid)) focus = { grid: next.grids[0], ref: "A1" };
  editing = false;
  choose(focus.grid, focus.ref, move, false, true);
  $("rev").textContent = "Revision " + replica.state[2];
  report("Double-click a cell to edit · Enter expressions directly · Quote text");
}
function discardSafe() {
  return (
    !editing &&
    (editor.hidden || (sourceEditor.getValue() === current()[2] && $("name").value === current()[1]))
  );
}
function discard() {
  return discardSafe() || confirm("Discard the unfinished edit?");
}
function toggle() {
  if (!replica || busy) return;
  if (!editor.hidden) {
    if (discard()) hideEditor();
    return;
  }
  if (editing) {
    if (!discard()) return;
    choose(focus.grid, focus.ref);
  }
  canvas.inert = true;
  editor.hidden = false;
  sourceEditor = mount($("source"), current()[2], {
    replica,
    id: active,
    feedback: $("feedback"),
    jump({ id, offset }) {
      if (busy || !discard()) return;
      hideEditor();
      draw(id);
      toggle();
      const pos = sourceEditor.getModel().getPositionAt(offset);
      sourceEditor.setPosition(pos);
      sourceEditor.revealPositionInCenter(pos);
    },
  });
  $("name").value = current()[1];
  $("identity").textContent =
    "Module: " + (moduleName(current()[1]) ?? "use a simple name") + " · ID: " + active;
  sourceEditor.focus();
}
async function commit(ops, id = active) {
  document.querySelector("main").inert = true;
  try {
    await replica.edit(ops);
  } finally {
    document.querySelector("main").inert = false;
  }
  unsaved = true;
  hideEditor();
  draw(id, true);
}
$("code").onclick = toggle;
$("close").onclick = toggle;
$("apply").onclick = () =>
  run(() =>
    commit([
      ["rename", active, $("name").value],
      ["source", active, sourceEditor.getValue()],
    ]),
  );
$("remove").onclick = () =>
  run(async () => {
    if (confirm("Remove this view and its inputs?")) await commit([["remove", active]]);
  });
$("add").onclick = () =>
  run(async () => {
    if (!discard()) return;
    const name = prompt("View name", "Sheet " + (replica.state[4].length + 1));
    if (!name) return;
    const id = crypto.randomUUID();
    await commit([["add", id, name, blank]], id);
  });
$("entry").oninput = () => (editing = true);
const cellOp = (ref, value) => ["cell", active, focus.grid, ref, value];
$("bar").onsubmit = (event) => {
  event.preventDefault();
  if (!editor.hidden || $("entry").disabled || !editing) return;
  run(() => commit([cellOp(focus.ref, $("entry").value)]));
};
$("grids").addEventListener("paste", (event) => {
  if (!editor.hidden || busy) return;
  event.preventDefault();
  const [r, c] = coordinate(focus.ref);
  const rows = event.clipboardData
    .getData("text/plain")
    .replace(/\r\n?/g, "\n")
    .replace(/\n$/, "")
    .split("\n");
  run(async () => {
    check(rows.length <= 1000, "Paste up to 1000 cells at once");
    const ops = rows.flatMap((line, i) =>
      line.split("\t").map((v, j) => cellOp(column(c + j) + (r + i), v)),
    );
    await commit(ops);
  });
});
document.addEventListener("keydown", (event) => {
  if (busy || dialog.open || !replica) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "e") {
    event.preventDefault();
    toggle();
    return;
  }
  if (event.defaultPrevented) return;
  if (event.key === "Escape" && !editor.hidden) return toggle();
  if (!editor.hidden) return;
  if (event.target === $("entry") && event.key === "Escape") {
    editing = false;
    return choose(focus.grid, focus.ref, true);
  }
  if (event.target.tagName !== "TD" || event.metaKey || event.ctrlKey || event.altKey) return;
  const dirs = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  if (Object.hasOwn(dirs, event.key)) {
    event.preventDefault();
    const [dr, dc] = dirs[event.key],
      [r, c] = coordinate(focus.ref);
    choose(
      focus.grid,
      column(Math.max(1, Math.min(18278, c + dc))) + Math.max(1, Math.min(9999999, r + dr)),
      true,
    );
  } else if (!$("entry").disabled) {
    if (event.key === "Enter") {
      event.preventDefault();
      $("entry").select();
    } else if (["Backspace", "Delete"].includes(event.key)) run(() => commit([cellOp(focus.ref, "")]));
    else if (event.key.length === 1) {
      event.preventDefault();
      $("entry").focus();
      $("entry").value = event.key;
      editing = true;
    }
  }
});

$("files").onclick = () => {
  if (busy || !replica) return;
  if (!editor.hidden || editing) return report("Apply or cancel edits before opening files", true);
  $("fileMessage").textContent = "";
  $("delta").disabled = !replica.dirty;
  $("checkpoint").textContent =
    "Save a snapshot first. Changes start at revision " +
    replica.since +
    ". Apply them to a matching copy. Snapshots open in local mode.";
  dialog.showModal();
};
$("dismiss").onclick = () => dialog.close();
dialog.onclose = () => $("transfer").reset();
$("transfer").onsubmit = (event) => {
  event.preventDefault();
  const mode = event.submitter.value;
  run(async () => {
    const password = $("password").value;
    const repeat = $("confirm").value;
    $("password").value = "";
    $("confirm").value = "";
    if (mode !== "open") check(password === repeat, "Passphrases must match");
    if (mode === "open") {
      const file = $("file").files[0];
      check(file && file.size <= maxBytes, "Choose a Rag file up to 4 MiB");
      const value = await unlock(new Uint8Array(await file.arrayBuffer()), password);
      if (isSnapshot(value)) {
        check(!token, "Open snapshots from the local workbook URL without the session link");
        if (!confirm("Replace the current local workbook?")) return;
        replica = await connect(null, value);
        unsaved = false;
        active = null;
      } else {
        if (token && !confirm("Apply these changes to the shared workbook?")) return;
        await replica.importChanges(value);
        unsaved = true;
      }
      dialog.close();
      draw();
    } else {
      const all = mode === "snapshot";
      const data = await lock(all ? replica.state : replica.patches(), password);
      const url = URL.createObjectURL(new Blob([data]));
      const a = node("a");
      a.href = url;
      a.download = "rag-" + mode + "-" + replica.state[2] + ".rag";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      if (all) replica.checkpoint();
      unsaved = false;
      dialog.close();
      report("Encrypted file prepared. Check your downloads.");
    }
  });
};
window.addEventListener("beforeunload", (event) => {
  if ((!token && unsaved) || editing || (!editor.hidden && !discardSafe())) {
    event.preventDefault();
    event.returnValue = true;
  }
});
await run(async () => {
  check(
    location.hash !== "#shared" || token,
    "Reopen the private link printed by the server to reconnect.",
  );
  replica = await connect(token);
  draw();
});
if (token)
  setInterval(() => {
    if (
      !replica ||
      busy ||
      !editor.hidden ||
      dialog.open ||
      editing ||
      document.activeElement === $("entry")
    )
      return;
    run(async () => {
      if (
        await replica.refresh(() => editor.hidden && !editing && document.activeElement !== $("entry"))
      )
        draw(active, document.activeElement?.tagName === "TD");
    });
  }, 1500);

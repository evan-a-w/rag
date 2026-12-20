import { quickOpen } from "./quick-open.mjs";
import { mount } from "../vendor/editor/editor.js";
import { isSnapshot } from "../core/schema.mjs";
import { connect } from "./replica.mjs";
import { column, coordinate, node, render } from "./grid.mjs";
import { blank, viewsOf, moduleName } from "../core/source.mjs";
import { lock, unlock, maxBytes } from "../storage/vault.mjs";
import { check } from "../core/book.mjs";

const $ = (id) => document.getElementById(id);
const editor = document.querySelector("aside"),
  dialog = $("files");
const modal = () => document.querySelector("dialog[open]");
const idle = () => editor.hidden && !modal();
for (const button of document.querySelectorAll("[data-close]"))
  button.onclick = () => {
    if (!busy) button.closest("dialog").close();
  };
for (const box of document.querySelectorAll("dialog"))
  box.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
const token = new URLSearchParams(location.hash.slice(1)).get("session");
if (token) history.replaceState(null, "", location.pathname + "#shared");

let replica,
  active,
  focus,
  busy = false,
  unsaved = false;
let sourceEditor;
const canvas = $("canvas");
function hideEditor() {
  sourceEditor?.dispose();
  sourceEditor = undefined;
  editor.hidden = true;
  $("help").hidden = false;
  canvas.inert = false;
}
const windows = new Map();
const current = () => viewsOf(replica.state).find(([id]) => id === active);
const layout = () => replica.display.views.find((v) => v.id === active);
const selected = () => document.querySelector("td[aria-selected=true]");
const raw = (grid, ref) => current()[3].find(([g, r]) => g === grid && r === ref)?.[2];

function report(message, error = false) {
  const el = modal()?.querySelector("[role=status]") ?? $("status");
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
  const [row, col] = coordinate(ref);
  windows.set(grid, [row - ((row - 1) % 10), col - ((col - 1) % 6)]);
  focus = { grid, ref };
  const cells = replica.display.cells.filter((c) => c.id === active);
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
  if (move) selected()?.focus();
  if (type) edit();
}
function draw(id = active, move = false) {
  const next = replica.display.views.find((v) => v.id === id) ?? replica.display.views[0];
  if (active !== next.id) {
    focus = null;
    windows.clear();
  }
  active = next.id;
  canvas.setAttribute("aria-label", next.title);
  if (!focus || !next.grids.includes(focus.grid)) focus = { grid: next.grids[0], ref: "A1" };
  choose(focus.grid, focus.ref, move, false, true);
  report("");
}
function discardSafe() {
  return editor.hidden || sourceEditor.getValue() === current()[2];
}
function discard() {
  return discardSafe() || confirm("Discard the unfinished edit?");
}
function toggle() {
  if (!replica || busy) return;
  if (!editor.hidden) {
    if (discard()) {
      hideEditor();
      selected()?.focus();
    }
    return;
  }
  canvas.inert = true;
  editor.hidden = false;
  $("help").hidden = true;
  sourceEditor = mount($("source"), current()[2], {
    replica,
    id: active,
    feedback: $("feedback"),
    jump({ id, offset }) {
      if (!switchSource(id)) return;
      const pos = sourceEditor.getModel().getPositionAt(offset);
      sourceEditor.setPosition(pos);
      sourceEditor.revealPositionInCenter(pos);
    },
  });
  $("sourceView").replaceChildren(
    ...replica.display.views.map((v) => new Option(v.title, v.id, false, v.id === active)),
  );
  $("identity").textContent =
    "Module: " + (moduleName(current()[1]) ?? "use a simple name") + " · ID: " + active;
  sourceEditor.focus();
}
function switchSource(id) {
  if (id === active && sourceEditor) {
    sourceEditor.focus();
    return true;
  }
  if (busy || !discard()) {
    $("sourceView").value = active;
    return false;
  }
  hideEditor();
  draw(id);
  toggle();
  return true;
}
$("sourceView").onchange = () => switchSource($("sourceView").value);
async function commit(ops, id = active) {
  document.querySelector("main").inert = true;
  try {
    await replica.edit(ops);
  } finally {
    document.querySelector("main").inert = false;
  }
  unsaved = true;
  modal()?.close();
  hideEditor();
  draw(id, true);
}
$("close").onclick = toggle;
$("apply").onclick = () => run(() => commit([["source", active, sourceEditor.getValue()]]));
$("remove").onclick = () =>
  run(async () => {
    if (confirm("Remove this view and its inputs?")) await commit([["remove", active]]);
  });
function views() {
  const box = $("views");
  $("choices").replaceChildren(
    ...replica.display.views.map((v) => {
      const row = node("div"),
        open = node("button"),
        rename = node("button", "Rename");
      open.append(node("span", v.title));
      open.setAttribute("aria-current", String(v.id === active));
      open.onclick = () => {
        if (!busy) {
          box.close();
          draw(v.id, true);
        }
      };
      rename.setAttribute("aria-label", "Rename " + v.title);
      rename.onclick = () =>
        run(async () => {
          const title = prompt("View name", v.title);
          if (title && title !== v.title) await commit([["rename", v.id, title]]);
        });
      row.append(open, rename);
      return row;
    }),
  );
  $("newView").reset();
  box.showModal();
  report("");
  box.querySelector("[aria-current=true]").focus();
}
$("choices").onkeydown = (event) => {
  if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const row = event.target.closest("button").parentElement;
  const next = event.key === "ArrowUp" ? row.previousElementSibling : row.nextElementSibling;
  if (next) next.firstElementChild.focus();
  else if (event.key === "ArrowDown") $("name").focus();
};
$("newView").onsubmit = (event) => {
  event.preventDefault();
  const id = crypto.randomUUID();
  run(() => commit([["add", id, $("name").value, blank]], id));
};
const cellOp = (ref, value) => ["cell", active, focus.grid, ref, value];
const currentCell = () =>
  replica.display.cells.find((c) => c.id === active && c.grid === focus.grid && c.ref === focus.ref);
function edit() {
  const { grid, ref } = focus;
  const cell = currentCell();
  $("ref").textContent = grid + " · " + ref;
  const entry = $("entry");
  entry.defaultValue = raw(grid, ref) ?? cell?.expression ?? cell?.value ?? "";
  entry.value = entry.defaultValue;
  entry.readOnly = !!cell?.locked;
  $("saveCell").textContent = entry.readOnly ? "Open source" : "Save";
  $("hint").textContent = entry.readOnly
    ? "This cell is defined in the view source."
    : 'Enter an expression, such as Int.add 2 3 or "Hello".';
  $("cell").showModal();
  report(cell?.error ?? "", !!cell?.error);
  entry.focus();
  entry.select();
}
$("editCell").onsubmit = (event) => {
  event.preventDefault();
  if (busy) return;
  const entry = $("entry");
  if (entry.readOnly) {
    $("cell").close();
    toggle();
    return;
  }
  if (entry.value === entry.defaultValue) {
    $("cell").close();
    return;
  }
  run(() => commit([cellOp(focus.ref, entry.value)]));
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
const editorCommands = [
  {
    label: "View source",
    keys: "Alt E / Cmd E",
    match: (e) => (e.altKey || e.metaKey || e.ctrlKey) && e.code === "KeyE",
    action: toggle,
  },
  {
    label: "Open source file",
    keys: "Alt P / Cmd P",
    match: (e) => !e.shiftKey && !e.ctrlKey && (e.altKey || e.metaKey) && e.code === "KeyP",
    action: () => quickOpen($("quickOpen"), replica.display.views, active, switchSource),
  },
];
// Handle Rag's editor shortcuts before Monaco, including macOS Find with Selection.
document.addEventListener(
  "keydown",
  (event) => {
    if (editor.hidden || modal() || event.isComposing) return;
    const command = editorCommands.find((c) => c.match(event));
    if (!command) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !busy) command.action();
  },
  { capture: true },
);
const commands = [
  ...editorCommands,
  { label: "Files", keys: "Alt F", match: (e) => e.altKey && e.code === "KeyF", action: files },
  { label: "Edit cell", keys: "E", match: (e) => plain(e) && e.key === "e", action: edit },
  { label: "Change or create view", keys: "V", match: (e) => plain(e) && e.key === "v", action: views },
];
const plain = (e) => !e.altKey && !e.metaKey && !e.ctrlKey;
function help() {
  if (!busy && replica && idle()) $("shortcuts").showModal();
}
$("help").onclick = help;
for (const command of commands) {
  const button = node("button", command.label);
  button.append(node("kbd", command.keys));
  button.onclick = () => {
    $("shortcuts").close();
    command.action();
  };
  $("commands").append(button);
}
document.addEventListener("keydown", (event) => {
  if (busy || !replica || event.isComposing) return;
  const popup = modal();
  if (popup && popup !== $("shortcuts")) return;
  const command = commands.find((c) => c.match(event));
  if (!editor.hidden) {
    if (event.key === "Escape" && !event.defaultPrevented) toggle();
    return;
  }
  if (event.defaultPrevented) return;
  if (command) {
    event.preventDefault();
    if (event.repeat) return;
    popup?.close();
    command.action();
    return;
  }
  if (plain(event) && event.key === "?") {
    event.preventDefault();
    if (!event.repeat) $("shortcuts").open ? $("shortcuts").close() : help();
    return;
  }
  if (popup || !plain(event) || event.target.tagName !== "TD") return;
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
  } else if (event.key === "Enter") {
    event.preventDefault();
    edit();
  } else if (["Backspace", "Delete"].includes(event.key) && !currentCell()?.locked)
    run(() => commit([cellOp(focus.ref, "")]));
});

function files() {
  $("fileMessage").textContent = "";
  $("delta").disabled = !replica.dirty;
  $("checkpoint").textContent =
    "Save a snapshot first. Changes start at revision " +
    replica.since +
    ". Apply them to a matching copy. Snapshots open in local mode.";
  dialog.showModal();
}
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
  if (
    (!token && unsaved) ||
    ($("cell").open && $("entry").value !== $("entry").defaultValue) ||
    (!editor.hidden && !discardSafe())
  ) {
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
  draw(active, true);
});
if (token)
  setInterval(() => {
    if (!replica || busy || !idle()) return;
    run(async () => {
      if (await replica.refresh(idle)) draw(active, document.activeElement?.tagName === "TD");
    });
  }, 1500);

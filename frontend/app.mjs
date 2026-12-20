import { mobile } from "./mobile.mjs";
import { deviceStore } from "./device.mjs";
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
const params = new URLSearchParams(location.hash.slice(1));
let sealed = params.has("relay"),
  token = params.get(sealed ? "relay" : "session"),
  device;
let offlineUnavailable = !("serviceWorker" in navigator);
if (!offlineUnavailable)
  navigator.serviceWorker.register("/offline.js").catch(() => {
    offlineUnavailable = true;
    if (replica) syncStatus();
  });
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
    if (replica) syncStatus();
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
  $("touchView").textContent = next.title + " ▾";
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
  editor.hidden = false;
  $("help").hidden = true;
  sourceEditor = mount($("source"), current()[2], {
    replica,
    id: active,
    feedback: $("feedback"),
    jump({ id, offset }) {
      if (switchSource(id)) sourceEditor.reveal(offset);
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
  if (ops.every(([kind]) => kind === "cell")) sourceEditor?.refreshWorkbook();
  else hideEditor();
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
  $("clearCell").hidden = entry.readOnly;
  $("saveCell").textContent = entry.readOnly ? "Open source" : "Save";
  $("hint").textContent = entry.readOnly
    ? "This cell is defined in the view source."
    : 'Enter an expression, such as Int.add 2 3 or "Hello".';
  $("cell").showModal();
  report(cell?.error ?? "", !!cell?.error);
  entry.focus();
  entry.select();
}
$("clearCell").onclick = () => {
  $("entry").value = "";
  $("entry").focus();
};
$("editCell").onsubmit = (event) => {
  event.preventDefault();
  if (busy) return;
  const entry = $("entry");
  if (entry.readOnly) {
    $("cell").close();
    if (sourceEditor) sourceEditor.focus();
    else toggle();
    return;
  }
  if (entry.value === entry.defaultValue) {
    $("cell").close();
    return;
  }
  run(() => commit([cellOp(focus.ref, entry.value)]));
};
$("grids").addEventListener("paste", (event) => {
  if (busy || modal()) return;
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
  if (event.defaultPrevented) return;
  if (!editor.hidden) {
    if (event.key === "Escape") return toggle();
    if (!canvas.contains(event.target)) return;
    // View and file actions can replace the source underneath a draft.
    if (command && command.action !== edit) {
      event.preventDefault();
      if (!event.repeat && discard()) {
        hideEditor();
        command.action();
      }
      return;
    }
  }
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

mobile({ grids: $("grids"), choose, edit, views, ready: () => !!replica && !busy && idle() });
function syncStatus() {
  const waiting = replica.pending;
  $("syncState").textContent = [
    offlineUnavailable ? "Offline startup unavailable" : "",
    replica.problem,
    waiting ? waiting + " unsynced · " + (replica.remembered ? "saved here" : "keep tab open") : "",
    replica.conflicted ? "Open Files to resolve" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
$("join").onclick = () =>
  run(async () => {
    const value = prompt("Paste the private link from this Rag server");
    if (!value) return;
    const link = new URL(value);
    check(
      link.origin === location.origin && /^#(session|relay)=[0-9a-f]{64}$/.test(link.hash),
      "Use a private link from this origin",
    );
    if (replica.pending && !replica.remembered)
      throw new Error("Save or sync pending edits before switching");
    location.hash = link.hash;
    location.reload();
  });
$("remember").onclick = () =>
  run(async () => {
    const pass = $("password").value;
    check(pass === $("confirm").value, "Passphrases must match");
    check(device && !device.saved, "A device copy already exists. Open it from the home page first.");
    await replica.remember(device, pass);
    dialog.close();
    report("Encrypted offline copy enabled");
  });
$("forget").onclick = () =>
  run(async () => {
    if (!confirm("Remove the encrypted device copy? Keep this tab open until any pending edits sync."))
      return;
    await replica.forget();
    dialog.close();
    report("Device copy removed");
  });
$("useServer").onclick = () =>
  run(async () => {
    if (
      !confirm(
        "Discard local edits and load the server version? Save a separate snapshot first to keep your changes.",
      )
    )
      return;
    await replica.useServer();
    dialog.close();
    draw();
  });
function files() {
  $("remember").hidden = !device || device.saved;
  $("forget").hidden = !replica.remembered;
  $("useServer").hidden = !replica.pending;
  $("deviceInfo").textContent = replica.pending
    ? "Pending changes stay on this device. Save a separate snapshot before replacing them."
    : replica.remembered
      ? "Encrypted device copy enabled."
      : device?.saved
        ? "Another copy is saved here. Open the home page to unlock it."
        : device
          ? "Enter the passphrase twice to enable offline storage."
          : "Device storage unavailable.";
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
        check(!replica.remembered, "Forget the current device copy before replacing this workbook");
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
    (!replica?.remembered && ((!token && unsaved) || replica?.pending)) ||
    ($("cell").open && $("entry").value !== $("entry").defaultValue) ||
    (!editor.hidden && !discardSafe())
  ) {
    event.preventDefault();
    event.returnValue = true;
  }
});
const login = $("unlock");
async function initialise() {
  const withExample = !!document.querySelector('meta[name="rag-example"]');
  try {
    device = await deviceStore();
  } catch {
    device = null;
  }
  const resume = location.hash !== "#local" && !token && device?.saved;
  const direct = document.querySelector('meta[name="rag-direct"]');
  if (direct && !resume && !token && location.hash !== "#local") token = "direct";
  if (sealed || resume) {
    $("loginInfo").textContent = resume
      ? "Open the encrypted copy on this device."
      : "Use the same passphrase on all devices. The first device creates the workbook. Keep a backup of your passphrase.";
    $("repeatLabel").hidden = !!resume;
    $("keepLabel").hidden = !!resume || !device || device.saved;
    login.oncancel = (event) => event.preventDefault();
    $("localOnly").onclick = () => {
      if (busy) return;
      location.replace(location.origin + "/#local");
      location.reload();
    };
    $("login").onsubmit = (event) => {
      event.preventDefault();
      run(async () => {
        const password = $("secret").value;
        if (!resume) check(password === $("repeatSecret").value, "Passphrases must match");
        const saved = resume ? await device.load(password) : null;
        if (saved) {
          token = saved.token;
          sealed = saved.sealed;
        }
        replica = await connect(token, null, {
          withExample,
          sealed,
          password,
          saved,
          store: resume || ($("keep").checked && !device?.saved) ? device : null,
        });
        login.close();
        $("login").reset();
        draw(active, true);
        if (token) setTimeout(refresh, 0);
      });
    };
    login.showModal();
    return;
  }
  check(
    location.hash !== "#shared" || token,
    "Reopen the private link printed by the server to reconnect.",
  );
  replica = await connect(token, null, { withExample });
  draw(active, true);
}
await run(initialise);
// Waiting on a poll must not swallow a tap or keystroke. Reserve the UI
// only while installing the response, and ignore replies to stale requests.
let polling = false;
async function refresh() {
  if (polling || !replica || !token || busy || !idle() || document.hidden) return;
  polling = true;
  let reserved = false;
  try {
    const changed = await replica.refresh(() => {
      if (!idle() || busy) return false;
      reserved = busy = true;
      return true;
    });
    if (changed) draw(active, document.activeElement?.tagName === "TD");
  } catch (error) {
    if (idle()) report(error.message, true);
  } finally {
    if (reserved) busy = false;
    polling = false;
    syncStatus();
  }
}
setInterval(refresh, 2500);
window.addEventListener("online", refresh);
document.addEventListener("visibilitychange", refresh);

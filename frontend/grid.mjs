export function column(n) {
  let result = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + ((n - 1) % 26)) + result;
  return result;
}
export function coordinate(ref) {
  const [, letters, row] = /^([A-Z]+)(\d+)$/.exec(ref);
  let col = 0;
  for (const c of letters) col = col * 26 + c.charCodeAt(0) - 64;
  return [+row, col];
}
export function node(tag, label, cls) {
  const el = document.createElement(tag);
  if (label !== undefined) el.textContent = label;
  if (cls) el.className = cls;
  return el;
}

// Render a bounded window even for sparse, distant addresses.
export function render(root, cells, focus, choose, windows) {
  const maps = new Map();
  for (const cell of cells) {
    if (!maps.has(cell.grid)) maps.set(cell.grid, new Map());
    maps.get(cell.grid).set(cell.ref, cell);
  }
  function draw(layout) {
    const { kind, grid } = layout;
    if (kind !== "cells") {
      const box = node("div", undefined, kind);
      box.append(...layout.children.map(draw));
      return box;
    }
    const frame = node("section", undefined, "grid");
    const header = node("div", undefined, "heading");
    header.append(node("strong", grid));
    const table = node("table");
    table.setAttribute("aria-label", grid);
    const [first, left] = windows.get(grid) || [1, 1];
    const rows = 10,
      cols = 6;
    function page(label, dr, dc, title) {
      const button = node("button", label);
      button.setAttribute("aria-label", title + " " + grid);
      button.disabled = first + dr < 1 || left + dc < 1 || left + dc > 18278 || first + dr > 9999999;
      button.onclick = () => choose(grid, column(left + dc) + (first + dr), true);
      header.append(button);
    }
    page("←", 0, -cols, "Previous columns");
    page("→", 0, cols, "Next columns");
    page("↑", -rows, 0, "Previous rows");
    page("↓", rows, 0, "Next rows");
    const letters = node("tr");
    letters.append(node("th", ""));
    for (let col = left; col < left + cols && col <= 18278; col++)
      letters.append(node("th", column(col)));
    table.append(letters);
    for (let row = first; row < first + rows && row <= 9999999; row++) {
      const tr = node("tr");
      tr.append(node("th", row));
      for (let col = left; col < left + cols && col <= 18278; col++) {
        const ref = column(col) + row;
        const cell = maps.get(grid)?.get(ref);
        const td = node("td", cell?.value ?? "");
        td.setAttribute("aria-label", grid + " " + ref);
        td.dataset.grid = grid;
        td.dataset.ref = ref;
        if (cell?.locked) td.classList.add("locked");
        if (cell?.error) {
          td.classList.add("fault");
          td.title = cell.error;
          td.setAttribute("aria-description", cell.error);
        }
        if (/^-?\d+$/.test(cell?.value)) td.classList.add("number");
        const current = focus?.grid === grid && focus.ref === ref;
        td.tabIndex = current ? 0 : -1;
        td.setAttribute("aria-selected", String(current));
        td.onclick = () => choose(grid, ref, true);
        td.ondblclick = () => choose(grid, ref, true, true);
        tr.append(td);
      }
      table.append(tr);
    }
    const scroll = node("div", undefined, "scroll");
    scroll.append(table);
    frame.append(header, scroll);
    return frame;
  }
  return draw(root);
}

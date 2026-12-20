import { node } from "./grid.mjs";

// Prefer exact and contiguous matches, then short gaps between typed letters.
function rank(title, query) {
  const text = title.toLowerCase();
  if (!query || text === query) return 0;
  const at = text.indexOf(query);
  if (at >= 0) return at ? 2 : 1;
  let cursor = 0,
    gaps = 0;
  for (const char of query) {
    const found = text.indexOf(char, cursor);
    if (found < 0) return Infinity;
    gaps += found - cursor;
    cursor = found + char.length;
  }
  return 3 + gaps;
}

export function quickOpen(dialog, views, active, open) {
  const input = dialog.querySelector("input");
  const list = dialog.querySelector("[role=listbox]");
  const status = dialog.querySelector("[role=status]");
  let index;
  function select(i) {
    list.children[index]?.setAttribute("aria-selected", "false");
    index = i;
    const option = list.children[i];
    if (!option) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  }
  function filter() {
    const query = input.value.trim().toLowerCase();
    const matches = views
      .map((view) => ({ view, score: rank(view.title, query) }))
      .filter(({ score }) => Number.isFinite(score))
      .sort((a, b) => a.score - b.score);
    list.replaceChildren(
      ...matches.map(({ view }, i) => {
        const item = node("div");
        item.id = "match-" + i;
        item.setAttribute("role", "option");
        item.append(node("span", view.title));
        if (view.id === active) item.append(node("small", "Current"));
        item.onclick = () => {
          dialog.close();
          open(view.id);
        };
        return item;
      }),
    );
    status.textContent = matches.length ? "" : "No matching files";
    select(query ? 0 : matches.findIndex(({ view }) => view.id === active));
  }
  input.value = "";
  input.oninput = filter;
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    const n = list.children.length;
    if (e.key === "Enter") {
      e.preventDefault();
      list.children[index]?.click();
    }
    if (n && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      select((index + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    }
  };
  dialog.showModal();
  filter();
  input.focus();
}

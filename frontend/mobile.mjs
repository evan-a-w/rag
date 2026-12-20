// Delegate gestures to the stable container so a redraw has no listeners
// to detach. Native scrolling cancels a press via pointercancel.
export function mobile({ grids, choose, edit, views, ready }) {
  document.getElementById("touchView").onclick = () => {
    if (ready()) views();
  };
  document.getElementById("touchEdit").onclick = () => {
    if (ready()) edit();
  };
  let press, previous;
  const cancel = () => {
    clearTimeout(press?.timer);
    press = null;
  };
  grids.addEventListener("pointerdown", (event) => {
    cancel();
    const td = event.target.closest("td");
    if (!td || event.pointerType !== "touch" || !event.isPrimary || !ready()) return;
    press = {
      td,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        if (ready() && td.isConnected) {
          choose(td.dataset.grid, td.dataset.ref, true, true);
          previous = null;
        }
        cancel();
      }, 550),
    };
  });
  grids.addEventListener("pointermove", (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancel();
  });
  grids.addEventListener("pointercancel", cancel);
  grids.addEventListener("contextmenu", (e) => {
    if (press) e.preventDefault();
  });
  grids.addEventListener("pointerup", (e) => {
    if (!press) return;
    const { td } = press;
    cancel();
    if (!td.isConnected || !ready()) return;
    if (previous?.td === td && e.timeStamp - previous.time < 350) {
      e.preventDefault();
      previous = null;
      choose(td.dataset.grid, td.dataset.ref, true, true);
    } else previous = { td, time: e.timeStamp };
  });
}

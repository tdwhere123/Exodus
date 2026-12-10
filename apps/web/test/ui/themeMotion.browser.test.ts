import { expect, it } from "vite-plus/test";

import "~/ui/crate.css";

it.each([
  "menu-popup",
  "select-popup",
  "command-dialog-popup",
  "dialog-popup",
  "alert-dialog-popup",
  "popover-popup",
  "tooltip-popup",
  "toast-root",
  "toast-popup",
  "sheet-popup",
])("fades %s on entry and exit but not while open", (slot) => {
  const surface = document.createElement("div");
  surface.dataset.slot = slot;
  if (slot === "sheet-popup") surface.dataset.side = "right";
  surface.style.transition = "none";
  document.body.append(surface);
  try {
    expect(getComputedStyle(surface).opacity).toBe("1");
    for (const state of ["data-starting-style", "data-ending-style"]) {
      surface.setAttribute(state, "");
      expect(getComputedStyle(surface).opacity, state).toBe("0");
      surface.removeAttribute(state);
      expect(getComputedStyle(surface).opacity).toBe("1");
    }
  } finally {
    surface.remove();
  }
});

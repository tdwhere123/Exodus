import "~/index.css";
import "~/shell/shell.css";
import "~/shell/workspaceAppearance.css";

import { expect, it } from "vite-plus/test";

import { syncDocumentElectronPlatformClasses } from "~/host/desktop/windowControlsOverlay";
import { neighborToneStyle } from "~/assets/avatars/neighborTone";
import { EXODUS_THEME_IDS, resolveExodusThemeAttributes } from "~/ui/theme";

it.each([
  { platform: "Win32", gutter: 6 },
  { platform: "Linux", gutter: 0 },
])("preserves the native $platform resize area across desktop palettes", ({ platform, gutter }) => {
  const html = document.documentElement;
  const root = document.createElement("div");
  root.id = "root";
  root.style.setProperty("--desktop-window-controls-trailing-inset", "138px");
  const shell = document.createElement("div");
  shell.dataset.exDesktop = "";
  const bar = document.createElement("header");
  bar.dataset.exShellTopbar = "";
  shell.append(bar);
  root.append(shell);
  document.body.append(root);
  const previous = Object.keys(resolveExodusThemeAttributes()).map(
    (key) => [key, html.getAttribute(key)] as const,
  );
  const previousPalette = html.getAttribute("data-desk-palette");
  const stop = syncDocumentElectronPlatformClasses(platform);
  try {
    for (const theme of EXODUS_THEME_IDS) {
      for (const [key, value] of Object.entries(resolveExodusThemeAttributes(theme))) {
        html.setAttribute(key, value);
        shell.setAttribute(key, value);
      }
      const edge = root.getBoundingClientRect().right;
      expect(edge - bar.getBoundingClientRect().right).toBe(gutter);
      expect(getComputedStyle(bar).paddingRight).toBe(`${148 - gutter}px`);
      if (gutter) {
        expect(document.elementFromPoint(edge - 1, 20)).toBe(root);
        const rail = getComputedStyle(bar).backgroundColor;
        expect(getComputedStyle(root).backgroundColor).toBe(rail);
        expect(getComputedStyle(shell).backgroundColor).toBe(rail);
        html.setAttribute("data-desk-palette", "grove");
        shell.setAttribute("data-neighbor-atmosphere", "");
        const tone = neighborToneStyle("mira")!;
        shell.style.setProperty(
          "--ex-neighbor-tone",
          String((tone as Record<string, unknown>)["--ex-neighbor-tone"]),
        );
        expect(getComputedStyle(bar).backgroundColor).toBe(getComputedStyle(root).backgroundColor);
        expect(getComputedStyle(shell).backgroundColor).toBe(
          getComputedStyle(root).backgroundColor,
        );
        shell.removeAttribute("data-neighbor-atmosphere");
        shell.style.removeProperty("--ex-neighbor-tone");
        if (previousPalette === null) html.removeAttribute("data-desk-palette");
        else html.setAttribute("data-desk-palette", previousPalette);
      } else {
        expect(getComputedStyle(root).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      }
    }
  } finally {
    stop();
    root.remove();
    if (previousPalette === null) html.removeAttribute("data-desk-palette");
    else html.setAttribute("data-desk-palette", previousPalette);
    for (const [key, value] of previous) {
      if (value === null) html.removeAttribute(key);
      else html.setAttribute(key, value);
    }
  }
});

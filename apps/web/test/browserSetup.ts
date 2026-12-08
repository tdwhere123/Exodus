// Use the app stylesheet: unstyled modal viewports sit behind Base UI’s inert backdrop.
import "../src/index.css";

import { beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { initializeI18n } from "../src/i18n/initializeI18n";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    readColdGallery: () => Promise<{ fonts: string[]; errors: string[] }>;
    /** Defined in vite.config.ts. Moves Playwright's mouse off the page. */
    resetPointer: () => Promise<void>;
    dragDockTab: (from: string, to: string) => Promise<void>;
    panelPointer: (action: "down" | "move" | "up", offsetX?: number) => Promise<void>;
  }
}

// Playwright's mouse outlives each test and each file, so whatever the next test mounts
// under its last position starts hovered. Registered here rather than in render() so tests
// that mount without it are covered too. Before each test, not after: a timed-out test keeps
// running and can move the mouse after its own afterEach.
beforeEach(async () => {
  await commands.resetPointer();
});

// The app initializes GT at startup; components using its hooks need the same here.
initializeI18n(() => {});

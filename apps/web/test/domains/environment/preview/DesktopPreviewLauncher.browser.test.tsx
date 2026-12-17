import { expect, it, vi } from "vite-plus/test";
import { expectServerLaunch, openPreview, preview } from "./previewLauncherFixture";
import { render } from "../../../render";

// env captures the preload bridge at import time. Keep the stub out of the render.
await vi.hoisted(async () => {
  vi.stubGlobal("desktopBridge", {});
  try {
    await import("~/env");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens a server stream from the Electron launcher", expectServerLaunch);

it("restores a desktop slot without offering stream selection or reopening the URL", async () => {
  openPreview.mockClear();
  await using screen = await render(preview("desktop"));
  expect(document.querySelector("[data-browser-surface-slot]")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Select element or region" }).query()).toBeNull();
  expect(openPreview).not.toHaveBeenCalled();
});

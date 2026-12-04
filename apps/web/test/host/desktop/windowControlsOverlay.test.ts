import { afterEach, expect, it, vi } from "vite-plus/test";

import { syncDocumentWindowControlsOverlayClass } from "~/host/desktop/windowControlsOverlay";

function stubWindowControls(overlay?: EventTarget) {
  const classes = new Set<string>();
  const properties = new Map<string, string>();
  const viewport = Object.assign(new EventTarget(), { innerWidth: 800 });
  vi.stubGlobal("window", viewport);
  vi.stubGlobal("navigator", { windowControlsOverlay: overlay });
  vi.stubGlobal("document", {
    documentElement: {
      classList: {
        toggle: (name: string, enabled: boolean) =>
          enabled ? classes.add(name) : classes.delete(name),
        remove: (name: string) => classes.delete(name),
      },
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    },
  });
  return { classes, properties, viewport };
}

afterEach(() => vi.unstubAllGlobals());

it("reserves native controls on either physical side and follows viewport resize", () => {
  const overlay = Object.assign(new EventTarget(), {
    visible: true,
    getTitlebarAreaRect: vi.fn(() => ({ x: 0, y: 0, width: 661.5, height: 40 })),
  });
  const { classes, properties, viewport } = stubWindowControls(overlay);
  const stop = syncDocumentWindowControlsOverlayClass();
  try {
    expect(classes.has("wco")).toBe(true);
    expect(Object.fromEntries(properties)).toEqual({
      "--desktop-window-controls-inset": "0px",
      "--desktop-window-controls-trailing-inset": "138.5px",
      "--native-titlebar-height": "40px",
    });

    overlay.getTitlebarAreaRect.mockReturnValue({ x: 124, y: 1, width: 676, height: 29 });
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(Object.fromEntries(properties)).toEqual({
      "--desktop-window-controls-inset": "124px",
      "--desktop-window-controls-trailing-inset": "0px",
      "--native-titlebar-height": "30px",
    });

    viewport.innerWidth = 720;
    overlay.getTitlebarAreaRect.mockReturnValue({ x: 0, y: 0, width: 625, height: 28 });
    viewport.dispatchEvent(new Event("resize"));
    expect(Object.fromEntries(properties)).toEqual({
      "--desktop-window-controls-inset": "0px",
      "--desktop-window-controls-trailing-inset": "95px",
      "--native-titlebar-height": "28px",
    });
  } finally {
    stop();
  }

  expect(classes.has("wco")).toBe(false);
  expect(properties.size).toBe(0);
  overlay.dispatchEvent(new Event("geometrychange"));
  viewport.dispatchEvent(new Event("resize"));
  expect(overlay.getTitlebarAreaRect).toHaveBeenCalledTimes(3);
});

it("leaves CSS geometry available during an empty rectangle and clears it when hidden", () => {
  const overlay = Object.assign(new EventTarget(), {
    visible: false,
    getTitlebarAreaRect: vi.fn(() => ({ x: 0, y: 0, width: 664, height: 40 })),
  });
  const { classes, properties } = stubWindowControls(overlay);
  const stop = syncDocumentWindowControlsOverlayClass();
  try {
    expect(classes.has("wco")).toBe(false);
    expect(overlay.getTitlebarAreaRect).not.toHaveBeenCalled();
    expect(properties.size).toBe(0);

    overlay.visible = true;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(properties.get("--desktop-window-controls-trailing-inset")).toBe("136px");

    overlay.getTitlebarAreaRect.mockReturnValue({ x: 0, y: 0, width: 0, height: 0 });
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(classes.has("wco")).toBe(true);
    expect(properties.size).toBe(0);

    overlay.visible = false;
    overlay.dispatchEvent(new Event("geometrychange"));
    expect(classes.has("wco")).toBe(false);
    expect(properties.size).toBe(0);
  } finally {
    stop();
  }
});

it("leaves titlebar geometry untouched when the overlay API is absent", () => {
  const { classes, properties, viewport } = stubWindowControls();
  properties.set("--macos-window-controls-inset", "90px");
  const stop = syncDocumentWindowControlsOverlayClass();
  viewport.dispatchEvent(new Event("resize"));
  stop();
  expect(classes.has("wco")).toBe(false);
  expect(Object.fromEntries(properties)).toEqual({ "--macos-window-controls-inset": "90px" });
});

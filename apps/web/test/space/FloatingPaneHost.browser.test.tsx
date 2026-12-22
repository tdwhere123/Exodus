import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../render";
import { FloatingPaneHost } from "~/space/FloatingPaneHost";
import type { FloatingPane } from "~/space/spaceLayout";
import "~/space/space.css";

const pane: FloatingPane = {
  paneId: "float-1",
  viewGroup: { views: [], activeKey: null },
  bounds: { x: 1400, y: 900, width: 480, height: 360 },
  zIndex: 1,
  pinned: false,
  minimized: false,
};

describe("FloatingPaneHost", () => {
  it("discards a cancelled resize and commits only the captured pointer on release", async () => {
    const onBounds = vi.fn();
    const container = document.createElement("div");
    container.setAttribute("data-exodus-shell", "");
    container.style.cssText = "position:relative;width:800px;height:600px";
    const bounds = { x: 50, y: 50, width: 320, height: 240 };
    await using screen = await render(
      <FloatingPaneHost
        panes={[{ ...pane, bounds }]}
        chrome={new Map()}
        bindOutlet={() => {}}
        onFocus={() => {}}
        onBounds={onBounds}
        onMinimize={() => {}}
        onDock={() => {}}
        onClose={() => {}}
        onPin={() => {}}
      />,
      { container, router: false },
    );
    const handle = screen.container.querySelector<HTMLElement>('[data-ex-floating-handle="e"]')!;
    const width = () => handle.closest<HTMLElement>("[data-ex-floating-pane]")!.style.width;
    handle.setPointerCapture = vi.fn();
    const pointer = (type: string, clientX: number, pointerId = 5) =>
      handle.dispatchEvent(
        new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId, clientX }),
      );
    for (const cancel of ["pointercancel", "lostpointercapture"]) {
      pointer("pointerdown", 370);
      pointer("pointermove", 405);
      await expect.poll(width).toBe("355px");
      pointer("pointerup", 480, 6);
      pointer(cancel, 420);
      await expect.poll(width).toBe("320px");
      expect(onBounds).not.toHaveBeenCalled();
    }
    pointer("pointerdown", 370);
    pointer("pointerup", 420);
    expect(onBounds).toHaveBeenCalledExactlyOnceWith(pane.paneId, { ...bounds, width: 370 });
  });

  it("clamps a restored lower-right pane to the window without saving the layout", async () => {
    const onBounds = vi.fn();
    const container = document.createElement("div");
    container.setAttribute("data-exodus-shell", "");
    container.style.position = "relative";
    container.style.width = "360px";
    container.style.height = "280px";
    await using screen = await render(
      <FloatingPaneHost
        panes={[pane]}
        chrome={new Map([[pane.paneId, { paneId: pane.paneId, title: "Fork", header: null }]])}
        bindOutlet={() => {}}
        onFocus={() => {}}
        onBounds={onBounds}
        onMinimize={() => {}}
        onDock={() => {}}
        onClose={() => {}}
        onPin={() => {}}
      />,
      { container, router: false },
    );

    const paneEl = () => screen.container.querySelector("[data-ex-floating-pane]") as HTMLElement;
    const dock = () => screen.container.querySelector('[aria-label="Dock back"]') as HTMLElement;
    await expect.poll(() => paneEl()?.style.transform).toBe("translate3d(0px, 0px, 0px)");
    const shell = screen.container.getBoundingClientRect();
    const title = dock().getBoundingClientRect();
    expect(title.width).toBeGreaterThan(0);
    expect(title.top).toBeGreaterThanOrEqual(shell.top - 1);
    expect(title.right).toBeLessThanOrEqual(shell.right + 1);
    expect(title.bottom).toBeLessThanOrEqual(shell.bottom + 1);
    expect(onBounds).not.toHaveBeenCalled();

    screen.container.style.width = "2000px";
    screen.container.style.height = "1400px";
    await expect.poll(() => paneEl().style.transform).toBe("translate3d(1400px, 900px, 0px)");
    expect(paneEl().style.width).toBe("480px");
    expect(onBounds).not.toHaveBeenCalled();

    screen.container.style.width = "360px";
    screen.container.style.height = "280px";
    await expect.poll(() => paneEl().style.transform).toBe("translate3d(0px, 0px, 0px)");
    const shrunk = screen.container.getBoundingClientRect();
    const titleAgain = dock().getBoundingClientRect();
    expect(titleAgain.top).toBeGreaterThanOrEqual(shrunk.top - 1);
    expect(titleAgain.right).toBeLessThanOrEqual(shrunk.right + 1);
    expect(onBounds).not.toHaveBeenCalled();
  });
});

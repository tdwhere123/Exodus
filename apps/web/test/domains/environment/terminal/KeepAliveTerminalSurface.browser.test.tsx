import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../render";
import { ExodusShell } from "~/shell/ExodusShell";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import type { GhosttyTerminalSurface } from "~/domains/environment/terminal/ghostty/surface";
import { TerminalWindow } from "~/ui/icons";
import { KeepAliveTerminalSurface } from "~/domains/environment/terminal/KeepAliveTerminalSurface";

it("moves live Ghostty between the dock and sheet with its session and canvas intact", async () => {
  await page.viewport(1280, 800);
  let terminal: GhosttyTerminalSurface | undefined;
  const sendInput = vi.fn();
  const disconnect = vi.fn();
  const subscribe = vi.fn((surface: GhosttyTerminalSurface) => {
    terminal = surface;
    surface.write("before movement\r\n");
  });
  function TerminalView({ resource, visible }: ViewProps<"terminal">) {
    return (
      <KeepAliveTerminalSurface
        resource={resource}
        visible={visible}
        readOnly={false}
        fontFamily="monospace"
        fontSize={14}
        getTheme={() => ({
          foreground: { r: 220, g: 220, b: 220 },
          background: { r: 34, g: 34, b: 34 },
          cursor: { r: 220, g: 220, b: 220 },
        })}
        connect={() => ({
          options: {
            onData: sendInput,
            onBinary: () => {},
            onReply: () => {},
            onResize: () => {},
            onSelectionChange: () => {},
            beforeKey: () => true,
            onLinkActivate: () => {},
          },
          attach(surface, onDispose) {
            subscribe(surface);
            onDispose(disconnect);
          },
        })}
      />
    );
  }

  const store = createSpaceStore({
    storage: null,
    viewManifests: [
      defineViewManifest({
        kind: "terminal",
        domain: "environment",
        title: () => "Terminal",
        icon: TerminalWindow,
        containers: ["resources", "sheet"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: TerminalView }),
        defaultEnabled: true,
        disableable: false,
      }),
    ],
  });
  try {
    store.openResourceInTemporaryLayer({ kind: "terminal", terminalId: "keep-alive" });
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;inset:0";
    await using screen = await render(<ExodusShell store={store} />, { container });
    await expect.poll(() => terminal).toBeDefined();
    const surface = terminal!;
    const { canvas, input } = surface;
    expect(canvas.closest('[data-ex-outlet="resources"]')).not.toBeNull();

    await page.viewport(580, 800);
    await expect.poll(() => canvas.closest("[data-ex-sheet-panel]")).not.toBeNull();
    expect(screen.container.querySelector("[data-terminal-surface] canvas")).toBe(canvas);
    expect(terminal).toBe(surface);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();

    await act(() => surface.write("after movement\r\n"));
    surface.selectAll();
    expect(surface.getSelection()).toContain("before movement");
    expect(surface.getSelection()).toContain("after movement");
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true }));
    expect(sendInput).toHaveBeenCalledWith("a");
  } finally {
    store.dispose();
  }
  expect(disconnect).toHaveBeenCalledTimes(1);
});

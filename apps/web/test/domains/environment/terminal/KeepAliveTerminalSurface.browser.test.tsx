import { useEffect, useState } from "react";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@exodus/shared/keybindings";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../render";
import { ExodusShell } from "~/shell/ExodusShell";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import type { TerminalSurface } from "~/domains/environment/terminal/terminalSurface";
import { TerminalWindow } from "~/ui/icons";
import { KeepAliveTerminalSurface } from "~/domains/environment/terminal/KeepAliveTerminalSurface";
import { ConnectedTerminalWorkspace } from "~/domains/environment/terminal/TerminalResourceView";

it("splits a lone shell with the menu and keyboard and routes input to each surface independently", async () => {
  await page.viewport(1600, 850);
  const inputs = new Map<string, HTMLElement>();
  const send = vi.fn();
  const terminate = vi.fn();
  function Shell({ resource, visible }: ViewProps<"terminal">) {
    const id = resource.terminalId;
    return (
      <ConnectedTerminalWorkspace
        resource={resource}
        visible={visible}
        label={id}
        status="live"
        fontFamily="monospace"
        fontSize={12}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onTerminate={terminate}
        connect={() => ({
          options: {
            onData: (data) => send(id, data),
            onBinary: vi.fn(),
            onReply: vi.fn(),
            onResize: vi.fn(),
            onSelectionChange: vi.fn(),
            beforeKey: () => true,
            onLinkActivate: vi.fn(),
          },
          attach(surface, onDispose) {
            inputs.set(id, surface.input);
            onDispose(() => {
              inputs.delete(id);
            });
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
        title: (r) => r.terminalId,
        icon: TerminalWindow,
        containers: ["resources", "sheet"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: Shell }),
        defaultEnabled: true,
        disableable: false,
      }),
    ],
  });
  try {
    store.addViewToResources({ kind: "terminal", terminalId: "term-1" });
    store.setResourcesCollapsed(false);
    store.commitResourcesWidth(store.getSnapshot().revision, 820);
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;inset:0";
    await using screen = await render(<ExodusShell store={store} />, { container });
    await expect.poll(() => inputs.size).toBe(1);
    const first = inputs.get("term-1")!;
    await screen.getByRole("region", { name: /term-1/ }).click({ button: "right" });
    await screen.getByRole("menuitem", { name: "Split right" }).click();
    await expect.poll(() => inputs.size).toBe(2);
    const second = [...inputs.keys()][1]!;
    expect(second).toMatch(/^term-2-/);
    inputs.get(second)!.focus();
    await userEvent.keyboard("b");
    first.focus();
    await userEvent.keyboard("a");
    expect(send.mock.calls).toEqual([
      [second, "b"],
      ["term-1", "a"],
    ]);
    await userEvent.keyboard("{Control>}{Shift>}d{/Shift}{/Control}");
    await expect.poll(() => inputs.size).toBe(3);
    expect(inputs.get("term-1")).toBe(first);
    expect(send).toHaveBeenCalledTimes(2);
    await act(() =>
      store.closeView(
        "resources",
        resourceRefIdentityKey({ kind: "terminal", terminalId: second }),
        2,
      ),
    );
    await expect.poll(() => inputs.has(second)).toBe(false);
    expect(inputs.get("term-1")).toBe(first);
    expect(terminate).not.toHaveBeenCalled();
  } finally {
    store.dispose();
  }
});

it("moves live terminal surface between the dock and sheet with session, IME, shortcuts, selection, and WebGL fallback intact", async () => {
  await page.viewport(1280, 800);
  let terminal: TerminalSurface | undefined;
  let setReadOnlyProp: ((next: boolean) => void) | undefined;
  const sendInput = vi.fn();
  const clearShortcut = vi.fn();
  const disconnect = vi.fn();
  const subscribe = vi.fn((surface: TerminalSurface) => {
    terminal = surface;
    surface.write("before movement\r\n");
  });
  function TerminalView({ resource, visible }: ViewProps<"terminal">) {
    const [readOnly, setReadOnly] = useState(false);
    useEffect(() => {
      setReadOnlyProp = setReadOnly;
      return () => {
        setReadOnlyProp = undefined;
      };
    }, []);
    return (
      <KeepAliveTerminalSurface
        resource={resource}
        visible={visible}
        readOnly={readOnly}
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
            beforeKey: (event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
                event.preventDefault();
                clearShortcut();
                return false;
              }
              return true;
            },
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
    await expect.poll(() => terminal?.element ?? null).not.toBeNull();
    const surface = terminal!;
    const element = surface.element!;
    const { input } = surface;
    expect(input.getAttribute("data-workspace-focus-default")).toBe("");
    expect(element.closest('[data-ex-outlet="resources"]')).not.toBeNull();

    await page.viewport(580, 800);
    await expect.poll(() => element.closest("[data-ex-keepalive-parking]")).not.toBeNull();
    await act(() => store.setResourcesCollapsed(false));
    await expect.poll(() => element.closest("[data-ex-sheet-panel]")).not.toBeNull();
    expect(screen.container.querySelector("[data-terminal-surface] .xterm")).toBe(element);
    expect(terminal).toBe(surface);
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();

    // Verify buffer selection across movement and WebGL context-loss fallback without losing contents.
    await act(
      () =>
        new Promise<void>((resolve) => {
          surface.write("after movement\r\n", resolve);
        }),
    );
    await expect.poll(() => surface.canvas).not.toBeNull();
    surface.simulateWebglContextLossForTest();
    expect(surface.canvas).toBeNull();
    surface.fit();
    expect(surface.isAtBottom()).toBe(true);
    surface.scrollToBottom();
    surface.selectAll();
    expect(surface.getSelectionCellCount()).toBeGreaterThan(0);
    expect(surface.getSelection()).toContain("before movement");
    expect(surface.getSelection()).toContain("after movement");
    surface.clearSelection({ source: "user" });
    expect(surface.hasSelection()).toBe(false);

    // Live keyboard input, Cmd/Ctrl+K beforeKey interception, and native CJK IME composition.
    input.focus();
    await expect.poll(() => document.activeElement).toBe(input);
    await userEvent.keyboard("a");
    await expect.poll(() => sendInput).toHaveBeenCalledWith("a");

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(clearShortcut).toHaveBeenCalledTimes(1);

    const session = cdp();
    await session.send("Input.imeSetComposition", {
      text: "你好",
      selectionStart: 2,
      selectionEnd: 2,
    });
    await expect
      .poll(() => element.querySelector(".composition-view")?.textContent ?? "")
      .toContain("你好");
    await session.send("Input.insertText", { text: "你好" });
    await expect.poll(() => sendInput).toHaveBeenCalledWith("你好");

    // Read-only mode blocks new PTY input while preserving existing surface.
    sendInput.mockClear();
    await act(() => setReadOnlyProp?.(true));
    await expect.poll(() => input.readOnly).toBe(true);
    await userEvent.keyboard("z");
    expect(sendInput).not.toHaveBeenCalled();
  } finally {
    store.dispose();
  }
  expect(disconnect).toHaveBeenCalledTimes(1);
});

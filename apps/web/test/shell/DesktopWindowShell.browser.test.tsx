import { expect, it, vi } from "vite-plus/test";

import { DesktopWindowShell, useDesktopWindowSession } from "~/shell/DesktopWindowShell";
import { openWorkspaceResource } from "~/shell/workspace/workspaceViewPool";
import { defaultSpaceStore } from "~/space/spaceStore";
import { render } from "../render";

const overlayCallbacks = vi.hoisted(() => ({
  onSendAccepted: undefined as (() => void) | undefined,
}));

vi.mock("~/domains/interaction/composer/ExodusComposer", () => ({
  FloatingComposerOverlay: (props: { readonly onSendAccepted?: () => void }) => {
    overlayCallbacks.onSendAccepted = props.onSendAccepted;
    return null;
  },
}));
vi.mock("~/space/KeepAliveViewHost", () => ({ ViewSlotContent: () => <div>Single resource</div> }));
vi.mock("~/environments/environments", () => ({ usePrimaryEnvironmentId: () => null }));
vi.mock("~/shell/workspace/workspaceViewPool", () => ({ openWorkspaceResource: vi.fn() }));

function MainWindow() {
  useDesktopWindowSession(null);
  return null;
}

it("acknowledges only a supported resource accepted by the receiving workspace", async () => {
  let receive!: (action: string) => void;
  const command = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopShell", { command });
  vi.stubGlobal("desktopBridge", {
    onMenuAction: (onAction: typeof receive) => {
      receive = onAction;
      return () => {};
    },
  });
  try {
    await using _screen = await render(<MainWindow />, { router: false });
    expect(command).toHaveBeenCalledWith({ action: "merge-ready" });
    const resource = { kind: "terminal", terminalId: "term" } as const;
    const deliver = (value: unknown) =>
      receive(`merge-resource:${encodeURIComponent(JSON.stringify(value))}`);
    deliver({ kind: "device", hostId: "local", deviceId: "phone" });
    expect(openWorkspaceResource).not.toHaveBeenCalled();
    vi.mocked(openWorkspaceResource).mockReturnValueOnce(false).mockReturnValueOnce(true);
    deliver(resource);
    expect(command).toHaveBeenCalledTimes(1);
    deliver(resource);
    expect(openWorkspaceResource).toHaveBeenCalledWith(defaultSpaceStore, resource, false);
    expect(command).toHaveBeenCalledWith({
      action: "merge-accepted",
      resource: JSON.stringify(resource),
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["popout", "quick-composer"] as const)(
  "keeps Linux %s window controls in sync with native maximize and restore",
  async (kind) => {
    const query = Promise.withResolvers<boolean>();
    const listeners = new Set<(maximized: boolean) => void>();
    const command = vi.fn((action: string) =>
      action === "query" ? query.promise : Promise.resolve(true),
    );
    const shellCommand = vi.fn().mockResolvedValue(false);
    vi.stubGlobal("desktopShell", { command: shellCommand });
    vi.stubGlobal("desktopBridge", {
      getClientPlatform: () => "linux",
      windowCommand: command,
      onWindowMaximizedStateChange: (listener: (maximized: boolean) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const publish = (state: boolean) => {
      for (const listener of listeners) listener(state);
    };
    try {
      {
        await using screen = await render(
          <DesktopWindowShell
            mode={kind === "popout" ? { kind, resource: { kind: "contacts" } } : { kind }}
          />,
        );
        const toggle = screen.getByRole("button", { name: "Maximize window" });
        const restore = screen.getByRole("button", { name: "Restore window" });
        await expect.element(toggle).toBeVisible();

        publish(true);
        query.resolve(false);
        await expect.element(restore, { timeout: 1000 }).toBeVisible();
        expect(command).toHaveBeenCalledWith("query");
        await restore.click();
        expect(command).toHaveBeenCalledWith("toggleMaximize");
        publish(false);
        await expect.element(toggle).toBeVisible();

        await screen.getByRole("button", { name: "Minimize window" }).click();
        await screen.getByRole("button", { name: "Close window" }).click();
        expect(command).toHaveBeenCalledWith("minimize");
        expect(command).toHaveBeenCalledWith("close");

        const pin = screen.getByRole("button", { name: "Keep on top" });
        if (kind === "quick-composer") {
          await pin.click();
          expect(shellCommand).toHaveBeenCalledWith({ action: "toggleAlwaysOnTop" });
        } else {
          await expect.element(pin).not.toBeInTheDocument();
          await screen.getByRole("button", { name: "Merge into main window" }).click();
          expect(shellCommand).toHaveBeenCalledWith({ action: "merge-popout" });
        }
      }
      expect(listeners.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("hides quick-composer strictly when composerSubmission accepts a send receipt", async () => {
  overlayCallbacks.onSendAccepted = undefined;
  const shellCommand = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("desktopShell", { command: shellCommand });
  vi.stubGlobal("desktopBridge", {
    getClientPlatform: () => "darwin",
    windowCommand: vi.fn().mockResolvedValue(true),
    onWindowMaximizedStateChange: () => () => {},
  });
  try {
    await using _screen = await render(<DesktopWindowShell mode={{ kind: "quick-composer" }} />);
    expect(overlayCallbacks.onSendAccepted).toBeTypeOf("function");
    expect(shellCommand).not.toHaveBeenCalledWith({ action: "hide-quick-composer" });

    const triggerAccepted = () => overlayCallbacks.onSendAccepted?.();
    triggerAccepted();
    expect(shellCommand).toHaveBeenCalledWith({ action: "hide-quick-composer" });
  } finally {
    vi.unstubAllGlobals();
  }
});

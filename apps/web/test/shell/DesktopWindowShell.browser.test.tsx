import { expect, it, vi } from "vite-plus/test";

import { DesktopWindowShell } from "~/shell/DesktopWindowShell";
import { render } from "../render";

vi.mock("~/domains/interaction/composer/ExodusComposer", () => ({
  FloatingComposerOverlay: () => null,
}));
vi.mock("~/space/SpaceWorkspace", () => ({ SpaceWorkspace: () => null }));
vi.mock("~/space/spaceStore", () => ({
  defaultSpaceStore: {
    updateSavedLayout: vi.fn(),
    dispose: vi.fn(),
    registry: { get: vi.fn(), registerAll: vi.fn() },
  },
}));
vi.mock("~/environments/environments", () => ({ usePrimaryEnvironmentId: () => null }));
vi.mock("~/shell/workspace/workspaceViewPool", () => ({ openWorkspaceResource: vi.fn() }));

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

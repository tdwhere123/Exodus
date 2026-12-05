import { expect, it, vi } from "vite-plus/test";

import { render } from "../render";
import { LinuxWindowControls } from "~/shell/LinuxWindowControls";

it("tracks OS maximize and restore even while an older initial query is pending", async () => {
  const listeners = new Set<(maximized: boolean) => void>();
  const initialQuery = Promise.withResolvers<boolean>();
  const command = vi.fn((next: string) =>
    next === "query" ? initialQuery.promise : Promise.resolve(false),
  );
  vi.stubGlobal("desktopBridge", {
    windowCommand: command,
    onWindowMaximizedStateChange: (listener: (maximized: boolean) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const publish = (maximized: boolean) => {
    for (const listener of listeners) listener(maximized);
  };
  try {
    {
      await using screen = await render(<LinuxWindowControls />);
      await expect.poll(() => listeners.size).toBe(1);

      publish(true);
      initialQuery.resolve(false);
      const restore = screen.getByRole("button", { name: "Restore window" });
      await expect.element(restore).toBeVisible();
      await restore.click();
      expect(command).toHaveBeenCalledWith("toggleMaximize");
      await expect.element(restore).toBeVisible();

      publish(false);
      await expect.element(screen.getByRole("button", { name: "Maximize window" })).toBeVisible();
    }
    expect(listeners.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

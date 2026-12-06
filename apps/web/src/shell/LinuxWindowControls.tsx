import { useEffect, useState } from "react";

import { DesktopWindowControls } from "./DesktopWindowControls";

export function linuxDesktopWindow(): boolean {
  return typeof window !== "undefined" && window.desktopBridge?.getClientPlatform() === "linux";
}

export function LinuxWindowControls({
  onToggleAlwaysOnTop,
}: { readonly onToggleAlwaysOnTop?: () => void } = {}) {
  const command = window.desktopBridge?.windowCommand;
  const subscribe = window.desktopBridge?.onWindowMaximizedStateChange;
  const [maximized, setMaximized] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the OS maximized bit the renderer cannot see
  useEffect(() => {
    if (!command) return;
    let cancelled = false;
    let receivedNativeState = false;
    // Subscribe before querying so a stale initial response cannot overwrite a newer OS event.
    const unsubscribe = subscribe?.((next) => {
      receivedNativeState = true;
      if (!cancelled) setMaximized(next);
    });
    void command("query").then(
      (next) => {
        if (!cancelled && !receivedNativeState) setMaximized(next);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [command, subscribe]);

  if (!command) return null;
  const run = (next: "minimize" | "toggleMaximize" | "close") => {
    void command(next).then(
      (maximizedAfterCommand) => {
        // Current hosts publish the real state, including asynchronous window-manager changes.
        if (!subscribe) setMaximized(maximizedAfterCommand);
      },
      () => undefined,
    );
  };

  return (
    <DesktopWindowControls
      maximized={maximized}
      {...(onToggleAlwaysOnTop ? { onToggleAlwaysOnTop } : {})}
      onMinimize={() => run("minimize")}
      onToggleMaximize={() => run("toggleMaximize")}
      onClose={() => run("close")}
    />
  );
}

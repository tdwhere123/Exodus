import { useEffect, useState } from "react";

import { DesktopWindowControls } from "./DesktopWindowControls";

export function linuxDesktopWindow(): boolean {
  return typeof window !== "undefined" && window.desktopBridge?.getClientPlatform() === "linux";
}

export function LinuxWindowControls() {
  const command = window.desktopBridge?.windowCommand;
  const [maximized, setMaximized] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- reads the OS maximized bit the renderer cannot see
  useEffect(() => {
    if (!command) return;
    let cancelled = false;
    void command("query").then((next) => {
      if (!cancelled) setMaximized(next);
    });
    return () => {
      cancelled = true;
    };
  }, [command]);

  if (!command) return null;

  const run = (next: "minimize" | "toggleMaximize" | "close") => {
    void command(next).then(setMaximized);
  };

  return (
    <DesktopWindowControls
      maximized={maximized}
      onMinimize={() => run("minimize")}
      onToggleMaximize={() => run("toggleMaximize")}
      onClose={() => run("close")}
    />
  );
}

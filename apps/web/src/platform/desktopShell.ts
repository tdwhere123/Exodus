interface DesktopShellBridge {
  command(
    command:
      | { readonly action: "open-space"; readonly spaceId: string }
      | { readonly action: "open-popout"; readonly resource: string }
      | { readonly action: "merge-accepted"; readonly resource: string }
      | {
          readonly action:
            | "query"
            | "minimize"
            | "maximize"
            | "restore"
            | "close"
            | "toggleAlwaysOnTop"
            | "merge-popout"
            | "hide-quick-composer"
            | "merge-ready";
        },
  ): Promise<boolean>;
}

export function desktopShell(): DesktopShellBridge | null {
  if (typeof window === "undefined") return null;
  return (window as Window & { desktopShell?: DesktopShellBridge }).desktopShell ?? null;
}

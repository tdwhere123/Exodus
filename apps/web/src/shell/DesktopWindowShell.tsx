import {
  ResourceRef,
  type ResourceRef as ResourceRefValue,
} from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { FloatingComposerOverlay } from "~/domains/interaction/composer/ExodusComposer";
import { SpaceWorkspace } from "~/space/SpaceWorkspace";
import { DEFAULT_COMPOSER_FLOATING_BOUNDS, withComposerSlot } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import "./workspace/shellViewLoaders";
import { openWorkspaceResource } from "./workspace/workspaceViewPool";

import { DesktopWindowControls } from "./DesktopWindowControls";
import { linuxDesktopWindow, LinuxWindowControls } from "./LinuxWindowControls";
import { getPlatformBridge } from "~/platform/platformBridge";

export type DesktopShellMode =
  | { readonly kind: "workspace" }
  | { readonly kind: "space"; readonly spaceId: string }
  | { readonly kind: "popout"; readonly resource: ResourceRefValue }
  | { readonly kind: "quick-composer" };

interface DesktopShellBridge {
  command(command: { readonly action: string; readonly resource?: string }): Promise<boolean>;
}

function desktopShell(): DesktopShellBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as Window & { desktopShell?: DesktopShellBridge }).desktopShell;
  return candidate ?? null;
}

const decodeDesktopResourceRef = Schema.decodeUnknownOption(ResourceRef);

function isDevicePayload(value: unknown): boolean {
  return typeof value === "object" && value !== null && "kind" in value && value.kind === "device";
}

function parseDesktopPopoutResource(raw: string): ResourceRefValue | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isDevicePayload(parsed)) return null;
    const decoded = decodeDesktopResourceRef(parsed);
    if (Option.isNone(decoded) || decoded.value.kind === "device") return null;
    return decoded.value;
  } catch {
    return null;
  }
}

export function readDesktopWindowMode(search = ""): DesktopShellMode {
  const params = new URLSearchParams(search);
  const mode = params.get("windowMode");
  if (mode === "quick-composer") return { kind: "quick-composer" };
  if (mode === "space") {
    const spaceId = params.get("spaceId");
    return spaceId ? { kind: "space", spaceId } : { kind: "workspace" };
  }
  if (mode === "popout") {
    const resource = parseDesktopPopoutResource(params.get("resource") ?? "");
    return resource ? { kind: "popout", resource } : { kind: "workspace" };
  }
  return { kind: "workspace" };
}

function releaseShellSubscriptions(): void {
  defaultSpaceStore.dispose();
}

function revealQuickComposer(): void {
  defaultSpaceStore.updateSavedLayout((layout) =>
    withComposerSlot(layout, {
      mode: "floating",
      floatingBounds: layout.composer.floatingBounds ?? DEFAULT_COMPOSER_FLOATING_BOUNDS,
    }),
  );
}

export function useDesktopWindowSession(spaceId: string | null): void {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opens the space this window was created for
  useEffect(() => {
    if (spaceId === null) return;
    if (spaceId === "new") {
      defaultSpaceStore.createSpace({ name: "", mode: "default", activate: true });
      return;
    }
    defaultSpaceStore.switchSpace(spaceId);
  }, [spaceId]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- drops this window's space subscriptions when it closes
  useEffect(() => {
    if (spaceId === null) return;
    const release = () => releaseShellSubscriptions();
    window.addEventListener("pagehide", release);
    return () => window.removeEventListener("pagehide", release);
  }, [spaceId]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the main process asks this window to show a merged resource
  useEffect(() => {
    const unsubscribe = getPlatformBridge().onMenuAction((action) => {
      const prefix = "merge-resource:";
      if (!action.startsWith(prefix)) return;
      let raw: string;
      try {
        raw = decodeURIComponent(action.slice(prefix.length));
      } catch {
        return;
      }
      const resource = parseDesktopPopoutResource(raw);
      if (resource) openWorkspaceResource(defaultSpaceStore, resource, false);
    });
    return () => unsubscribe?.();
  }, []);
}

function ShellChrome({ pin = false }: { readonly pin?: boolean }) {
  const shell = desktopShell();
  if (!shell || linuxDesktopWindow()) {
    return (
      <LinuxWindowControls
        {...(shell && pin
          ? { onToggleAlwaysOnTop: () => void shell.command({ action: "toggleAlwaysOnTop" }) }
          : {})}
      />
    );
  }
  return (
    <DesktopWindowControls
      onMinimize={() => void shell.command({ action: "minimize" })}
      onToggleMaximize={() => {
        void shell.command({ action: "query" }).then((maximized) => {
          void shell.command({ action: maximized ? "restore" : "maximize" });
        });
      }}
      onClose={() => void shell.command({ action: "close" })}
      {...(pin
        ? { onToggleAlwaysOnTop: () => void shell.command({ action: "toggleAlwaysOnTop" }) }
        : {})}
    />
  );
}

export function DesktopWindowShell({
  mode,
}: {
  readonly mode: Exclude<DesktopShellMode, { kind: "workspace" } | { kind: "space" }>;
}) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- drops this window's subscriptions when it closes
  useEffect(() => {
    const release = () => releaseShellSubscriptions();
    window.addEventListener("pagehide", release);
    return () => window.removeEventListener("pagehide", release);
  }, []);

  if (mode.kind === "quick-composer") return <QuickComposerWindow />;
  return <PopoutWindow resource={mode.resource} />;
}

function QuickComposerWindow() {
  const environmentId = usePrimaryEnvironmentId();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the shared composer only renders its floating surface in this mode
  useEffect(() => {
    revealQuickComposer();
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- hides the quick composer after the shared composer submits
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      const target = event.target;
      if (!(target instanceof HTMLTextAreaElement) || target.value.trim() === "") return;
      const shell = desktopShell();
      if (!shell) return;
      window.setTimeout(() => {
        if (target.value.trim() === "") void shell.command({ action: "hide-quick-composer" });
      }, 0);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div data-ex-window-mode="quick-composer">
      <div data-ex-window-controls-slot="">
        <ShellChrome pin />
      </div>
      <FloatingComposerOverlay environmentId={environmentId} standalone />
    </div>
  );
}

function PopoutWindow({ resource }: { readonly resource: ResourceRefValue }) {
  const gt = useGT();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opens the single popped-out resource in this window's temporary layer
  useEffect(() => {
    openWorkspaceResource(defaultSpaceStore, resource, false);
  }, [resource]);

  return (
    <div data-ex-window-mode="popout">
      <div data-ex-window-controls-slot="">
        <button
          type="button"
          data-ex-button="primary"
          onClick={() => void desktopShell()?.command({ action: "merge-popout" })}
        >
          {gt("Merge into main window")}
        </button>
        <ShellChrome />
      </div>
      <SpaceWorkspace store={defaultSpaceStore} />
    </div>
  );
}

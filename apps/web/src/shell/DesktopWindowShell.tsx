import {
  ResourceRef,
  type ResourceRef as ResourceRefValue,
} from "@exodus/contracts/protocol/resource-ref";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { FloatingComposerOverlay } from "~/domains/interaction/composer/ExodusComposer";
import { ViewSlotContent } from "~/space/KeepAliveViewHost";
import { createViewRef } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import "./workspace/shellViewLoaders";
import { openWorkspaceResource } from "./workspace/workspaceViewPool";

import { DesktopWindowControls } from "./DesktopWindowControls";
import { linuxDesktopWindow, LinuxWindowControls } from "./LinuxWindowControls";
import { getPlatformBridge } from "~/platform/platformBridge";
import { desktopShell } from "~/platform/desktopShell";
import { Button } from "~/ui/primitives/button";

export type DesktopShellMode =
  | { readonly kind: "workspace" }
  | { readonly kind: "space"; readonly spaceId: string }
  | { readonly kind: "popout"; readonly resource: ResourceRefValue }
  | { readonly kind: "quick-composer" };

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

export function useDesktopWindowSession(spaceId: string | null): void {
  const opened = useRef<string | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- opens the space this window was created for
  useEffect(() => {
    if (spaceId === null || opened.current === spaceId) return;
    if (spaceId === "new") {
      opened.current = spaceId;
      defaultSpaceStore.createSpace({ name: "", mode: "default", activate: true });
      return;
    }
    // A new renderer can start before the shared layout has been downloaded.
    const select = () => {
      if (!defaultSpaceStore.getSnapshot().spaces.some((space) => space.id === spaceId)) return;
      opened.current = spaceId;
      unsubscribe();
      defaultSpaceStore.switchSpace(spaceId);
    };
    const unsubscribe = defaultSpaceStore.subscribe(select);
    select();
    return unsubscribe;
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
      if (resource && openWorkspaceResource(defaultSpaceStore, resource, false)) {
        void desktopShell()?.command({ action: "merge-accepted", resource: raw });
      }
    });
    void desktopShell()?.command({ action: "merge-ready" });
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

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the same native window can be shown again after a send
  useEffect(() => {
    const focus = () => {
      document
        .querySelector<HTMLElement>(
          '[data-ex-window-mode="quick-composer"] [data-slot="composer-input"]:enabled',
        )
        ?.focus();
    };
    window.addEventListener("focus", focus);
    focus();
    return () => window.removeEventListener("focus", focus);
  }, []);

  return (
    <div data-ex-window-mode="quick-composer">
      <div data-ex-window-controls-slot="">
        <ShellChrome pin />
      </div>
      <FloatingComposerOverlay
        environmentId={environmentId}
        standalone
        onSendAccepted={() => void desktopShell()?.command({ action: "hide-quick-composer" })}
      />
    </div>
  );
}

function PopoutWindow({ resource }: { readonly resource: ResourceRefValue }) {
  const gt = useGT();
  const snapshot = useSyncExternalStore(defaultSpaceStore.subscribe, defaultSpaceStore.getSnapshot);

  return (
    <div data-ex-window-mode="popout">
      <div data-ex-window-controls-slot="">
        <Button size="sm" onClick={() => void desktopShell()?.command({ action: "merge-popout" })}>
          {gt("Merge into main window")}
        </Button>
        <ShellChrome />
      </div>
      <div data-ex-popout-view="">
        <ViewSlotContent
          registry={defaultSpaceStore.registry}
          viewRef={createViewRef(resource)}
          container="resources"
          visible
          availabilityOverride={snapshot.viewAvailabilityOverrides[resource.kind]}
          onEnableKind={(kind) => defaultSpaceStore.setViewKindEnabled(kind, true)}
        />
      </div>
    </div>
  );
}

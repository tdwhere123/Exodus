import "./shell.css";

import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { createContext, useContext, type ReactNode, type Ref } from "react";
import { CompactNavigation } from "./CompactNavigation";

import { environmentCatalog } from "~/connection/catalog";
import { ExodusWordmark, type ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { ArrowsInSimple, ArrowsOutSimple, SidebarSimple } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";
import { SpaceSwitcher } from "./SpaceSwitcher";

interface ShellTopBarProps {
  readonly floatingDockRef?: Ref<HTMLDivElement>;
  readonly topIslandHostRef?: Ref<HTMLDivElement>;
  readonly hasTopIsland?: boolean;
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
  readonly pendingCount: number;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly overlayMode?: boolean | undefined;
  readonly trailingSlot?: ReactNode | undefined;
  readonly navigationToggleSlot?: ReactNode;
  readonly windowControlsSlot?: ReactNode;
  readonly statusSlot?: ReactNode;
}

export const RevealWorkbench = createContext<(() => void) | null>(null);

export function WorkspaceFullscreenToggle({
  fullscreen,
  onToggle,
}: {
  readonly fullscreen: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = fullscreen ? gt("Exit fullscreen") : gt("Fullscreen");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-ex-topbar-btn=""
            data-ex-fullscreen-toggle=""
            aria-label={label}
            aria-pressed={fullscreen}
            onClick={onToggle}
          >
            {fullscreen ? (
              <ArrowsInSimple size={16} aria-hidden="true" />
            ) : (
              <ArrowsOutSimple size={16} aria-hidden="true" />
            )}
          </button>
        }
      />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function WorkbenchToggle({
  open,
  onToggle,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = gt("Workbench");
  const reveal = useContext(RevealWorkbench);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-ex-topbar-btn=""
            aria-label={label}
            data-ex-workbench-toggle=""
            aria-pressed={open && !reveal}
            onClick={reveal ?? onToggle}
          >
            <SidebarSimple mirrored size={17} aria-hidden="true" />
          </button>
        }
      />
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function ShellTopBar({
  floatingDockRef,
  topIslandHostRef,
  hasTopIsland = false,
  store,
  snapshot,
  pendingCount,
  wordmarkVariant = "l2",
  overlayMode = false,
  trailingSlot,
  navigationToggleSlot,
  windowControlsSlot,
  statusSlot,
}: ShellTopBarProps) {
  const gt = useGT();
  const compactNavigation = useContext(CompactNavigation);
  const expanded = compactNavigation?.open ?? snapshot.effectiveLayout.navigation.expanded;
  const actions = overlayMode ? null : trailingSlot === undefined && pendingCount > 0 ? (
    <button
      type="button"
      data-ex-pending-btn=""
      data-testid="shell-pending-indicator"
      aria-label={gt("{count} pending items", { count: pendingCount })}
      onClick={() => store.openResourceInTemporaryLayer({ kind: "attention" })}
    >
      <span data-ex-pending-dot="" aria-hidden="true" />
      <span data-ex-tabular="">{pendingCount}</span>
    </button>
  ) : (
    trailingSlot
  );

  return (
    <header
      data-ex-shell-topbar=""
      data-overlay-mode={overlayMode ? "" : undefined}
      data-has-top-island={hasTopIsland && !overlayMode ? "true" : undefined}
    >
      <div data-ex-shell-topbar-left="">
        {!overlayMode &&
          (navigationToggleSlot ?? (
            <button
              type="button"
              data-ex-icon-btn=""
              data-ex-navigation-toggle=""
              aria-label={expanded ? gt("Collapse navigation") : gt("Expand navigation")}
              aria-expanded={expanded}
              onClick={compactNavigation?.toggle ?? (() => store.toggleNavigationExpanded())}
            >
              <SidebarSimple size={16} weight="regular" aria-hidden="true" />
            </button>
          ))}
        <span data-ex-wordmark="">
          <ExodusWordmark variant={wordmarkVariant} size="compact" />
        </span>
        {!overlayMode && <SpaceSwitcher store={store} snapshot={snapshot} />}
        {statusSlot}
      </div>

      {topIslandHostRef ? (
        <div
          ref={topIslandHostRef}
          data-ex-topbar-center-slot=""
          hidden={!hasTopIsland || overlayMode}
        />
      ) : null}

      <div data-ex-shell-topbar-right="" data-testid="shell-topbar-right">
        {floatingDockRef && snapshot.effectiveLayout.floating.some((pane) => pane.minimized) && (
          <div ref={floatingDockRef} data-ex-restore-slot="" hidden={overlayMode} />
        )}
        {actions != null && <div data-ex-shell-topbar-actions="">{actions}</div>}
        {windowControlsSlot && <div data-ex-window-controls-slot="">{windowControlsSlot}</div>}
      </div>
    </header>
  );
}

/** Shown in the top bar while the device reports no network; gone once the network is back. */
export function OfflineNotice() {
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  if (networkStatus !== "offline") return null;
  return (
    <span data-ex-offline-notice="" data-testid="shell-offline-notice" role="status">
      <span data-ex-offline-dot="" aria-hidden="true" />
      <T>Offline</T>
    </span>
  );
}

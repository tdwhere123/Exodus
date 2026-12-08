import "./shell.css";

import { useGT } from "gt-react";
import { useContext, type ReactNode, type Ref } from "react";
import { CompactNavigation } from "./CompactNavigation";

import { ExodusWordmark, type ExodusWordmarkVariant } from "~/ui/brand/ExodusWordmark";
import { SidebarSimple } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";
import { SpaceSwitcher } from "./SpaceSwitcher";

export interface ShellTopBarProps {
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
  readonly pendingCount: number;
  readonly onOpenPending?: (() => void) | undefined;
  readonly wordmarkVariant?: ExodusWordmarkVariant | undefined;
  readonly overlayMode?: boolean | undefined;
  readonly trailingSlot?: ReactNode | undefined;
  readonly trailingActionsRef?: Ref<HTMLDivElement> | undefined;
  readonly windowControlsSlot?: ReactNode;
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
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-ex-topbar-btn=""
            aria-label={label}
            aria-pressed={open}
            onClick={onToggle}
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
  store,
  snapshot,
  pendingCount,
  onOpenPending,
  wordmarkVariant = "l2",
  overlayMode = false,
  trailingSlot,
  trailingActionsRef,
  windowControlsSlot,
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
      onClick={onOpenPending}
    >
      <span data-ex-pending-dot="" aria-hidden="true" />
      <span data-ex-tabular="">{pendingCount}</span>
    </button>
  ) : (
    trailingSlot
  );

  return (
    <header data-ex-shell-topbar="" data-overlay-mode={overlayMode ? "" : undefined}>
      <div data-ex-shell-topbar-left="">
        {!overlayMode && (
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
        )}
        <span data-ex-wordmark="">
          <ExodusWordmark variant={wordmarkVariant} size="compact" />
        </span>
        {!overlayMode && <SpaceSwitcher store={store} snapshot={snapshot} />}
      </div>

      <div data-ex-shell-topbar-right="" data-testid="shell-topbar-right">
        {actions != null && (
          <div ref={trailingActionsRef} data-ex-shell-topbar-actions="">
            {actions}
          </div>
        )}
        {windowControlsSlot && <div data-ex-window-controls-slot="">{windowControlsSlot}</div>}
      </div>
    </header>
  );
}

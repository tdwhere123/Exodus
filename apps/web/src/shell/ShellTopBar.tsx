import { useGT } from "gt-react";

import type { SpaceStore, SpaceStoreSnapshot } from "../space/spaceStore";
import { SpaceSwitcher } from "./SpaceSwitcher";

export interface ShellTopBarProps {
  readonly store: SpaceStore;
  readonly snapshot: SpaceStoreSnapshot;
  readonly pendingCount: number;
  readonly onOpenPending?: (() => void) | undefined;
}

export function ShellTopBar({ store, snapshot, pendingCount, onOpenPending }: ShellTopBarProps) {
  const gt = useGT();
  return (
    <header data-ex-shell-topbar="">
      <div data-ex-shell-topbar-left="">
        <span data-ex-wordmark="">Exodus</span>
        <SpaceSwitcher store={store} snapshot={snapshot} />
      </div>

      <div data-ex-shell-topbar-right="" data-testid="shell-topbar-right">
        {pendingCount > 0 ? (
          <button
            type="button"
            data-ex-pending-btn=""
            data-testid="shell-pending-indicator"
            aria-label={gt("{count} pending items", { count: pendingCount })}
            onClick={onOpenPending}
          >
            <span data-ex-pending-dot="" aria-hidden="true" />
            <span>{pendingCount}</span>
          </button>
        ) : null}
      </div>
    </header>
  );
}

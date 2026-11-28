import { useGT } from "gt-react";
import { useState } from "react";

import { Bell, Clock, Gear } from "~/ui/icons";

export type ShellBottomActionId = "background-work" | "activity-feed" | "settings";

export interface ShellBottomClusterProps {
  readonly expanded: boolean;
  readonly onOpenBackgroundWork?: (() => void) | undefined;
  readonly onOpenActivityFeed?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
}

export function ShellBottomCluster({
  expanded,
  onOpenBackgroundWork,
  onOpenActivityFeed,
  onOpenSettings,
}: ShellBottomClusterProps) {
  const gt = useGT();
  const [hoveredId, setHoveredId] = useState<ShellBottomActionId | null>(null);

  const items: readonly {
    readonly id: ShellBottomActionId;
    readonly label: string;
    readonly summary: string;
    readonly icon: typeof Clock;
    readonly onClick: (() => void) | undefined;
  }[] = [
    {
      id: "background-work",
      label: gt("Background work"),
      summary: gt("Inspect delegated tasks and results"),
      icon: Clock,
      onClick: onOpenBackgroundWork,
    },
    {
      id: "activity-feed",
      label: gt("Activity feed"),
      summary: gt("View recent events and observations"),
      icon: Bell,
      onClick: onOpenActivityFeed,
    },
    {
      id: "settings",
      label: gt("Settings"),
      summary: gt("Spaces, components, and preferences"),
      icon: Gear,
      onClick: onOpenSettings,
    },
  ];

  const activeItem = items.find((item) => item.id === hoveredId) ?? null;

  return (
    <div
      data-ex-bottom-cluster=""
      data-expanded={expanded ? "true" : "false"}
      onMouseLeave={() => setHoveredId(null)}
    >
      {items.map((item) => {
        const ItemIcon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            data-ex-cluster-btn=""
            data-testid={`shell-cluster-${item.id}`}
            aria-label={item.label}
            onMouseEnter={() => setHoveredId(item.id)}
            onFocus={() => setHoveredId(item.id)}
            onBlur={() => setHoveredId((current) => (current === item.id ? null : current))}
            onClick={item.onClick}
          >
            <ItemIcon size={15} weight="regular" aria-hidden="true" />
          </button>
        );
      })}

      {activeItem ? (
        // oxlint-disable-next-line shadcn/no-unknown-classes -- glass utility defined in apps/web/src/ui/tokens.css
        <div className="ex-dropdown-glass" data-ex-cluster-popover="" role="status">
          <span data-ex-cluster-popover-title="">{activeItem.label}</span>
          <span data-ex-cluster-popover-summary="">{activeItem.summary}</span>
        </div>
      ) : null}
    </div>
  );
}

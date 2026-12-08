import "./dock.css";

import { type Icon, SplitHorizontal } from "~/ui/icons";
import type { DockPoint, DockZoneKind } from "./dockZones";

export interface DragChipProps {
  readonly title: string;
  readonly icon: Icon;
  readonly pointer: DockPoint;
  readonly targetKind?: DockZoneKind | null;
}

export function DragChip({ title, icon: TabIcon, pointer, targetKind }: DragChipProps) {
  const isSplit =
    targetKind === "resources-split-end" ||
    targetKind === "resources-split-bottom" ||
    (typeof targetKind === "string" && targetKind.startsWith("resources-pane-edge:"));
  const flipX = pointer.x + 232 > window.innerWidth;
  const flipY = pointer.y + 40 > window.innerHeight;
  const x = Math.round(pointer.x + (flipX ? -12 : 12));
  const y = Math.round(pointer.y + (flipY ? -12 : 12));

  return (
    <div
      aria-hidden="true"
      data-dock="drag-chip"
      data-ex-glass="dropdown"
      style={{
        transform: `translate3d(${x}px, ${y}px, 0) translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`,
      }}
    >
      <TabIcon size={14} weight="regular" aria-hidden="true" />
      <span data-dock="drag-chip-label">{title}</span>
      {isSplit ? (
        <SplitHorizontal
          size={12}
          weight="regular"
          aria-hidden="true"
          data-dock="drag-chip-split"
          data-split-orientation={
            targetKind === "resources-split-bottom" ? "vertical" : "horizontal"
          }
        />
      ) : null}
    </div>
  );
}

import "./dock.css";

import { type Icon, SplitHorizontal } from "~/ui/icons";
import { paneEdgeFromZone, type DockPoint, type DockZoneKind, type DockRect } from "./dockZones";

export interface DragChipProps {
  readonly title: string;
  readonly icon: Icon;
  readonly pointer: DockPoint;
  readonly snapped?: DockRect | undefined;
  readonly targetKind?: DockZoneKind | null;
}

export function DragChip({ title, icon: TabIcon, pointer, targetKind, snapped }: DragChipProps) {
  const edge = targetKind && paneEdgeFromZone(targetKind)?.edge;
  const flipX = pointer.x + 232 > window.innerWidth;
  const flipY = pointer.y + 40 > window.innerHeight;
  const x = Math.round(pointer.x + (flipX ? -12 : 12));
  const y = Math.round(pointer.y + (flipY ? -12 : 12));

  return (
    <div
      aria-hidden="true"
      data-dock="drag-chip"
      data-fusing={snapped ? "" : undefined}
      data-ex-glass="dropdown"
      style={
        snapped
          ? {
              width: snapped.width,
              height: snapped.height,
              transform: `translate3d(${snapped.left}px,${snapped.top}px,0)`,
            }
          : {
              transform: `translate3d(${x}px, ${y}px, 0) translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`,
            }
      }
    >
      <TabIcon size={14} weight="regular" aria-hidden="true" />
      <span data-dock="drag-chip-label">{title}</span>
      {edge ? (
        <SplitHorizontal
          size={12}
          weight="regular"
          aria-hidden="true"
          data-dock="drag-chip-split"
          data-split-orientation={edge === "top" || edge === "bottom" ? "vertical" : "horizontal"}
        />
      ) : null}
    </div>
  );
}

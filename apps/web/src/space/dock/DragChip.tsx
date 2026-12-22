import "./dock.css";

import { useLayoutEffect, useRef } from "react";
import { type Icon, SplitHorizontal } from "~/ui/icons";
import { paneEdgeFromZone, type DockPoint, type DockZoneKind, type DockRect } from "./dockZones";
import type { DragFrameUpdate } from "./useDockDrag";

export interface DragChipProps {
  readonly title: string;
  readonly icon: Icon;
  readonly pointer: DockPoint;
  readonly subscribeDragFrame?:
    | ((listener: (frame: DragFrameUpdate) => void) => () => void)
    | undefined;
  readonly snapped?: DockRect | undefined;
  readonly targetKind?: DockZoneKind | null;
}

function pointerTransform(pointer: DockPoint): string {
  const flipX = pointer.x + 232 > window.innerWidth;
  const flipY = pointer.y + 40 > window.innerHeight;
  const x = Math.round(pointer.x + (flipX ? -12 : 12));
  const y = Math.round(pointer.y + (flipY ? -12 : 12));
  return `translate3d(${x}px, ${y}px, 0) translate(${flipX ? "-100%" : "0"}, ${flipY ? "-100%" : "0"})`;
}

export function DragChip({
  title,
  icon: TabIcon,
  pointer,
  subscribeDragFrame,
  targetKind,
  snapped,
}: DragChipProps) {
  const chipRef = useRef<HTMLDivElement>(null);
  const edge = targetKind && paneEdgeFromZone(targetKind)?.edge;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- imperatively tracks pointer/fusion movement without re-rendering the workspace tree
  useLayoutEffect(() => {
    if (!subscribeDragFrame) return;
    return subscribeDragFrame((frame) => {
      const el = chipRef.current;
      if (!el) return;
      if (frame.fusionSource) {
        el.style.width = `${frame.fusionSource.width}px`;
        el.style.height = `${frame.fusionSource.height}px`;
        el.style.transform = `translate3d(${frame.fusionSource.left}px,${frame.fusionSource.top}px,0)`;
      } else {
        el.style.width = "";
        el.style.height = "";
        el.style.transform = pointerTransform(frame.pointer);
      }
    });
  }, [subscribeDragFrame]);

  return (
    <div
      ref={chipRef}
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
              transform: pointerTransform(pointer),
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

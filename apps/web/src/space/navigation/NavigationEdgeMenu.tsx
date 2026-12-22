import { useGT } from "gt-react";
import { type PointerEvent as ReactPointerEvent, useState } from "react";

import { DotsSixVertical } from "~/ui/icons";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import type { DockEdge } from "../spaceLayout";

interface NavigationEdgeGripProps {
  readonly currentEdge: DockEdge;
  readonly variant: "rail" | "island";
  readonly dragging: boolean;
  readonly wasRecentlyDragging?: (() => boolean) | undefined;
  readonly onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onSelectEdge: (edge: DockEdge) => void;
}

const EDGES: readonly DockEdge[] = ["left", "right", "top", "bottom"];

export function NavigationEdgeGrip({
  currentEdge,
  variant,
  dragging,
  wasRecentlyDragging,
  onStartDrag,
  onSelectEdge,
}: NavigationEdgeGripProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);

  const edgeLabels: Readonly<Record<DockEdge, string>> = {
    left: gt("Dock left"),
    right: gt("Dock right"),
    top: gt("Top island"),
    bottom: gt("Bottom island"),
  };

  const label = gt("Drag to move navigation, or click to choose edge");

  return (
    <Menu
      modal={false}
      open={open && !dragging}
      onOpenChange={(nextOpen) => {
        if (nextOpen && (dragging || wasRecentlyDragging?.())) return;
        setOpen(nextOpen);
      }}
    >
      <MenuTrigger
        render={
          <button
            type="button"
            data-ex-nav-drag-handle={variant}
            data-dragging={dragging ? "true" : undefined}
            aria-label={label}
            onPointerDown={(event) => {
              onStartDrag(event);
            }}
          />
        }
      >
        {variant === "rail" ? (
          <span data-ex-nav-drag-pill="" aria-hidden="true" />
        ) : (
          <DotsSixVertical size={14} weight="bold" aria-hidden="true" />
        )}
      </MenuTrigger>
      <MenuPopup
        side={currentEdge === "bottom" ? "top" : "bottom"}
        align={currentEdge === "right" ? "end" : "start"}
        sideOffset={6}
        width="content"
        aria-label={gt("Navigation position")}
      >
        <MenuRadioGroup
          value={currentEdge}
          onValueChange={(next) => {
            if (next === "left" || next === "right" || next === "top" || next === "bottom") {
              setOpen(false);
              onSelectEdge(next);
            }
          }}
        >
          {EDGES.map((edge) => (
            <MenuRadioItem key={edge} value={edge}>
              <span data-ex-nav-edge-item="">
                <span data-ex-nav-edge-glyph={edge} aria-hidden="true" />
                <span>{edgeLabels[edge]}</span>
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

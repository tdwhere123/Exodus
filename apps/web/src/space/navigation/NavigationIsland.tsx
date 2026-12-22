import { T, useGT } from "gt-react";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";

import { CaretDown } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import type { DockEdge } from "../spaceLayout";
import { NavigationEdgeGrip } from "./NavigationEdgeMenu";

export interface NavigationIslandProps {
  readonly open: boolean;
  readonly dragging: boolean;
  readonly hasNavigationView: boolean;
  readonly topHost?: HTMLElement | null | undefined;
  readonly summary?: ReactNode;
  readonly renderFooter?: ((expanded: boolean) => ReactNode) | undefined;
  readonly bindNavigation: (element: HTMLDivElement | null) => void;
  readonly onToggle: () => void;
  readonly onClose: () => void;
  readonly onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly wasRecentlyDragging?: (() => boolean) | undefined;
  readonly onSelectEdge: (edge: DockEdge) => void;
}

export function NavigationIsland({
  open,
  dragging,
  hasNavigationView,
  topHost = null,
  summary,
  renderFooter,
  bindNavigation,
  onToggle,
  onClose,
  onStartDrag,
  wasRecentlyDragging,
  onSelectEdge,
}: NavigationIslandProps) {
  const gt = useGT();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- dismisses the morphed top island on Escape
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest('[role="dialog"], [role="menu"], [role="listbox"]') &&
        !target.closest("[data-ex-nav-island-host]")
      ) {
        return;
      }
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, open]);

  const toggleLabel = open ? gt("Collapse navigation") : gt("Expand navigation");
  const embedded = topHost !== null;

  const islandHost = (
    <div
      data-ex-nav-island-host=""
      data-edge="top"
      data-embedded={embedded ? "true" : undefined}
      data-open={open ? "true" : "false"}
      data-dragging={dragging ? "true" : undefined}
    >
      <div
        data-ex-nav-island-morph=""
        data-open={open ? "true" : "false"}
        data-embedded={embedded ? "true" : undefined}
        role="region"
        aria-label={gt("Navigation")}
      >
        <div
          data-ex-nav-island-bar=""
          onPointerDown={(event) => {
            if (event.target instanceof Element && event.target.closest("button, a, input")) return;
            onStartDrag(event);
          }}
        >
          <NavigationEdgeGrip
            currentEdge="top"
            variant="island"
            dragging={dragging}
            wasRecentlyDragging={wasRecentlyDragging}
            onStartDrag={onStartDrag}
            onSelectEdge={onSelectEdge}
          />
          {summary != null ? <div data-ex-nav-island-summary="">{summary}</div> : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-ex-nav-island-toggle=""
                  aria-expanded={open}
                  aria-label={toggleLabel}
                  onClick={onToggle}
                />
              }
            >
              <CaretDown size={13} weight="bold" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{toggleLabel}</TooltipPopup>
          </Tooltip>
        </div>

        <div
          data-ex-nav-island-sheet=""
          data-edge="top"
          data-open={open ? "true" : "false"}
          inert={!open}
          aria-hidden={!open}
        >
          <div data-ex-nav-island-body="">
            <div data-ex-outlet="navigation" ref={bindNavigation} />
            {!hasNavigationView ? (
              <div data-ex-empty-slot="">
                <T>No navigation view</T>
              </div>
            ) : null}
          </div>
          {renderFooter ? <div data-ex-nav-island-footer="">{renderFooter(true)}</div> : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {open ? <div data-ex-nav-island-scrim="" onClick={onClose} aria-hidden="true" /> : null}
      {topHost ? createPortal(islandHost, topHost) : islandHost}
    </>
  );
}

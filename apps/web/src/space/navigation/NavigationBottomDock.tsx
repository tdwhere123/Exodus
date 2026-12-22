import { T, useGT } from "gt-react";
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect } from "react";

import type { DockEdge } from "../spaceLayout";
import { NavigationEdgeGrip } from "./NavigationEdgeMenu";

export interface NavigationBottomDockProps {
  readonly open: boolean;
  readonly dragging: boolean;
  readonly hasNavigationView: boolean;
  readonly summary?: ReactNode;
  readonly renderFooter?: ((expanded: boolean) => ReactNode) | undefined;
  readonly bindNavigation: (element: HTMLDivElement | null) => void;
  readonly onClose: () => void;
  readonly onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly wasRecentlyDragging?: (() => boolean) | undefined;
  readonly onSelectEdge: (edge: DockEdge) => void;
}

export function NavigationBottomDock({
  open,
  dragging,
  hasNavigationView,
  summary,
  renderFooter,
  bindNavigation,
  onClose,
  onStartDrag,
  wasRecentlyDragging,
  onSelectEdge,
}: NavigationBottomDockProps) {
  const gt = useGT();

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- dismisses the upward dock sheet on Escape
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

  return (
    <>
      {open ? <div data-ex-nav-island-scrim="" onClick={onClose} aria-hidden="true" /> : null}
      <div
        data-ex-nav-island-host=""
        data-edge="bottom"
        data-open={open ? "true" : "false"}
        data-dragging={dragging ? "true" : undefined}
      >
        <div
          data-ex-nav-dock-sheet=""
          data-ex-nav-island-sheet=""
          data-edge="bottom"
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
        </div>

        <div
          data-ex-nav-bottom-dock=""
          role="region"
          aria-label={gt("Navigation")}
          onPointerDown={(event) => {
            if (event.target instanceof Element && event.target.closest("button, a, input")) return;
            onStartDrag(event);
          }}
        >
          <NavigationEdgeGrip
            currentEdge="bottom"
            variant="island"
            dragging={dragging}
            wasRecentlyDragging={wasRecentlyDragging}
            onStartDrag={onStartDrag}
            onSelectEdge={onSelectEdge}
          />
          {summary != null ? <div data-ex-nav-dock-summary="">{summary}</div> : null}
          {renderFooter ? (
            <>
              <span data-ex-nav-dock-sep="" aria-hidden="true" />
              <div data-ex-nav-dock-footer="">{renderFooter(false)}</div>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

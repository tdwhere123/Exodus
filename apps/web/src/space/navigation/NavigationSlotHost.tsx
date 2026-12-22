import { T, useGT } from "gt-react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";

import type { DockEdge } from "../spaceLayout";
import { NavigationBottomDock } from "./NavigationBottomDock";
import { NavigationEdgeGrip } from "./NavigationEdgeMenu";
import { NavigationIsland } from "./NavigationIsland";

export interface NavigationSlotHostProps {
  readonly edge: DockEdge;
  readonly isIslandMode: boolean;
  readonly islandOpen: boolean;
  readonly onToggleIsland: () => void;
  readonly onCloseIsland: () => void;
  readonly topIslandHost?: HTMLElement | null | undefined;
  readonly islandSummary?: ReactNode;
  readonly compactNavigation?:
    | {
        readonly hideRail: boolean;
        readonly open: boolean;
        readonly close: () => void;
      }
    | null
    | undefined;
  readonly expanded: boolean;
  readonly hasNavigationView: boolean;
  readonly dragging: boolean;
  readonly wasRecentlyDragging: () => boolean;
  readonly onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onSelectEdge: (edge: DockEdge) => void;
  readonly bindNavigation: (element: HTMLDivElement | null) => void;
  readonly renderRailFooter?: ((expanded: boolean) => ReactNode) | undefined;
}

export function NavigationSlotHost({
  edge,
  isIslandMode,
  islandOpen,
  onToggleIsland,
  onCloseIsland,
  topIslandHost,
  islandSummary,
  compactNavigation,
  expanded,
  hasNavigationView,
  dragging,
  wasRecentlyDragging,
  onStartDrag,
  onSelectEdge,
  bindNavigation,
  renderRailFooter,
}: NavigationSlotHostProps) {
  const gt = useGT();

  if (isIslandMode && edge === "top") {
    return (
      <NavigationIsland
        open={islandOpen}
        dragging={dragging}
        hasNavigationView={hasNavigationView}
        topHost={topIslandHost}
        summary={islandSummary}
        renderFooter={renderRailFooter}
        bindNavigation={bindNavigation}
        onToggle={onToggleIsland}
        onClose={onCloseIsland}
        onStartDrag={onStartDrag}
        wasRecentlyDragging={wasRecentlyDragging}
        onSelectEdge={onSelectEdge}
      />
    );
  }

  if (isIslandMode && edge === "bottom") {
    return (
      <NavigationBottomDock
        open={islandOpen}
        dragging={dragging}
        hasNavigationView={hasNavigationView}
        summary={islandSummary}
        renderFooter={renderRailFooter}
        bindNavigation={bindNavigation}
        onClose={onCloseIsland}
        onStartDrag={onStartDrag}
        wasRecentlyDragging={wasRecentlyDragging}
        onSelectEdge={onSelectEdge}
      />
    );
  }

  return (
    <>
      {compactNavigation?.open ? (
        <div data-ex-navigation-scrim="" onClick={compactNavigation.close} aria-hidden="true" />
      ) : null}
      <aside
        data-ex-nav-rail=""
        data-ex-navigation-drawer={compactNavigation?.open || undefined}
        inert={compactNavigation?.hideRail === true && !compactNavigation.open}
        data-expanded={expanded ? "true" : "false"}
        aria-label={gt("Navigation")}
      >
        {!compactNavigation ? (
          <div data-ex-nav-drag-bar="">
            <NavigationEdgeGrip
              currentEdge={edge}
              variant="rail"
              dragging={dragging}
              wasRecentlyDragging={wasRecentlyDragging}
              onStartDrag={onStartDrag}
              onSelectEdge={onSelectEdge}
            />
          </div>
        ) : null}
        <div data-ex-nav-rail-body="">
          <div data-ex-outlet="navigation" ref={bindNavigation} />
          {!hasNavigationView ? (
            <div data-ex-empty-slot="">
              <T>No navigation view</T>
            </div>
          ) : null}
        </div>
        {renderRailFooter ? (
          <div data-ex-nav-rail-footer="">{renderRailFooter(expanded)}</div>
        ) : null}
      </aside>
    </>
  );
}

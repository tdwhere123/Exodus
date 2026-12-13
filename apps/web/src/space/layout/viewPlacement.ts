import {
  findViewLocation,
  findViewRefInLayout,
  resourcePanes,
  type SpaceLayout,
  type ViewRef,
} from "../spaceLayout";
import {
  activateViewInLayout,
  focusFloatingPane,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
} from "./resourceTree";

export type PaneDestination =
  | { container: "activity" }
  | { container: "resources"; paneId: string }
  | { container: "resources"; alongsideIdentityKey: string };

/** Explicit destinations move a tab. Opening alongside a sibling reveals an existing tab in place. */
export function openViewInPaneLayout(
  layout: SpaceLayout,
  created: ViewRef,
  target: PaneDestination,
) {
  const key = created.identityKey;
  const existing = findViewLocation(layout, key);
  const view = existing ? (findViewRefInLayout(layout, key) ?? created) : created;
  const retainWidth = (_view: ViewRef, width: number) => width;
  if (target.container === "activity") {
    return existing?.container === "activity"
      ? activateViewInLayout(layout, "activity", key, undefined, retainWidth)
      : placeViewInActivityLayout(layout, view);
  }

  const alongside = "alongsideIdentityKey" in target;
  if (alongside && existing?.container === "floating")
    return focusFloatingPane(layout, existing.paneId);
  if (existing?.container === "resources" && (alongside || existing.paneId === target.paneId)) {
    const visible = layout.resources.collapsed
      ? { ...layout, resources: { ...layout.resources, collapsed: false } }
      : layout;
    return activateViewInLayout(visible, "resources", key, existing.paneIndex, retainWidth);
  }
  const panes = resourcePanes(layout.resources);
  const index = alongside
    ? Math.max(
        0,
        panes.findIndex((p) => p.views.some((v) => v.identityKey === target.alongsideIdentityKey)),
      )
    : panes.findIndex((p) => p.id === target.paneId);
  if (index < 0) return null;
  return placeViewInResourcesLayout(layout, view, index, layout.resources.preferredWidthPx);
}

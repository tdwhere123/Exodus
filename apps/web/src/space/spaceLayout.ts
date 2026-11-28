import {
  ResourceRef,
  type ResourceRef as ResourceRefType,
} from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import * as Schema from "effect/Schema";

import { DEFAULT_RESOURCES_SPLIT_RATIO, RESOURCES_DEFAULT_WIDTH_PX } from "./layout/layoutSizing";

export {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  clampSplitRatio,
  DEFAULT_RESOURCES_SPLIT_RATIO,
  MIN_DOCKED_WORKSPACE_WIDTH_PX,
  PANEL_SEPARATOR_WIDTH_PX,
  RESOURCES_DEFAULT_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  shouldUseSheetPresentation,
} from "./layout/layoutSizing";
export const DEFAULT_SPACE_ID = "default";
export const DEFAULT_RESOURCES_PANE_ID = "pane-0";
export const SECONDARY_RESOURCES_PANE_ID = "pane-1";
const decodeResourceRefSync = Schema.decodeUnknownSync(ResourceRef, { onExcessProperty: "error" });

export interface ScrollAnchor {
  readonly itemId: string;
  readonly offsetPx?: number;
}

export interface ViewRef {
  readonly identityKey: string;
  readonly resource: ResourceRefType;
  readonly scrollAnchor?: ScrollAnchor;
  readonly selectedItemId?: string;
}

export interface ViewGroup {
  readonly views: readonly ViewRef[];
  readonly activeKey: string | null;
}

export interface NavigationSlotLayout {
  readonly expanded: boolean;
  readonly view: ViewRef | null;
}

export interface ActivitySlotLayout {
  readonly anchor: "interaction-target";
  readonly extras: ViewGroup;
}

export interface ResourcesPaneLayout extends ViewGroup {
  readonly id: string;
}

export type ResourcesSplitOrientation = "horizontal" | "vertical";

export type ResourcesPanesTuple =
  | readonly [ResourcesPaneLayout]
  | readonly [ResourcesPaneLayout, ResourcesPaneLayout];

export interface ResourcesSlotLayout {
  readonly panes: ResourcesPanesTuple;
  readonly splitRatio: number;
  readonly splitOrientation?: ResourcesSplitOrientation;
  readonly collapsed: boolean;
  readonly preferredWidthPx: number;
}

export interface SpaceLayout {
  readonly version: 2;
  readonly navigation: NavigationSlotLayout;
  readonly activity: ActivitySlotLayout;
  readonly resources: ResourcesSlotLayout;
}

export type ResourcePresentation = "dock" | "sheet" | "focus";
export type ContainerKind = "navigation" | "activity" | "resources" | "sheet" | "focus" | "overlay";

export interface LayoutFrame {
  readonly revision: number;
  readonly layout: SpaceLayout;
  readonly resourcePresentation: ResourcePresentation;
}

export type LayoutChange =
  | { readonly kind: "user-commit"; readonly revision: number; readonly preferredWidthPx: number }
  | { readonly kind: "split-commit"; readonly revision: number; readonly splitRatio: number }
  | { readonly kind: "resize"; readonly revision: number; readonly active: boolean };

export type LayoutOutletSlot = "navigation" | "activity" | "resources" | "resources-pane-1";
export type LayoutOutletBinder = (slot: LayoutOutletSlot, element: HTMLElement | null) => void;

export interface LayoutEngine {
  mount(host: HTMLElement, bindOutlet: LayoutOutletBinder): () => void;
  apply(frame: LayoutFrame): void;
  read(): SpaceLayout;
  onChange(listener: (change: LayoutChange) => void): () => void;
}

export interface SpaceRecord {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly saved: SpaceLayout;
}

export interface PersistedSpacesPayload {
  readonly version: 2;
  readonly activeSpaceId: string;
  readonly spaces: readonly SpaceRecord[];
}

export type SpaceViewLocation =
  | { readonly container: "navigation" }
  | { readonly container: "activity"; readonly index: number }
  | { readonly container: "resources"; readonly paneIndex: 0 | 1; readonly index: number };

export function createViewRef(
  resource: ResourceRefType,
  options?: Pick<ViewRef, "scrollAnchor" | "selectedItemId">,
): ViewRef {
  const canonical = decodeResourceRefSync(resource);
  const selectedItemId =
    options?.selectedItemId && options.selectedItemId.trim().length > 0
      ? options.selectedItemId.trim()
      : undefined;
  const scrollAnchor =
    options?.scrollAnchor && options.scrollAnchor.itemId.trim().length > 0
      ? {
          itemId: options.scrollAnchor.itemId.trim(),
          ...(options.scrollAnchor.offsetPx !== undefined &&
          Number.isFinite(options.scrollAnchor.offsetPx)
            ? { offsetPx: Math.max(0, options.scrollAnchor.offsetPx) }
            : {}),
        }
      : undefined;
  return {
    identityKey: resourceRefIdentityKey(canonical),
    resource: canonical,
    ...(scrollAnchor ? { scrollAnchor } : {}),
    ...(selectedItemId ? { selectedItemId } : {}),
  };
}

function createEmptyResourcesPane(id = DEFAULT_RESOURCES_PANE_ID): ResourcesPaneLayout {
  return { id, views: [], activeKey: null };
}

export function createDefaultSpaceLayout(): SpaceLayout {
  return {
    version: 2,
    navigation: { expanded: true, view: createViewRef({ kind: "contacts" }) },
    activity: { anchor: "interaction-target", extras: { views: [], activeKey: null } },
    resources: {
      panes: [createEmptyResourcesPane()],
      splitRatio: DEFAULT_RESOURCES_SPLIT_RATIO,
      collapsed: true,
      preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
    },
  };
}

export function createBlankSpaceLayout(): SpaceLayout {
  return createDefaultSpaceLayout();
}

export function normalizeResourcesPanes(
  panes: readonly ResourcesPaneLayout[],
): ResourcesPanesTuple {
  if (panes.length === 0) return [createEmptyResourcesPane()];
  const first = panes[0]!;
  if (panes.length === 1) return [first];
  const second = panes[1]!;
  if (second.views.length === 0) return [first];
  if (first.views.length === 0) return [{ ...second, id: DEFAULT_RESOURCES_PANE_ID }];
  return [first, second];
}

export function countResourceViews(panes: readonly ResourcesPaneLayout[]): number {
  let total = 0;
  for (const pane of panes) total += pane.views.length;
  return total;
}

function stripViewFromResourcesPanes(
  panes: readonly ResourcesPaneLayout[],
  identityKey: string,
): ResourcesPaneLayout[] {
  return panes.map((pane) => {
    const next = removeViewFromGroup(pane, identityKey);
    return next === pane ? pane : { ...pane, ...next };
  });
}

export function collectResourcesViews(resources: ResourcesSlotLayout): readonly ViewRef[] {
  if (resources.panes.length === 1) return resources.panes[0].views;
  return [...resources.panes[0].views, ...resources.panes[1].views];
}

export function getActiveResourceView(
  resources: ResourcesSlotLayout,
  paneIndex?: 0 | 1,
): ViewRef | null {
  if (paneIndex !== undefined) {
    const pane = resources.panes[paneIndex];
    if (!pane) return null;
    return pane.views.find((view) => view.identityKey === pane.activeKey) ?? pane.views[0] ?? null;
  }
  for (const pane of resources.panes) {
    const active = pane.views.find((view) => view.identityKey === pane.activeKey) ?? pane.views[0];
    if (active) return active;
  }
  return null;
}

export function findViewLocation(
  layout: SpaceLayout,
  identityKey: string,
): SpaceViewLocation | null {
  if (layout.navigation.view?.identityKey === identityKey) return { container: "navigation" };
  const activityIndex = layout.activity.extras.views.findIndex(
    (view) => view.identityKey === identityKey,
  );
  if (activityIndex !== -1) return { container: "activity", index: activityIndex };
  for (let paneIndex = 0; paneIndex < layout.resources.panes.length; paneIndex += 1) {
    const index = layout.resources.panes[paneIndex]!.views.findIndex(
      (view) => view.identityKey === identityKey,
    );
    if (index !== -1) return { container: "resources", paneIndex: paneIndex as 0 | 1, index };
  }
  return null;
}

export function findViewRefInLayout(layout: SpaceLayout, identityKey: string): ViewRef | null {
  const location = findViewLocation(layout, identityKey);
  switch (location?.container) {
    case "navigation":
      return layout.navigation.view;
    case "activity":
      return layout.activity.extras.views[location.index] ?? null;
    case "resources":
      return layout.resources.panes[location.paneIndex]?.views[location.index] ?? null;
    default:
      return null;
  }
}

function upsertViewInGroup(
  group: ViewGroup,
  view: ViewRef,
  options?: { readonly activate?: boolean; readonly insertIndex?: number },
): ViewGroup {
  const existingIndex = group.views.findIndex((entry) => entry.identityKey === view.identityKey);
  const views =
    existingIndex === -1
      ? (() => {
          const targetIndex =
            options?.insertIndex !== undefined
              ? Math.max(0, Math.min(group.views.length, options.insertIndex))
              : group.views.length;
          return [...group.views.slice(0, targetIndex), view, ...group.views.slice(targetIndex)];
        })()
      : group.views.map((entry, index) => (index === existingIndex ? view : entry));
  const activate = options?.activate ?? true;
  const activeKey = activate
    ? view.identityKey
    : group.activeKey && views.some((entry) => entry.identityKey === group.activeKey)
      ? group.activeKey
      : (views[0]?.identityKey ?? null);
  return { views, activeKey };
}

function removeViewFromGroup(
  group: ViewGroup,
  identityKey: string,
  options?: { readonly preserveNullActiveKey?: boolean },
): ViewGroup {
  const index = group.views.findIndex((entry) => entry.identityKey === identityKey);
  if (index === -1) return group;
  const views = group.views.filter((entry) => entry.identityKey !== identityKey);
  if (views.length === 0) return { views: [], activeKey: null };
  if (group.activeKey !== identityKey) {
    if (group.activeKey === null && options?.preserveNullActiveKey)
      return { views, activeKey: null };
    const activeKey =
      group.activeKey && views.some((entry) => entry.identityKey === group.activeKey)
        ? group.activeKey
        : options?.preserveNullActiveKey
          ? null
          : (views[0]?.identityKey ?? null);
    return { views, activeKey };
  }
  const fallbackIndex = Math.min(index, views.length - 1);
  return { views, activeKey: views[fallbackIndex]?.identityKey ?? null };
}

function activateViewInGroup(
  group: ViewGroup,
  identityKey: string | null,
  options?: { readonly allowNull?: boolean },
): ViewGroup {
  if (identityKey === null) {
    return options?.allowNull && group.activeKey !== null ? { ...group, activeKey: null } : group;
  }
  if (!group.views.some((entry) => entry.identityKey === identityKey)) return group;
  return group.activeKey === identityKey ? group : { ...group, activeKey: identityKey };
}

export function placeViewInResourcesLayout(
  layout: SpaceLayout,
  view: ViewRef,
  paneIndex: 0 | 1,
  preferredWidthPx: number,
  insertIndex?: number,
): SpaceLayout {
  const { identityKey } = view;
  const navigation =
    layout.navigation.view?.identityKey === identityKey
      ? { ...layout.navigation, view: null }
      : layout.navigation;
  const nextExtras = removeViewFromGroup(layout.activity.extras, identityKey, {
    preserveNullActiveKey: true,
  });
  const nextPanes = stripViewFromResourcesPanes(layout.resources.panes, identityKey);
  if (paneIndex === 1 && nextPanes.length < 2) {
    nextPanes.push(createEmptyResourcesPane(SECONDARY_RESOURCES_PANE_ID));
  }
  const targetPane = nextPanes[paneIndex]!;
  nextPanes[paneIndex] = {
    ...targetPane,
    ...upsertViewInGroup(targetPane, view, insertIndex === undefined ? undefined : { insertIndex }),
  };
  return {
    ...layout,
    navigation,
    activity: { ...layout.activity, extras: nextExtras },
    resources: {
      ...layout.resources,
      panes: normalizeResourcesPanes(nextPanes),
      collapsed: false,
      preferredWidthPx,
    },
  };
}

export function placeViewInActivityLayout(
  layout: SpaceLayout,
  view: ViewRef,
  insertIndex?: number,
): SpaceLayout {
  const strippedPanes = normalizeResourcesPanes(
    stripViewFromResourcesPanes(layout.resources.panes, view.identityKey),
  );
  return {
    ...layout,
    navigation:
      layout.navigation.view?.identityKey === view.identityKey
        ? { ...layout.navigation, view: null }
        : layout.navigation,
    activity: {
      ...layout.activity,
      extras: upsertViewInGroup(
        layout.activity.extras,
        view,
        insertIndex === undefined ? undefined : { insertIndex },
      ),
    },
    resources: {
      ...layout.resources,
      panes: strippedPanes,
      collapsed: countResourceViews(strippedPanes) === 0 ? true : layout.resources.collapsed,
    },
  };
}

export function activateViewInLayout(
  layout: SpaceLayout,
  group: "activity" | "resources",
  identityKey: string | null,
  paneIndex: 0 | 1 | undefined,
  resolveWidth: (view: ViewRef, currentWidthPx: number) => number,
): SpaceLayout {
  if (group === "activity") {
    const nextExtras = activateViewInGroup(layout.activity.extras, identityKey, {
      allowNull: true,
    });
    return nextExtras === layout.activity.extras
      ? layout
      : { ...layout, activity: { ...layout.activity, extras: nextExtras } };
  }
  if (identityKey === null) return layout;
  const targetIndex =
    paneIndex ??
    layout.resources.panes.findIndex((pane) =>
      pane.views.some((view) => view.identityKey === identityKey),
    );
  const targetPane = targetIndex === -1 ? undefined : layout.resources.panes[targetIndex];
  if (!targetPane) return layout;
  const nextPane = activateViewInGroup(targetPane, identityKey);
  const activated = nextPane.views.find((view) => view.identityKey === identityKey);
  const preferredWidthPx = activated
    ? resolveWidth(activated, layout.resources.preferredWidthPx)
    : layout.resources.preferredWidthPx;
  return {
    ...layout,
    resources: {
      ...layout.resources,
      panes: normalizeResourcesPanes(
        layout.resources.panes.map((entry, idx) =>
          idx === targetIndex ? { ...entry, ...nextPane } : entry,
        ),
      ),
      collapsed: false,
      preferredWidthPx,
    },
  };
}

export function closeViewInLayout(
  layout: SpaceLayout,
  group: "activity" | "resources",
  identityKey: string,
  paneIndex?: 0 | 1,
): { readonly layout: SpaceLayout; readonly becameEmpty: boolean } | null {
  if (group === "activity") {
    const remaining = removeViewFromGroup(layout.activity.extras, identityKey, {
      preserveNullActiveKey: true,
    });
    if (remaining === layout.activity.extras) return null;
    return {
      layout: { ...layout, activity: { ...layout.activity, extras: remaining } },
      becameEmpty: remaining.views.length === 0,
    };
  }
  const targetIndex =
    paneIndex ??
    layout.resources.panes.findIndex((pane) =>
      pane.views.some((view) => view.identityKey === identityKey),
    );
  const pane = targetIndex === -1 ? undefined : layout.resources.panes[targetIndex];
  if (!pane) return null;
  const remaining = removeViewFromGroup(pane, identityKey);
  if (remaining === pane) return null;
  const updatedPanes = normalizeResourcesPanes(
    layout.resources.panes.map((entry, idx) =>
      idx === targetIndex ? { ...entry, ...remaining } : entry,
    ),
  );
  const becameEmpty = countResourceViews(updatedPanes) === 0;
  return {
    layout: {
      ...layout,
      resources: {
        ...layout.resources,
        panes: updatedPanes,
        collapsed: becameEmpty || layout.resources.collapsed,
      },
    },
    becameEmpty,
  };
}

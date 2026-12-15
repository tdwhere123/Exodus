import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  ResourceRef,
  type ResourceRef as ResourceRefType,
  type ResourceRefKind,
} from "@exodus/contracts/protocol/resource-ref";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import * as Schema from "effect/Schema";

import { RESOURCES_DEFAULT_WIDTH_PX } from "./layout/layoutSizing";

export {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  clampSplitRatio,
  MIN_DOCKED_WORKSPACE_WIDTH_PX,
  PANEL_GAP_PX,
  PANEL_SEPARATOR_WIDTH_PX,
  RESOURCES_DEFAULT_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  shouldUseSheetPresentation,
} from "./layout/layoutSizing";

export const DEFAULT_SPACE_ID = "default";
export const DEFAULT_RESOURCES_PANE_ID = "pane-0";
export const SECONDARY_RESOURCES_PANE_ID = "pane-1";
export const MAX_RESOURCE_PANES = 6;
export const MAX_FLOATING_PANES = 6;
export const MAX_EXTENSION_SECTIONS = 32;
export const FLOAT_MIN_WIDTH_PX = 240;
export const FLOAT_MIN_HEIGHT_PX = 160;
const FLOAT_EDGE_SNAP_PX = 12;
export const DEFAULT_FLOATING_BOUNDS: FloatingBounds = {
  x: 72,
  y: 64,
  width: 480,
  height: 360,
};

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

export interface NavigationSection {
  readonly id: "neighbors" | "rooms";
  readonly visible: boolean;
  readonly expanded: boolean;
}

export const DEFAULT_NAVIGATION_SECTIONS: readonly NavigationSection[] = [
  { id: "neighbors", visible: true, expanded: true },
  { id: "rooms", visible: true, expanded: true },
];
/** Workspace preferences outlive a provider's registration and contain no executable payload. */
export interface ExtensionNavigationRef {
  readonly environmentId: EnvironmentId;
  readonly extensionId: string;
  readonly sectionId: string;
}

export function sameExtensionSection(
  a: ExtensionNavigationRef,
  b: ExtensionNavigationRef,
): boolean {
  return (
    a.environmentId === b.environmentId &&
    a.extensionId === b.extensionId &&
    a.sectionId === b.sectionId
  );
}

export interface NavigationSlotLayout {
  readonly sections?: readonly NavigationSection[];
  readonly expanded: boolean;
  readonly view: ViewRef | null;
  readonly extensionSections?: readonly ExtensionNavigationRef[];
}

// The three-way merge compares serialized slots. Returning to the original order
// must also restore the representation of layouts saved before section editing.
export function navigationWithSections(
  { expanded, view, extensionSections }: NavigationSlotLayout,
  sections: readonly NavigationSection[],
): NavigationSlotLayout {
  return {
    expanded,
    view,
    ...(sameJson(sections, DEFAULT_NAVIGATION_SECTIONS) ? {} : { sections }),
    ...(extensionSections?.length ? { extensionSections } : {}),
  };
}
export type NavigationChange =
  | {
      readonly id: NavigationSection["id"];
      readonly action: "toggleVisible" | "toggleExpanded" | "up" | "down";
    }
  | { readonly action: "reset" };
export function editLayoutNavigation(layout: SpaceLayout, change: NavigationChange): SpaceLayout {
  const { sections = DEFAULT_NAVIGATION_SECTIONS, ...slot } = layout.navigation;
  if (change.action === "reset")
    return layout.navigation.sections ? { ...layout, navigation: slot } : layout;
  const index = sections.findIndex((s) => s.id === change.id);
  const section = sections[index];
  if (!section) return layout;
  const next = [...sections];
  if (change.action === "up" || change.action === "down") {
    const to = index + (change.action === "up" ? -1 : 1);
    if (!sections[to]) return layout;
    next[index] = sections[to];
    next[to] = section;
  } else {
    const key = change.action === "toggleVisible" ? "visible" : "expanded";
    next[index] = { ...section, [key]: !section[key] };
  }
  return { ...layout, navigation: navigationWithSections(slot, next) };
}

export interface ActivitySlotLayout {
  readonly anchor: "interaction-target";
  readonly extras: ViewGroup;
}

export type ResourcesSplitOrientation = "horizontal" | "vertical";
export type DockEdge = "top" | "right" | "bottom" | "left";

/** Leaf of the resource split tree. A pane is a view group with a stable id. */
export interface PaneNode extends ViewGroup {
  readonly kind: "pane";
  readonly id: string;
}

export interface SplitNode {
  readonly kind: "split";
  readonly id: string;
  readonly orientation: ResourcesSplitOrientation;
  readonly ratio: number;
  readonly first: LayoutNode;
  readonly second: LayoutNode;
}

export type LayoutNode = SplitNode | PaneNode;

export type ResourcesPaneLayout = PaneNode;

export interface FloatingBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FloatingPane {
  readonly paneId: string;
  readonly viewGroup: ViewGroup;
  readonly bounds: FloatingBounds;
  readonly zIndex: number;
  readonly pinned: boolean;
  readonly minimized: boolean;
}

/**
 * Window-local composer chrome. The slot stores mode and position only.
 * Drafts, send recovery, and the explicit target stay on the interaction target.
 */
export interface ComposerSlotLayout {
  readonly mode: "docked" | "floating";
  readonly floatingBounds?: FloatingBounds;
}

export const DEFAULT_COMPOSER_FLOATING_BOUNDS: FloatingBounds = {
  x: 48,
  y: 48,
  width: 520,
  height: 320,
};

/** Ordinary views share one size; reading surfaces and split layouts remember their own. */
export type ResourcesWidthKey = ResourceRefKind | "shared" | "split";

export interface ResourcesSlotLayout {
  readonly root: LayoutNode;
  readonly collapsed: boolean;
  /** The selected width before viewport clamping. Only a separator commit writes the map. */
  readonly preferredWidthPx: number;
  readonly manualWidthsPx?: Readonly<Partial<Record<ResourcesWidthKey, number>>>;
}

export interface SpaceLayout {
  readonly version: 3;
  readonly navigation: NavigationSlotLayout;
  readonly activity: ActivitySlotLayout;
  readonly resources: ResourcesSlotLayout;
  readonly floating: readonly FloatingPane[];
  readonly composer: ComposerSlotLayout;
}

export type ResourcePresentation = "dock" | "sheet" | "focus";
export type ContainerKind = "navigation" | "activity" | "resources" | "sheet" | "focus" | "overlay";

export interface LayoutFrame {
  readonly revision: number;
  readonly layout: SpaceLayout;
  readonly resourcePresentation: ResourcePresentation;
  readonly requestedResourcesWidthPx?: number | undefined;
}

export type LayoutChange =
  | { readonly kind: "user-commit"; readonly revision: number; readonly preferredWidthPx: number }
  | {
      readonly kind: "split-commit";
      readonly revision: number;
      readonly splitId: string;
      readonly ratio: number;
    }
  | { readonly kind: "collapse"; readonly revision: number }
  | { readonly kind: "reset-width"; readonly revision: number }
  | { readonly kind: "resize"; readonly revision: number; readonly active: boolean };

export type LayoutOutletSlot =
  | "navigation"
  | "activity"
  | "resources"
  | `resources:${string}`
  | `floating:${string}`;

export type LayoutOutletBinder = (
  slot: LayoutOutletSlot,
  element: HTMLElement | null,
  released?: HTMLElement | null,
) => void;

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
  readonly version: 3;
  readonly activeSpaceId: string;
  readonly spaces: readonly SpaceRecord[];
}

export type SpaceViewLocation =
  | { readonly container: "navigation" }
  | { readonly container: "activity"; readonly index: number }
  | {
      readonly container: "resources";
      readonly paneId: string;
      readonly paneIndex: number;
      readonly index: number;
    }
  | { readonly container: "floating"; readonly paneId: string; readonly index: number };

export function resourceOutletSlot(paneIndex: number, paneId: string): LayoutOutletSlot {
  return paneIndex === 0 ? "resources" : `resources:${paneId}`;
}

export function floatingOutletSlot(paneId: string): LayoutOutletSlot {
  return `floating:${paneId}`;
}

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

export function createPaneNode(
  id: string,
  group: ViewGroup = { views: [], activeKey: null },
): PaneNode {
  return { kind: "pane", id, views: group.views, activeKey: group.activeKey };
}

export function createDefaultSpaceLayout(): SpaceLayout {
  return {
    version: 3,
    navigation: { expanded: true, view: createViewRef({ kind: "contacts" }) },
    activity: { anchor: "interaction-target", extras: { views: [], activeKey: null } },
    resources: {
      root: createPaneNode(DEFAULT_RESOURCES_PANE_ID),
      collapsed: true,
      preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
    },
    floating: [],
    composer: { mode: "docked" },
  };
}

export function createBlankSpaceLayout(): SpaceLayout {
  return createDefaultSpaceLayout();
}

export function resourcePanes(resources: Pick<ResourcesSlotLayout, "root">): readonly PaneNode[] {
  const panes: PaneNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.kind === "pane") panes.push(node);
    else {
      walk(node.first);
      walk(node.second);
    }
  };
  walk(resources.root);
  return panes;
}

export function countResourceViews(resources: Pick<ResourcesSlotLayout, "root">): number {
  let total = 0;
  for (const pane of resourcePanes(resources)) total += pane.views.length;
  return total;
}

export function countSpaceViews(layout: SpaceLayout): number {
  const floating = layout.floating.reduce((sum, pane) => sum + pane.viewGroup.views.length, 0);
  return (
    (layout.navigation.view ? 1 : 0) +
    layout.activity.extras.views.length +
    countResourceViews(layout.resources) +
    floating
  );
}

export function collectResourcesViews(
  resources: Pick<ResourcesSlotLayout, "root">,
): readonly ViewRef[] {
  return resourcePanes(resources).flatMap((pane) => pane.views);
}

export function collectFloatingViews(layout: SpaceLayout): readonly ViewRef[] {
  return layout.floating.flatMap((pane) => pane.viewGroup.views);
}

function sameFloatingBounds(left: FloatingBounds | undefined, right: FloatingBounds | undefined) {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

/** Returns the same layout when the composer slot is unchanged. */
export function withComposerSlot(layout: SpaceLayout, composer: ComposerSlotLayout): SpaceLayout {
  if (
    layout.composer.mode === composer.mode &&
    sameFloatingBounds(layout.composer.floatingBounds, composer.floatingBounds)
  ) {
    return layout;
  }
  return { ...layout, composer };
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampFloatingBounds(
  bounds: FloatingBounds,
  viewport: { readonly width: number; readonly height: number },
): FloatingBounds {
  const maxWidth = Math.max(FLOAT_MIN_WIDTH_PX, viewport.width);
  const maxHeight = Math.max(FLOAT_MIN_HEIGHT_PX, viewport.height);
  const width = clampNumber(
    bounds.width,
    FLOAT_MIN_WIDTH_PX,
    Math.min(maxWidth, viewport.width || maxWidth),
  );
  const height = clampNumber(
    bounds.height,
    FLOAT_MIN_HEIGHT_PX,
    Math.min(maxHeight, viewport.height || maxHeight),
  );
  const limitX = Math.max(0, viewport.width - width);
  const limitY = Math.max(0, viewport.height - height);
  let x = clampNumber(bounds.x, 0, limitX);
  let y = clampNumber(bounds.y, 0, limitY);
  if (viewport.width > 0 && x <= FLOAT_EDGE_SNAP_PX) x = 0;
  if (viewport.height > 0 && y <= FLOAT_EDGE_SNAP_PX) y = 0;
  if (viewport.width > 0 && limitX - x <= FLOAT_EDGE_SNAP_PX) x = limitX;
  if (viewport.height > 0 && limitY - y <= FLOAT_EDGE_SNAP_PX) y = limitY;
  return { x, y, width, height };
}

/** A null or missing active key selects no Activity extra: the conversation stays visible. */
export function getSelectedGroupView(group: ViewGroup): ViewRef | null {
  const activeKey = group.activeKey;
  return activeKey === null
    ? null
    : (group.views.find((view) => view.identityKey === activeKey) ?? null);
}

/** A resource or floating pane with tabs always has a visible tab. */
export function getActivePaneView(group: ViewGroup): ViewRef | null {
  return getSelectedGroupView(group) ?? group.views[0] ?? null;
}

export function activityConversationId(layout: SpaceLayout) {
  const resource = getSelectedGroupView(layout.activity.extras)?.resource;
  return resource?.kind === "conversation" ? resource.conversationId : null;
}

/** Only a rendered conversation can override the activity context. Parked tabs cannot. */
export function visiblePaneConversationId(
  layout: SpaceLayout,
  presentation: ResourcePresentation,
  key: string,
) {
  const match = (group: ViewGroup) => {
    const view = getActivePaneView(group);
    return view?.identityKey === key && view.resource.kind === "conversation"
      ? view.resource.conversationId
      : null;
  };
  for (const pane of layout.floating) {
    const id = !pane.minimized && match(pane.viewGroup);
    if (id) return id;
  }
  if (presentation !== "focus" && layout.resources.collapsed) return null;
  for (const pane of resourcePanes(layout.resources)) {
    if (!pane.views.length) continue;
    const id = match(pane);
    if (id || presentation === "focus") return id;
  }
  return null;
}

export function getActiveResourceView(
  resources: ResourcesSlotLayout,
  paneIndex?: number,
): ViewRef | null {
  const panes = resourcePanes(resources);
  if (paneIndex !== undefined) {
    const pane = panes[paneIndex];
    return pane === undefined ? null : getActivePaneView(pane);
  }
  for (const pane of panes) {
    const active = getActivePaneView(pane);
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
  const panes = resourcePanes(layout.resources);
  for (let paneIndex = 0; paneIndex < panes.length; paneIndex += 1) {
    const pane = panes[paneIndex]!;
    const index = pane.views.findIndex((view) => view.identityKey === identityKey);
    if (index !== -1) return { container: "resources", paneId: pane.id, paneIndex, index };
  }
  for (const pane of layout.floating) {
    const index = pane.viewGroup.views.findIndex((view) => view.identityKey === identityKey);
    if (index !== -1) return { container: "floating", paneId: pane.paneId, index };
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
      return resourcePanes(layout.resources)[location.paneIndex]?.views[location.index] ?? null;
    case "floating":
      return (
        layout.floating.find((pane) => pane.paneId === location.paneId)?.viewGroup.views[
          location.index
        ] ?? null
      );
    default:
      return null;
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Keeps a side that did not change and either side when they agree. Both sides changing disagrees. */
function pickUnchanged<T>(
  base: T,
  local: T,
  remote: T,
): { readonly value: T; readonly conflict: boolean } {
  if (sameJson(local, remote)) return { value: local, conflict: false };
  if (sameJson(local, base)) return { value: remote, conflict: false };
  if (sameJson(remote, base)) return { value: local, conflict: false };
  return { value: local, conflict: true };
}

function mergeSavedLayout(
  base: SpaceLayout,
  local: SpaceLayout,
  remote: SpaceLayout,
): SpaceLayout | null {
  const navigation = pickUnchanged(base.navigation, local.navigation, remote.navigation);
  const activity = pickUnchanged(base.activity, local.activity, remote.activity);
  const resources = pickUnchanged(base.resources, local.resources, remote.resources);
  const floating = pickUnchanged(base.floating, local.floating, remote.floating);
  const composer = pickUnchanged(base.composer, local.composer, remote.composer);
  if (
    navigation.conflict ||
    activity.conflict ||
    resources.conflict ||
    floating.conflict ||
    composer.conflict
  ) {
    return null;
  }
  return {
    version: 3,
    navigation: navigation.value,
    activity: activity.value,
    resources: resources.value,
    floating: floating.value,
    composer: composer.value,
  };
}

function mergeSpaceRecord(
  base: SpaceRecord,
  local: SpaceRecord,
  remote: SpaceRecord,
): SpaceRecord | null {
  const name = pickUnchanged(base.name, local.name, remote.name);
  const isDefault = pickUnchanged(base.isDefault, local.isDefault, remote.isDefault);
  const saved = mergeSavedLayout(base.saved, local.saved, remote.saved);
  if (name.conflict || isDefault.conflict || !saved) return null;
  return { id: local.id, name: name.value, isDefault: isDefault.value, saved };
}

export interface MergeableSpaceDocument {
  readonly activeSpaceId: string;
  readonly spaces: readonly SpaceRecord[];
  readonly viewOverrides: Readonly<Record<string, boolean>>;
}

/**
 * Three-way merge of two windows that edited different areas of one confirmed document.
 * Returns null when an area changed on both sides.
 */
export function mergeSpaceDocuments(
  base: MergeableSpaceDocument,
  local: MergeableSpaceDocument,
  remote: MergeableSpaceDocument,
): MergeableSpaceDocument | null {
  const activeSpaceId = pickUnchanged(
    base.activeSpaceId,
    local.activeSpaceId,
    remote.activeSpaceId,
  );
  const viewOverrides = pickUnchanged(
    base.viewOverrides,
    local.viewOverrides,
    remote.viewOverrides,
  );
  if (activeSpaceId.conflict || viewOverrides.conflict) return null;
  const baseById = new Map(base.spaces.map((space) => [space.id, space]));
  const localById = new Map(local.spaces.map((space) => [space.id, space]));
  const remoteById = new Map(remote.spaces.map((space) => [space.id, space]));
  const ids = local.spaces.map((space) => space.id);
  for (const space of remote.spaces) {
    if (!localById.has(space.id)) ids.push(space.id);
  }
  const spaces: SpaceRecord[] = [];
  for (const id of ids) {
    const baseSpace = baseById.get(id);
    const localSpace = localById.get(id);
    const remoteSpace = remoteById.get(id);
    if (localSpace && remoteSpace) {
      const merged = baseSpace
        ? mergeSpaceRecord(baseSpace, localSpace, remoteSpace)
        : sameJson(localSpace, remoteSpace)
          ? localSpace
          : null;
      if (!merged) return null;
      spaces.push(merged);
      continue;
    }
    const sole = localSpace ?? remoteSpace;
    if (!sole || !baseSpace) {
      if (sole) spaces.push(sole);
      continue;
    }
    if (!sameJson(baseSpace, sole)) return null;
  }
  return { activeSpaceId: activeSpaceId.value, spaces, viewOverrides: viewOverrides.value };
}

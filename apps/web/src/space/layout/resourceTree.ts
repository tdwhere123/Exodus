import type { ResourceRef as ResourceRefType } from "@exodus/contracts/protocol/resource-ref";

import { DEFAULT_RESOURCES_SPLIT_RATIO } from "./layoutSizing";

import {
  collectFloatingViews,
  countResourceViews,
  createPaneNode,
  createViewRef,
  DEFAULT_FLOATING_BOUNDS,
  findViewRefInLayout,
  MAX_FLOATING_PANES,
  MAX_RESOURCE_PANES,
  resourcePanes,
  SECONDARY_RESOURCES_PANE_ID,
  type DockEdge,
  type FloatingBounds,
  type FloatingPane,
  type LayoutNode,
  type PaneNode,
  type SpaceLayout,
  type SplitNode,
  type ViewGroup,
  type ViewRef,
} from "../spaceLayout";

export function placeViewInResourcesLayout(
  layout: SpaceLayout,
  view: ViewRef,
  paneIndex: number,
  insertIndex?: number,
): SpaceLayout {
  const prepared =
    paneIndex === 1 && resourcePanes(layout.resources).length === 1
      ? ensureSecondaryPane(layout)
      : layout;
  const panes = resourcePanes(prepared.resources);
  const target = panes[paneIndex] ?? panes[0];
  if (!target) return layout;
  return placeViewInPane(prepared, view, target.id, insertIndex) ?? prepared;
}

function placeViewInPane(
  layout: SpaceLayout,
  view: ViewRef,
  paneId: string,
  insertIndex?: number,
): SpaceLayout | null {
  const stripped = withoutView(layout, view.identityKey, paneId);
  if (!findPane(stripped.resources.root, paneId)) return null;
  const root = updatePane(stripped.resources.root, paneId, (pane) => ({
    ...pane,
    ...upsertViewInGroup(pane, view, insertIndex === undefined ? undefined : { insertIndex }),
  }));
  return {
    ...stripped,
    resources: {
      ...stripped.resources,
      root,
      collapsed: false,
    },
  };
}

export function placeViewInActivityLayout(
  layout: SpaceLayout,
  view: ViewRef,
  insertIndex?: number,
): SpaceLayout {
  const stripped = withoutView(layout, view.identityKey);
  const resourcesEmpty = countResourceViews(stripped.resources) === 0;
  return {
    ...stripped,
    activity: {
      ...stripped.activity,
      extras: upsertViewInGroup(
        stripped.activity.extras,
        view,
        insertIndex === undefined ? undefined : { insertIndex },
      ),
    },
    resources: {
      ...stripped.resources,
      collapsed: resourcesEmpty ? true : stripped.resources.collapsed,
    },
  };
}

export function resolveResourceSplitTarget(
  layout: SpaceLayout,
  identityKey: string,
  targetPaneId?: string,
): PaneNode | null {
  const panes = resourcePanes(layout.resources);
  const source = panes.find((pane) => pane.views.some((view) => view.identityKey === identityKey));
  // A drag from navigation can introduce a view without an existing source pane.
  const target =
    targetPaneId === undefined ? source : panes.find((pane) => pane.id === targetPaneId);
  if (!target || !target.views.some((view) => view.identityKey !== identityKey)) return null;

  // Moving the last tab out of a different pane collapses it, so this drop
  // replaces a pane rather than increasing the total.
  const addedPaneCount = source?.views.length === 1 ? 0 : 1;
  return panes.length + addedPaneCount <= MAX_RESOURCE_PANES ? target : null;
}

export function splitViewToEdge(
  layout: SpaceLayout,
  view: ViewRef,
  edge: DockEdge,
  ratio = DEFAULT_RESOURCES_SPLIT_RATIO,
  targetPaneId?: string,
): SpaceLayout | null {
  const target = resolveResourceSplitTarget(layout, view.identityKey, targetPaneId);
  if (!target) return null;
  const cleared = withoutView(layout, view.identityKey, target.id);
  const clearedTarget = findPane(cleared.resources.root, target.id);
  if (!clearedTarget) return null;
  const used = collectIds(cleared);
  const start = edge === "left" || edge === "top";
  const created = createPaneNode(nextId(used, "pane"), {
    views: [view],
    activeKey: view.identityKey,
  });
  const split: SplitNode = {
    kind: "split",
    id: nextId(used, "split"),
    orientation: edge === "left" || edge === "right" ? "horizontal" : "vertical",
    ratio: clampRatio(start ? 1 - ratio : ratio),
    first: start ? created : clearedTarget,
    second: start ? clearedTarget : created,
  };
  return {
    ...cleared,
    resources: {
      ...cleared.resources,
      root: replaceNode(cleared.resources.root, target.id, split),
      collapsed: false,
    },
  };
}

export function floatViewInLayout(
  layout: SpaceLayout,
  view: ViewRef,
  bounds?: FloatingBounds,
  compactSize?: Pick<FloatingBounds, "width" | "height">,
): SpaceLayout | null {
  const existing = layout.floating.find((pane) =>
    pane.viewGroup.views.some((entry) => entry.identityKey === view.identityKey),
  );
  if (existing) {
    const focused = focusFloatingPane(layout, existing.paneId);
    return bounds
      ? updateFloatingPane(focused, existing.paneId, (pane) => ({ ...pane, bounds }))
      : focused;
  }
  if (layout.floating.length >= MAX_FLOATING_PANES) return null;
  const cleared = withoutView(layout, view.identityKey);
  const paneId = nextId(collectIds(cleared), "float");
  const offset = cleared.floating.length * 24;
  return {
    ...cleared,
    floating: [
      ...cleared.floating,
      {
        paneId,
        viewGroup: { views: [view], activeKey: view.identityKey },
        bounds:
          bounds ??
          (compactSize
            ? {
                x: DEFAULT_FLOATING_BOUNDS.x + offset,
                y: DEFAULT_FLOATING_BOUNDS.y + offset,
                ...compactSize,
              }
            : DEFAULT_FLOATING_BOUNDS),
        zIndex: nextFloatingZ(cleared.floating),
        pinned: !!compactSize,
        minimized: false,
      },
    ],
  };
}

export function dockFloatingViewInLayout(
  layout: SpaceLayout,
  identityKey: string,
  paneId: string,
  insertIndex?: number,
): SpaceLayout | null {
  const view = collectFloatingViews(layout).find((entry) => entry.identityKey === identityKey);
  if (!view || !findPane(layout.resources.root, paneId)) return null;
  return placeViewInPane(layout, view, paneId, insertIndex);
}

export function activateViewInLayout(
  layout: SpaceLayout,
  group: "activity" | "resources",
  identityKey: string | null,
  paneIndex: number | undefined,
): SpaceLayout {
  if (identityKey !== null) {
    const floating = layout.floating.find((pane) =>
      pane.viewGroup.views.some((view) => view.identityKey === identityKey),
    );
    if (floating) return focusFloatingPane(layout, floating.paneId);
  }
  if (group === "activity") {
    const nextExtras = activateViewInGroup(layout.activity.extras, identityKey, {
      allowNull: true,
    });
    return nextExtras === layout.activity.extras
      ? layout
      : { ...layout, activity: { ...layout.activity, extras: nextExtras } };
  }
  if (identityKey === null) return layout;
  const panes = resourcePanes(layout.resources);
  const target =
    (paneIndex !== undefined ? panes[paneIndex] : undefined) ??
    panes.find((pane) => pane.views.some((view) => view.identityKey === identityKey));
  if (!target) return layout;
  const nextPane = activateViewInGroup(target, identityKey);
  if (nextPane === target) return layout;
  return {
    ...layout,
    resources: {
      ...layout.resources,
      root: updatePane(layout.resources.root, target.id, () => ({ ...target, ...nextPane })),
      collapsed: false,
    },
  };
}

export function closeViewInLayout(
  layout: SpaceLayout,
  group: "activity" | "resources",
  identityKey: string,
  paneIndex?: number,
): {
  readonly layout: SpaceLayout;
  readonly becameEmpty: boolean;
  readonly closed: ViewRef;
} | null {
  if (group === "activity") {
    const closed = layout.activity.extras.views.find((view) => view.identityKey === identityKey);
    if (!closed) return null;
    const remaining = removeViewFromGroup(layout.activity.extras, identityKey, {
      preserveNullActiveKey: true,
    });
    if (remaining === layout.activity.extras) return null;
    return {
      layout: { ...layout, activity: { ...layout.activity, extras: remaining } },
      becameEmpty: remaining.views.length === 0,
      closed,
    };
  }
  const floatingIndex = layout.floating.findIndex((pane) =>
    pane.viewGroup.views.some((view) => view.identityKey === identityKey),
  );
  if (floatingIndex !== -1) {
    const pane = layout.floating[floatingIndex]!;
    const closed = pane.viewGroup.views.find((view) => view.identityKey === identityKey);
    if (!closed) return null;
    const remaining = removeViewFromGroup(pane.viewGroup, identityKey);
    if (remaining === pane.viewGroup) return null;
    const floating =
      remaining.views.length === 0
        ? layout.floating.filter((_, index) => index !== floatingIndex)
        : layout.floating.map((entry, index) =>
            index === floatingIndex ? { ...entry, viewGroup: remaining } : entry,
          );
    return { layout: { ...layout, floating }, becameEmpty: false, closed };
  }
  const panes = resourcePanes(layout.resources);
  const target =
    (paneIndex !== undefined ? panes[paneIndex] : undefined) ??
    panes.find((pane) => pane.views.some((view) => view.identityKey === identityKey));
  const closed = target?.views.find((view) => view.identityKey === identityKey);
  if (!target || !closed) return null;
  const remaining = removeViewFromGroup(target, identityKey);
  const root = collapseEmpty(
    updatePane(layout.resources.root, target.id, () => ({ ...target, ...remaining })),
  );
  const becameEmpty = countResourceViews({ root }) === 0;
  return {
    layout: {
      ...layout,
      resources: {
        ...layout.resources,
        root,
        collapsed: becameEmpty || layout.resources.collapsed,
      },
    },
    becameEmpty,
    closed,
  };
}

export function closeViewsInLayout(
  layout: SpaceLayout,
  group: "activity" | "resources",
  keys: string | readonly string[],
  paneIndex?: number,
): {
  readonly layout: SpaceLayout;
  readonly becameEmpty: boolean;
  readonly closed: readonly ViewRef[];
} | null {
  let next = layout;
  let becameEmpty = false;
  const closed: ViewRef[] = [];
  for (const key of typeof keys === "string" ? [keys] : keys) {
    const result = closeViewInLayout(next, group, key, paneIndex);
    if (!result) continue;
    next = result.layout;
    becameEmpty = result.becameEmpty;
    closed.push(result.closed);
  }
  return next === layout ? null : { layout: next, becameEmpty, closed };
}

export function reorderPaneViews(
  layout: SpaceLayout,
  paneId: string,
  views: readonly ViewRef[],
): SpaceLayout | null {
  const pane = findPane(layout.resources.root, paneId);
  if (!pane) return null;
  const root = updatePane(layout.resources.root, paneId, (current) => ({ ...current, views }));
  return root === layout.resources.root
    ? layout
    : { ...layout, resources: { ...layout.resources, root } };
}

export function setSplitRatioInLayout(
  layout: SpaceLayout,
  splitId: string,
  ratio: number,
): SpaceLayout {
  const root = mapSplits(layout.resources.root, (split) =>
    split.id === splitId ? { ...split, ratio: clampRatio(ratio) } : split,
  );
  return root === layout.resources.root
    ? layout
    : { ...layout, resources: { ...layout.resources, root } };
}

export function updateFloatingPane(
  layout: SpaceLayout,
  paneId: string,
  update: (pane: FloatingPane) => FloatingPane,
): SpaceLayout {
  let changed = false;
  const floating = layout.floating.map((pane) => {
    if (pane.paneId !== paneId) return pane;
    const next = update(pane);
    if (next !== pane) changed = true;
    return next;
  });
  return changed ? { ...layout, floating } : layout;
}

export function focusFloatingPane(layout: SpaceLayout, paneId: string): SpaceLayout {
  return updateFloatingPane(layout, paneId, (pane) => {
    const zIndex = nextFloatingZ(layout.floating);
    return pane.zIndex === zIndex - 1 && !pane.minimized
      ? pane
      : { ...pane, zIndex, minimized: false };
  });
}

export function replaceViewResource(
  layout: SpaceLayout,
  identityKey: string,
  resource: ResourceRefType,
): SpaceLayout {
  const current = findViewRefInLayout(layout, identityKey);
  if (!current) return layout;
  const next = createViewRef(resource, {
    ...(current.scrollAnchor ? { scrollAnchor: current.scrollAnchor } : {}),
    ...(current.selectedItemId ? { selectedItemId: current.selectedItemId } : {}),
  });
  if (next.identityKey !== identityKey && findViewRefInLayout(layout, next.identityKey))
    return layout;
  const mapGroup = (group: ViewGroup): ViewGroup => {
    if (!group.views.some((view) => view.identityKey === identityKey)) return group;
    return {
      views: group.views.map((view) => (view.identityKey === identityKey ? next : view)),
      activeKey: group.activeKey === identityKey ? next.identityKey : group.activeKey,
    };
  };
  const navigation =
    layout.navigation.view?.identityKey === identityKey
      ? { ...layout.navigation, view: next }
      : layout.navigation;
  return {
    ...layout,
    navigation,
    activity: { ...layout.activity, extras: mapGroup(layout.activity.extras) },
    resources: { ...layout.resources, root: mapPaneGroups(layout.resources.root, mapGroup) },
    floating: layout.floating.map((pane) => {
      const viewGroup = mapGroup(pane.viewGroup);
      return viewGroup === pane.viewGroup ? pane : { ...pane, viewGroup };
    }),
  };
}

function mapPaneGroups(node: LayoutNode, mapGroup: (group: ViewGroup) => ViewGroup): LayoutNode {
  if (node.kind === "pane") {
    const group = mapGroup(node);
    return group === node ? node : { ...node, ...group };
  }
  const first = mapPaneGroups(node.first, mapGroup);
  const second = mapPaneGroups(node.second, mapGroup);
  return first === node.first && second === node.second ? node : { ...node, first, second };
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

function withoutView(
  layout: SpaceLayout,
  identityKey: string,
  preservePaneId?: string,
): SpaceLayout {
  const navigation =
    layout.navigation.view?.identityKey === identityKey
      ? { ...layout.navigation, view: null }
      : layout.navigation;
  const extras = removeViewFromGroup(layout.activity.extras, identityKey, {
    preserveNullActiveKey: true,
  });
  const root = collapseEmpty(removeFromTree(layout.resources.root, identityKey), preservePaneId);
  const floating = layout.floating.flatMap((pane) => {
    const viewGroup = removeViewFromGroup(pane.viewGroup, identityKey);
    if (viewGroup.views.length === 0) return [];
    return viewGroup === pane.viewGroup ? [pane] : [{ ...pane, viewGroup }];
  });
  if (
    navigation === layout.navigation &&
    extras === layout.activity.extras &&
    root === layout.resources.root &&
    floating.length === layout.floating.length &&
    floating.every((pane, index) => pane === layout.floating[index])
  ) {
    return layout;
  }
  return {
    ...layout,
    navigation,
    activity: extras === layout.activity.extras ? layout.activity : { ...layout.activity, extras },
    resources: root === layout.resources.root ? layout.resources : { ...layout.resources, root },
    floating,
  };
}

function removeFromTree(node: LayoutNode, identityKey: string): LayoutNode {
  if (node.kind === "pane") {
    const next = removeViewFromGroup(node, identityKey);
    return next === node ? node : { ...node, ...next };
  }
  const first = removeFromTree(node.first, identityKey);
  const second = removeFromTree(node.second, identityKey);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function collapseEmpty(node: LayoutNode, preservePaneId?: string): LayoutNode {
  if (node.kind === "pane") return node;
  const first = collapseEmpty(node.first, preservePaneId);
  const second = collapseEmpty(node.second, preservePaneId);
  const dropFirst =
    first.kind === "pane" && first.views.length === 0 && first.id !== preservePaneId;
  const dropSecond =
    second.kind === "pane" && second.views.length === 0 && second.id !== preservePaneId;
  if (dropFirst && !dropSecond) return second;
  if (dropSecond && !dropFirst) return first;
  if (dropFirst && dropSecond) return first.id === preservePaneId ? first : second;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function ensureSecondaryPane(layout: SpaceLayout): SpaceLayout {
  const panes = resourcePanes(layout.resources);
  const root = panes[0];
  if (!root || panes.length !== 1 || panes.length >= MAX_RESOURCE_PANES) return layout;
  const used = collectIds(layout);
  const id = used.has(SECONDARY_RESOURCES_PANE_ID)
    ? nextId(used, "pane")
    : SECONDARY_RESOURCES_PANE_ID;
  used.add(id);
  const split: SplitNode = {
    kind: "split",
    id: nextId(used, "split"),
    orientation: "horizontal",
    ratio: DEFAULT_RESOURCES_SPLIT_RATIO,
    first: root,
    second: createPaneNode(id),
  };
  return { ...layout, resources: { ...layout.resources, root: split, collapsed: false } };
}

function findPane(node: LayoutNode, paneId: string): PaneNode | null {
  if (node.kind === "pane") return node.id === paneId ? node : null;
  return findPane(node.first, paneId) ?? findPane(node.second, paneId);
}

function updatePane(
  node: LayoutNode,
  paneId: string,
  update: (pane: PaneNode) => PaneNode,
): LayoutNode {
  if (node.kind === "pane") return node.id === paneId ? update(node) : node;
  const first = updatePane(node.first, paneId, update);
  const second = updatePane(node.second, paneId, update);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function replaceNode(node: LayoutNode, paneId: string, replacement: LayoutNode): LayoutNode {
  if (node.kind === "pane") return node.id === paneId ? replacement : node;
  const first = replaceNode(node.first, paneId, replacement);
  const second = replaceNode(node.second, paneId, replacement);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function mapSplits(node: LayoutNode, update: (split: SplitNode) => SplitNode): LayoutNode {
  if (node.kind === "pane") return node;
  const next = update(node);
  const first = mapSplits(next.first, update);
  const second = mapSplits(next.second, update);
  return first === next.first && second === next.second ? next : { ...next, first, second };
}

function collectIds(layout: SpaceLayout): Set<string> {
  const ids = new Set<string>();
  const walk = (node: LayoutNode) => {
    ids.add(node.id);
    if (node.kind === "split") {
      walk(node.first);
      walk(node.second);
    }
  };
  walk(layout.resources.root);
  for (const pane of layout.floating) ids.add(pane.paneId);
  return ids;
}

function nextId(used: Set<string>, prefix: string): string {
  let index = 0;
  while (used.has(`${prefix}-${index}`)) index += 1;
  const id = `${prefix}-${index}`;
  used.add(id);
  return id;
}

function nextFloatingZ(panes: readonly FloatingPane[]): number {
  return panes.reduce((max, pane) => Math.max(max, pane.zIndex), 0) + 1;
}

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_RESOURCES_SPLIT_RATIO;
  return Math.min(0.75, Math.max(0.25, ratio));
}

import { msg } from "gt-react";
import { nextTerminalId } from "@exodus/shared/terminalLabels";

import { m, type MessageResolver } from "~/i18n/messages";
import {
  collectFloatingViews,
  collectResourcesViews,
  createViewRef,
  findViewLocation,
  findViewRefInLayout,
  resourcePanes,
  type DockEdge,
  type FloatingBounds,
  type ResourcesSplitOrientation,
  type SpaceLayout,
  type ViewGroup,
  type ViewRef,
} from "../spaceLayout";
import {
  closeViewInLayout,
  dockFloatingViewInLayout,
  floatViewInLayout,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
  reorderPaneViews,
  resolveResourceSplitTarget,
  splitViewToEdge,
} from "../layout/resourceTree";
import { allowsViewContainer, resolveViewMetadata, type ViewRegistry } from "../viewRegistry";
import {
  paneEdgeFromZone,
  paneIdFromTabsZone,
  type DockHitTarget,
  type DockZoneKind,
} from "./dockZones";

export type DockSourceLocation =
  | { readonly container: "activity"; readonly anchor?: boolean }
  | {
      readonly container: "resources";
      readonly paneIndex: number;
      readonly paneId?: string;
      readonly foldFiles?: boolean;
    }
  | { readonly container: "floating"; readonly paneId: string };

export type DockDragSource = DockSourceLocation | { readonly container: "new" };

// The interaction target has no saved ViewRef until it leaves its runtime slot.
function opensView(source: DockDragSource) {
  return source.container === "new" || (source.container === "activity" && source.anchor);
}

export type DockCommand =
  | {
      readonly kind: "split-terminal";
      readonly identityKey: string;
      readonly edge: "right" | "bottom";
    }
  | {
      readonly kind: "reorder-tab";
      readonly location: DockSourceLocation;
      readonly identityKey: string;
      readonly targetIndex: number;
      readonly includeFiles?: boolean;
    }
  | {
      readonly kind: "move-to-activity";
      readonly openResource?: ViewRef["resource"];
      readonly identityKey: string;
      readonly targetIndex?: number;
    }
  | {
      readonly kind: "move-to-resources";
      readonly openResource?: ViewRef["resource"];
      readonly identityKey: string;
      readonly paneIndex: number;
      readonly paneId?: string;
      readonly targetIndex?: number;
    }
  | {
      readonly kind: "split-resources";
      readonly openResource?: ViewRef["resource"];
      readonly identityKey: string;
      readonly orientation?: ResourcesSplitOrientation;
      readonly edge?: DockEdge;
      readonly targetPaneId?: string;
      readonly ratio?: number;
    }
  | {
      readonly kind: "float-view";
      readonly openResource?: ViewRef["resource"];
      readonly identityKey: string;
      readonly bounds?: FloatingBounds;
    }
  | {
      readonly kind: "dock-back";
      readonly identityKey: string;
      readonly paneId?: string;
      readonly targetIndex?: number;
    }
  | {
      readonly kind: "close-tab";
      readonly location: DockSourceLocation;
      readonly identityKey: string;
    };

type DockMoveActionId =
  | "move-to-activity"
  | "move-to-resources"
  | "split-resources"
  | "split-resources-below"
  | "move-to-other-pane"
  | "float-view"
  | "dock-back"
  | "move-tab-earlier"
  | "move-tab-later"
  | "close";

export interface DockMoveAction {
  readonly id: DockMoveActionId;
  /** Stable menu identity; one action category can have several destination panes. */
  readonly key: string;
  readonly label: string;
  readonly command: DockCommand;
}

function reorderInGroup(
  group: ViewGroup,
  { identityKey, targetIndex, includeFiles }: Extract<DockCommand, { kind: "reorder-tab" }>,
  registry?: Pick<ViewRegistry, "get">,
): ViewGroup | null {
  if (!Number.isFinite(targetIndex)) return null;
  const selection = movingTabs(group.views, identityKey, includeFiles, registry);
  if (!selection) return null;
  const rest = group.views.filter((view) => !selection.matches(view));
  const clamped = Math.max(0, Math.min(rest.length, Math.round(targetIndex)));
  if (clamped === selection.fromIndex) return group;
  return {
    ...group,
    views: [...rest.slice(0, clamped), ...selection.members(), ...rest.slice(clamped)],
  };
}

function foldGroupId(view: ViewRef, registry?: Pick<ViewRegistry, "get">): string | null {
  const policy = resolveViewMetadata(view.resource.kind, registry).tabGroupingPolicy;
  return policy?.kind === "fold" ? policy.groupId : null;
}

function movingTabs(
  views: readonly ViewRef[],
  identityKey: string,
  includeFiles = false,
  registry?: Pick<ViewRegistry, "get">,
) {
  const index = views.findIndex((view) => view.identityKey === identityKey);
  const selected = views[index];
  if (!selected) return null;
  const groupId = includeFiles ? foldGroupId(selected, registry) : null;
  const matches =
    groupId !== null
      ? (view: ViewRef) => foldGroupId(view, registry) === groupId
      : (view: ViewRef) => view === selected;
  return {
    matches,
    fromIndex: groupId !== null ? views.findIndex(matches) : index,
    members: () => (groupId !== null ? views.filter(matches) : [selected]),
  };
}

function sourcePane(layout: SpaceLayout, location: DockSourceLocation) {
  if (location.container !== "resources") return null;
  const panes = resourcePanes(layout.resources);
  return (
    (location.paneId
      ? panes.find((pane) => pane.id === location.paneId)
      : panes[location.paneIndex]) ?? null
  );
}

function edgeForSplit(
  command: Extract<DockCommand, { readonly kind: "split-resources" }>,
): DockEdge {
  if (command.edge) return command.edge;
  return command.orientation === "vertical" ? "bottom" : "right";
}

/**
 * Pure SpaceLayout reducer for drag-and-drop and keyboard/menu dock commands.
 * Returns `null` when the manifest disallows the container or the pane cap is full.
 */
export function applyDockCommandToLayout(
  layout: SpaceLayout,
  command: DockCommand,
  registry?: Pick<ViewRegistry, "get">,
  terminalSuffix?: string,
): SpaceLayout | null {
  if (command.kind === "reorder-tab") {
    if (command.location.container === "activity") {
      const next = reorderInGroup(layout.activity.extras, command, registry);
      if (!next) return null;
      return next === layout.activity.extras
        ? layout
        : { ...layout, activity: { ...layout.activity, extras: next } };
    }
    const location = command.location;
    if (location.container === "floating") {
      const pane = layout.floating.find((entry) => entry.paneId === location.paneId);
      if (!pane) return null;
      const next = reorderInGroup(pane.viewGroup, command, registry);
      if (!next || next === pane.viewGroup) return next ? layout : null;
      return {
        ...layout,
        floating: layout.floating.map((entry) =>
          entry.paneId === pane.paneId ? { ...entry, viewGroup: next } : entry,
        ),
      };
    }
    const pane = sourcePane(layout, command.location);
    if (!pane) return null;
    const next = reorderInGroup(pane, command, registry);
    if (!next || next === pane) return next ? layout : null;
    return reorderPaneViews(layout, pane.id, next.views);
  }

  if (command.kind === "close-tab") {
    const { location, identityKey } = command;
    if (location.container === "floating") {
      return closeViewInLayout(layout, "resources", identityKey)?.layout ?? null;
    }
    return (
      closeViewInLayout(
        layout,
        location.container,
        identityKey,
        location.container === "resources" ? location.paneIndex : undefined,
      )?.layout ?? null
    );
  }

  const existing = findViewRefInLayout(layout, command.identityKey);
  if (command.kind === "split-terminal") {
    const source = findViewLocation(layout, command.identityKey);
    if (
      existing?.resource.kind !== "terminal" ||
      source?.container !== "resources" ||
      !allowsViewContainer(existing, "resources", registry)
    )
      return null;
    const ids = [
      ...collectResourcesViews(layout.resources),
      ...collectFloatingViews(layout),
    ].flatMap(({ resource }) => (resource.kind === "terminal" ? [resource.terminalId] : []));
    const terminalId = nextTerminalId(ids, terminalSuffix);
    return splitViewToEdge(
      layout,
      createViewRef({ kind: "terminal", terminalId }),
      command.edge,
      undefined,
      source.paneId,
    );
  }
  const opening = "openResource" in command && command.openResource;
  if (opening && existing) return null;
  const view = opening ? createViewRef(opening) : existing;
  if (!view || view.identityKey !== command.identityKey) return null;

  if (command.kind === "move-to-activity") {
    return allowsViewContainer(view, "activity", registry)
      ? placeViewInActivityLayout(layout, view, command.targetIndex)
      : null;
  }

  if (command.kind === "move-to-resources") {
    if (!allowsViewContainer(view, "resources", registry)) return null;
    const panes = resourcePanes(layout.resources);
    const pane =
      (command.paneId ? panes.find((entry) => entry.id === command.paneId) : undefined) ??
      panes[command.paneIndex];
    if (!pane && command.paneIndex > 1) return null;
    return placeViewInResourcesLayout(
      layout,
      view,
      pane ? resourcePanes(layout.resources).indexOf(pane) : command.paneIndex,
      command.targetIndex,
    );
  }

  if (command.kind === "float-view") {
    return allowsViewContainer(view, "resources", registry) ||
      allowsViewContainer(view, "activity", registry)
      ? floatViewInLayout(
          layout,
          view,
          command.bounds,
          registry?.get(view.resource.kind)?.compactSize,
        )
      : null;
  }

  if (command.kind === "dock-back") {
    if (!allowsViewContainer(view, "resources", registry)) return null;
    const panes = resourcePanes(layout.resources);
    const pane =
      (command.paneId ? panes.find((entry) => entry.id === command.paneId) : undefined) ?? panes[0];
    if (!pane) return null;
    return dockFloatingViewInLayout(layout, view.identityKey, pane.id, command.targetIndex);
  }

  return allowsViewContainer(view, "resources", registry)
    ? splitViewToEdge(layout, view, edgeForSplit(command), command.ratio, command.targetPaneId)
    : null;
}

function buildReorderFromInsertIndex(
  views: readonly ViewRef[],
  location: DockSourceLocation,
  identityKey: string,
  insertIndex: number | null,
  includeFiles = false,
  registry?: Pick<ViewRegistry, "get">,
): DockCommand | null {
  if (insertIndex === null) return null;
  const selection = movingTabs(views, identityKey, includeFiles, registry);
  if (!selection) return null;
  const targetIndex = views
    .slice(0, insertIndex)
    .reduce((count, view) => (selection.matches(view) ? count : count + 1), 0);
  return targetIndex === selection.fromIndex
    ? null
    : {
        kind: "reorder-tab",
        location,
        identityKey,
        targetIndex,
        ...(includeFiles ? { includeFiles } : {}),
      };
}

export function resolveDockCommandFromHit(
  viewRef: ViewRef,
  sourceLocation: DockDragSource,
  hit: DockHitTarget,
  layout: SpaceLayout,
  registry?: Pick<ViewRegistry, "get">,
  includeFiles = false,
): DockCommand | null {
  const { identityKey } = viewRef;
  const location = findViewLocation(layout, identityKey);
  if (!sameSource(location, sourceLocation)) return null;
  const candidate = resolveDockCandidate(
    identityKey,
    sourceLocation,
    hit,
    layout,
    includeFiles,
    registry,
  );
  const command =
    candidate && opensView(sourceLocation)
      ? { ...candidate, openResource: viewRef.resource }
      : candidate;
  return command && applyDockCommandToLayout(layout, command, registry) ? command : null;
}

function sameSource(
  location: ReturnType<typeof findViewLocation>,
  sourceLocation: DockDragSource,
): boolean {
  if (opensView(sourceLocation)) return location === null;
  if (location?.container !== sourceLocation.container) return false;
  if (location.container === "resources" && sourceLocation.container === "resources") {
    return sourceLocation.paneId
      ? location.paneId === sourceLocation.paneId
      : location.paneIndex === sourceLocation.paneIndex;
  }
  if (location.container === "floating" && sourceLocation.container === "floating") {
    return location.paneId === sourceLocation.paneId;
  }
  return true;
}

function layoutInsertIndex(views: readonly ViewRef[], hit: DockHitTarget): number | null {
  if (!Object.hasOwn(hit, "insertBeforeKey")) return hit.insertIndex;
  if (hit.insertBeforeKey === undefined) return views.length;
  return Math.max(
    0,
    views.findIndex((view) => view.identityKey === hit.insertBeforeKey),
  );
}

function adjacentReorderCommands(
  view: ViewRef,
  location: DockSourceLocation,
  views: readonly ViewRef[],
  registry?: Pick<ViewRegistry, "get">,
) {
  const foldEnabled = location.container === "resources" && location.foldFiles !== false;
  const seenGroups = new Map<string, ViewRef>();
  const visible: ViewRef[] = [];
  for (const entry of views) {
    const groupId = foldEnabled ? foldGroupId(entry, registry) : null;
    if (groupId !== null) {
      if (seenGroups.has(groupId)) continue;
      seenGroups.set(groupId, entry);
    }
    visible.push(entry);
  }
  const viewGroupId = foldEnabled ? foldGroupId(view, registry) : null;
  const representative = (viewGroupId !== null ? seenGroups.get(viewGroupId) : undefined) ?? view;
  const includeFiles = viewGroupId !== null;
  const index = visible.indexOf(representative);
  if (index < 0) return { earlier: null, later: null };
  const previous = visible[index - 1];
  const afterNext = visible[index + 2];
  const earlier = previous ? views.indexOf(previous) : null;
  const later =
    index + 1 >= visible.length ? null : afterNext ? views.indexOf(afterNext) : views.length;
  return {
    earlier: buildReorderFromInsertIndex(
      views,
      location,
      view.identityKey,
      earlier,
      includeFiles,
      registry,
    ),
    later: buildReorderFromInsertIndex(
      views,
      location,
      view.identityKey,
      later,
      includeFiles,
      registry,
    ),
  };
}

function resolveDockCandidate(
  identityKey: string,
  sourceLocation: DockDragSource,
  hit: DockHitTarget,
  layout: SpaceLayout,
  includeFiles: boolean,
  registry?: Pick<ViewRegistry, "get">,
): DockCommand | null {
  if (hit.kind === "workspace-float" || hit.kind.startsWith("resources-pane-float:")) {
    if (hit.floatingBounds) return { kind: "float-view", identityKey, bounds: hit.floatingBounds };
    if (sourceLocation.container === "floating") return null;
    return { kind: "float-view", identityKey };
  }
  if (hit.kind === "activity-tabs" || hit.kind === "activity-drop") {
    const views = layout.activity.extras.views;
    const targetIndex = layoutInsertIndex(views, hit);
    return sourceLocation.container === "activity"
      ? buildReorderFromInsertIndex(
          views,
          sourceLocation,
          identityKey,
          targetIndex,
          false,
          registry,
        )
      : { kind: "move-to-activity", identityKey, ...(targetIndex !== null ? { targetIndex } : {}) };
  }
  if (hit.kind === "resources-drop") {
    return { kind: "move-to-resources", identityKey, paneIndex: 0 };
  }
  const paneId = paneIdFromTabsZone(hit.kind);
  if (paneId !== null) {
    const panes = resourcePanes(layout.resources);
    const pane = panes.find((entry) => entry.id === paneId);
    if (!pane) return null;
    const paneIndex = panes.indexOf(pane);
    const targetIndex = layoutInsertIndex(pane.views, hit);
    const samePane =
      sourceLocation.container === "resources" &&
      sourcePane(layout, sourceLocation)?.id === pane.id;
    return samePane
      ? buildReorderFromInsertIndex(
          pane.views,
          sourceLocation,
          identityKey,
          targetIndex,
          includeFiles,
          registry,
        )
      : sourceLocation.container === "floating"
        ? {
            kind: "dock-back",
            identityKey,
            paneId: pane.id,
            ...(targetIndex !== null ? { targetIndex } : {}),
          }
        : {
            kind: "move-to-resources",
            identityKey,
            paneIndex,
            paneId: pane.id,
            ...(targetIndex !== null ? { targetIndex } : {}),
          };
  }
  const edge = paneEdgeFromZone(hit.kind);
  if (edge) {
    return { kind: "split-resources", identityKey, edge: edge.edge, targetPaneId: edge.paneId };
  }
  return null;
}

export function canTargetDockZone(
  viewRef: ViewRef,
  source: DockDragSource,
  kind: DockZoneKind,
  layout: SpaceLayout,
  registry: Pick<ViewRegistry, "get">,
) {
  const { identityKey } = viewRef;
  if (!sameSource(findViewLocation(layout, identityKey), source)) return false;
  if (kind === "activity-tabs" || kind === "activity-drop") {
    return source.container === "activity"
      ? !source.anchor && kind === "activity-tabs"
      : allowsViewContainer(viewRef, "activity", registry);
  }
  if (kind === "workspace-float" || kind.startsWith("resources-pane-float:")) {
    return (
      source.container !== "floating" &&
      (allowsViewContainer(viewRef, "resources", registry) ||
        allowsViewContainer(viewRef, "activity", registry))
    );
  }
  if (kind === "resources-drop" || paneIdFromTabsZone(kind) !== null) {
    return allowsViewContainer(viewRef, "resources", registry);
  }
  const edge = paneEdgeFromZone(kind);
  if (edge) {
    return (
      allowsViewContainer(viewRef, "resources", registry) &&
      resolveResourceSplitTarget(layout, identityKey, edge.paneId) !== null
    );
  }
  return false;
}

/** Returns keyboard and context-menu equivalents for drag-and-drop docking. */
export function getDockMoveActions(
  viewRef: ViewRef,
  sourceLocation: DockSourceLocation,
  layout: SpaceLayout,
  registry?: Pick<ViewRegistry, "get">,
  translate: MessageResolver = m,
): readonly DockMoveAction[] {
  const actions: DockMoveAction[] = [];
  const { identityKey } = viewRef;
  const pushIfAllowed = (id: DockMoveActionId, labelKey: string, command: DockCommand) => {
    if (opensView(sourceLocation)) {
      if (
        command.kind === "split-terminal" ||
        command.kind === "close-tab" ||
        command.kind === "reorder-tab" ||
        command.kind === "dock-back"
      )
        return;
      command = { ...command, openResource: viewRef.resource };
    }
    if (applyDockCommandToLayout(layout, command, registry) !== null) {
      const key =
        "paneId" in command && command.paneId !== undefined ? `${id}:${command.paneId}` : id;
      actions.push({ id, key, label: translate(labelKey), command });
    }
  };
  const panes = resourcePanes(layout.resources);

  if (sourceLocation.container === "floating") {
    pushIfAllowed("dock-back", msg("Dock back"), { kind: "dock-back", identityKey });
    for (const [index, pane] of panes.entries()) {
      if (index === 0) continue;
      pushIfAllowed("move-to-other-pane", msg("Dock into pane {index}", { index: index + 1 }), {
        kind: "dock-back",
        identityKey,
        paneId: pane.id,
      });
    }
  } else if (sourceLocation.container === "resources") {
    pushIfAllowed("move-to-activity", msg("Move to activity"), {
      kind: "move-to-activity",
      identityKey,
    });
    for (const [index, pane] of panes.entries()) {
      if (index === sourceLocation.paneIndex || pane.id === sourceLocation.paneId) continue;
      pushIfAllowed("move-to-other-pane", msg("Move to pane {index}", { index: index + 1 }), {
        kind: "move-to-resources",
        identityKey,
        paneIndex: index,
        paneId: pane.id,
      });
    }
  } else {
    pushIfAllowed("move-to-resources", msg("Move to resources"), {
      kind: "move-to-resources",
      identityKey,
      paneIndex: 0,
    });
    for (const [index, pane] of panes.entries()) {
      if (index === 0) continue;
      pushIfAllowed("move-to-other-pane", msg("Move to pane {index}", { index: index + 1 }), {
        kind: "move-to-resources",
        identityKey,
        paneIndex: index,
        paneId: pane.id,
      });
    }
  }

  if (sourceLocation.container !== "floating") {
    const target =
      sourceLocation.container === "activity" ? panes.find((pane) => pane.views.length) : undefined;
    if (
      resolveViewMetadata(viewRef.resource.kind, registry).splitAction === "spawn-terminal" &&
      sourceLocation.container === "resources"
    ) {
      pushIfAllowed("split-resources", msg("Split right"), {
        kind: "split-terminal",
        identityKey,
        edge: "right",
      });
      pushIfAllowed("split-resources-below", msg("Split down"), {
        kind: "split-terminal",
        identityKey,
        edge: "bottom",
      });
    } else {
      pushIfAllowed("split-resources", msg("Split right"), {
        kind: "split-resources",
        identityKey,
        edge: "right",
        ...(target && { targetPaneId: target.id }),
      });
      pushIfAllowed("split-resources-below", msg("Split down"), {
        kind: "split-resources",
        identityKey,
        edge: "bottom",
        ...(target && { targetPaneId: target.id }),
      });
    }
    pushIfAllowed("float-view", msg("Float"), { kind: "float-view", identityKey });
  }

  const views =
    sourceLocation.container === "activity"
      ? layout.activity.extras.views
      : sourceLocation.container === "floating"
        ? (layout.floating.find((pane) => pane.paneId === sourceLocation.paneId)?.viewGroup.views ??
          [])
        : (sourcePane(layout, sourceLocation)?.views ?? []);
  const sourceView = views.find((view) => view.identityKey === identityKey);
  if (sourceView) {
    const { earlier, later } = adjacentReorderCommands(sourceView, sourceLocation, views, registry);
    if (earlier) pushIfAllowed("move-tab-earlier", msg("Move tab earlier"), earlier);
    if (later) pushIfAllowed("move-tab-later", msg("Move tab later"), later);
  }

  pushIfAllowed("close", msg("Close"), {
    kind: "close-tab",
    location: sourceLocation,
    identityKey,
  });

  return actions;
}

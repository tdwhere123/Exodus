import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import {
  clampSplitRatio,
  closeViewInLayout,
  findViewLocation,
  findViewRefInLayout,
  normalizeResourcesPanes,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
  type ResourcesSplitOrientation,
  type SpaceLayout,
  type ViewGroup,
  type ViewRef,
} from "../spaceLayout";
import { allowsViewContainer, type ViewRegistry } from "../viewRegistry";
import type { DockHitTarget, DockZoneKind } from "./dockZones";

export type DockSourceLocation =
  | { readonly container: "activity" }
  | { readonly container: "resources"; readonly paneIndex: 0 | 1 };

export type DockCommand =
  | {
      readonly kind: "reorder-tab";
      readonly location: DockSourceLocation;
      readonly identityKey: string;
      readonly targetIndex: number;
      readonly includeFiles?: boolean;
    }
  | {
      readonly kind: "move-to-activity";
      readonly identityKey: string;
      readonly targetIndex?: number;
    }
  | {
      readonly kind: "move-to-resources";
      readonly identityKey: string;
      readonly paneIndex: 0 | 1;
      readonly targetIndex?: number;
    }
  | {
      readonly kind: "split-resources";
      readonly identityKey: string;
      readonly orientation?: ResourcesSplitOrientation;
      readonly ratio?: number;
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
  | "move-tab-earlier"
  | "move-tab-later"
  | "close";

export interface DockMoveAction {
  readonly id: DockMoveActionId;
  readonly label: string;
  readonly command: DockCommand;
}

function reorderInGroup(
  group: ViewGroup,
  { identityKey, targetIndex, includeFiles }: Extract<DockCommand, { kind: "reorder-tab" }>,
): ViewGroup | null {
  const moving = movingTabs(group.views, identityKey, includeFiles);
  if (moving.length === 0 || !Number.isFinite(targetIndex)) return null;
  const fromIndex = group.views.indexOf(moving[0]!);
  const rest = group.views.filter((view) => !moving.includes(view));
  const clamped = Math.max(0, Math.min(rest.length, Math.round(targetIndex)));
  if (clamped === fromIndex) return group;
  return { ...group, views: [...rest.slice(0, clamped), ...moving, ...rest.slice(clamped)] };
}

function movingTabs(views: readonly ViewRef[], identityKey: string, includeFiles = false) {
  const selected = views.find((view) => view.identityKey === identityKey);
  if (!selected) return [];
  return includeFiles && selected.resource.kind === "file"
    ? views.filter((view) => view.resource.kind === "file")
    : [selected];
}

function canSplitResources(layout: SpaceLayout, identityKey: string) {
  return (
    layout.resources.panes.length === 1 &&
    layout.resources.panes[0].views.some((view) => view.identityKey !== identityKey)
  );
}

function applySplitCommand(
  layout: SpaceLayout,
  view: ViewRef,
  command: Extract<DockCommand, { readonly kind: "split-resources" }>,
): SpaceLayout | null {
  if (!canSplitResources(layout, view.identityKey)) return null;
  const moved = placeViewInResourcesLayout(layout, view, 1, layout.resources.preferredWidthPx);
  return {
    ...moved,
    resources: {
      ...moved.resources,
      splitRatio: clampSplitRatio(command.ratio ?? layout.resources.splitRatio),
      splitOrientation: command.orientation ?? layout.resources.splitOrientation ?? "horizontal",
    },
  };
}

/**
 * Pure SpaceLayout reducer for drag-and-drop and keyboard/menu dock commands.
 * Returns `null` when disallowed by manifest containers or the 2-pane maximum.
 */
export function applyDockCommandToLayout(
  layout: SpaceLayout,
  command: DockCommand,
  registry?: Pick<ViewRegistry, "get">,
): SpaceLayout | null {
  if (command.kind === "reorder-tab") {
    if (command.location.container === "activity") {
      const next = reorderInGroup(layout.activity.extras, command);
      if (!next) return null;
      return next === layout.activity.extras
        ? layout
        : { ...layout, activity: { ...layout.activity, extras: next } };
    }
    const { paneIndex } = command.location;
    const pane = layout.resources.panes[paneIndex];
    if (!pane) return null;
    const next = reorderInGroup(pane, command);
    if (!next) return null;
    if (next === pane) return layout;
    return {
      ...layout,
      resources: {
        ...layout.resources,
        panes: normalizeResourcesPanes(
          layout.resources.panes.map((entry, idx) =>
            idx === paneIndex ? { ...entry, ...next } : entry,
          ),
        ),
      },
    };
  }

  if (command.kind === "close-tab") {
    const { location, identityKey } = command;
    return (
      closeViewInLayout(
        layout,
        location.container,
        identityKey,
        location.container === "resources" ? location.paneIndex : undefined,
      )?.layout ?? null
    );
  }

  const view = findViewRefInLayout(layout, command.identityKey);
  if (!view) return null;

  if (command.kind === "move-to-activity") {
    return allowsViewContainer(view, "activity", registry)
      ? placeViewInActivityLayout(layout, view, command.targetIndex)
      : null;
  }

  if (command.kind === "move-to-resources") {
    if (
      !allowsViewContainer(view, "resources", registry) ||
      !layout.resources.panes[command.paneIndex]
    )
      return null;
    return placeViewInResourcesLayout(
      layout,
      view,
      command.paneIndex,
      layout.resources.preferredWidthPx,
      command.targetIndex,
    );
  }

  return allowsViewContainer(view, "resources", registry)
    ? applySplitCommand(layout, view, command)
    : null;
}

function buildReorderFromInsertIndex(
  views: readonly ViewRef[],
  location: DockSourceLocation,
  identityKey: string,
  insertIndex: number | null,
  includeFiles = false,
): DockCommand | null {
  if (insertIndex === null) return null;
  const moving = movingTabs(views, identityKey, includeFiles);
  const fromIndex = moving.length ? views.indexOf(moving[0]!) : -1;
  if (fromIndex === -1) return null;
  const targetIndex = views.slice(0, insertIndex).filter((view) => !moving.includes(view)).length;
  return targetIndex === fromIndex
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
  sourceLocation: DockSourceLocation,
  hit: DockHitTarget,
  layout: SpaceLayout,
  registry?: Pick<ViewRegistry, "get">,
  includeFiles = false,
): DockCommand | null {
  const { identityKey } = viewRef;
  const location = findViewLocation(layout, identityKey);
  if (
    location?.container !== sourceLocation.container ||
    (location.container === "resources" &&
      sourceLocation.container === "resources" &&
      location.paneIndex !== sourceLocation.paneIndex)
  )
    return null;
  const command = resolveDockCandidate(identityKey, sourceLocation, hit, layout, includeFiles);
  return command && applyDockCommandToLayout(layout, command, registry) ? command : null;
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
) {
  const firstFile =
    location.container === "resources"
      ? views.find((entry) => entry.resource.kind === "file")
      : undefined;
  const visible = firstFile
    ? views.filter((entry) => entry === firstFile || entry.resource.kind !== "file")
    : views;
  const includeFiles = firstFile !== undefined && view.resource.kind === "file";
  const index = visible.indexOf(includeFiles ? firstFile : view);
  if (index < 0) return { earlier: null, later: null };
  const previous = visible[index - 1];
  const afterNext = visible[index + 2];
  const earlier = previous ? views.indexOf(previous) : null;
  const later =
    index + 1 >= visible.length ? null : afterNext ? views.indexOf(afterNext) : views.length;
  return {
    earlier: buildReorderFromInsertIndex(views, location, view.identityKey, earlier, includeFiles),
    later: buildReorderFromInsertIndex(views, location, view.identityKey, later, includeFiles),
  };
}

function resolveDockCandidate(
  identityKey: string,
  sourceLocation: DockSourceLocation,
  hit: DockHitTarget,
  layout: SpaceLayout,
  includeFiles: boolean,
): DockCommand | null {
  if (hit.kind === "activity-tabs" || hit.kind === "activity-drop") {
    const views = layout.activity.extras.views;
    const targetIndex = layoutInsertIndex(views, hit);
    return sourceLocation.container === "activity"
      ? buildReorderFromInsertIndex(views, sourceLocation, identityKey, targetIndex)
      : { kind: "move-to-activity", identityKey, ...(targetIndex !== null ? { targetIndex } : {}) };
  }
  if (hit.kind === "resources-drop") {
    return { kind: "move-to-resources", identityKey, paneIndex: 0 };
  }
  if (hit.kind === "resources-pane-0-tabs" || hit.kind === "resources-pane-1-tabs") {
    const paneIndex: 0 | 1 = hit.kind === "resources-pane-0-tabs" ? 0 : 1;
    const pane = layout.resources.panes[paneIndex];
    if (!pane) return null;
    const targetIndex = layoutInsertIndex(pane.views, hit);
    return sourceLocation.container === "resources" && sourceLocation.paneIndex === paneIndex
      ? buildReorderFromInsertIndex(
          pane.views,
          sourceLocation,
          identityKey,
          targetIndex,
          includeFiles,
        )
      : {
          kind: "move-to-resources",
          identityKey,
          paneIndex,
          ...(targetIndex !== null ? { targetIndex } : {}),
        };
  }
  return {
    kind: "split-resources",
    identityKey,
    orientation: hit.kind === "resources-split-bottom" ? "vertical" : "horizontal",
  };
}

export function canTargetDockZone(
  viewRef: ViewRef,
  source: DockSourceLocation,
  kind: DockZoneKind,
  layout: SpaceLayout,
  registry: Pick<ViewRegistry, "get">,
) {
  const { identityKey } = viewRef;
  switch (kind) {
    case "activity-tabs":
    case "activity-drop":
      return source.container === "activity"
        ? kind === "activity-tabs"
        : allowsViewContainer(viewRef, "activity", registry);
    case "resources-drop":
    case "resources-pane-0-tabs":
    case "resources-pane-1-tabs":
      return allowsViewContainer(viewRef, "resources", registry);
    case "resources-split-end":
    case "resources-split-bottom":
      return (
        allowsViewContainer(viewRef, "resources", registry) &&
        canSplitResources(layout, identityKey)
      );
  }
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
    if (applyDockCommandToLayout(layout, command, registry) !== null) {
      actions.push({ id, label: translate(labelKey), command });
    }
  };

  if (sourceLocation.container === "resources") {
    pushIfAllowed("move-to-activity", msg("Move to Activity"), {
      kind: "move-to-activity",
      identityKey,
    });
    if (layout.resources.panes.length === 2) {
      pushIfAllowed("move-to-other-pane", msg("Move to other pane"), {
        kind: "move-to-resources",
        identityKey,
        paneIndex: sourceLocation.paneIndex === 0 ? 1 : 0,
      });
    }
  } else {
    pushIfAllowed("move-to-resources", msg("Move to Resources"), {
      kind: "move-to-resources",
      identityKey,
      paneIndex: 0,
    });
    if (layout.resources.panes.length === 2) {
      pushIfAllowed("move-to-other-pane", msg("Move to other pane"), {
        kind: "move-to-resources",
        identityKey,
        paneIndex: 1,
      });
    }
  }

  pushIfAllowed("split-resources", msg("Split pane to the side"), {
    kind: "split-resources",
    identityKey,
    orientation: "horizontal",
  });
  pushIfAllowed("split-resources-below", msg("Split pane below"), {
    kind: "split-resources",
    identityKey,
    orientation: "vertical",
  });

  const views =
    sourceLocation.container === "activity"
      ? layout.activity.extras.views
      : (layout.resources.panes[sourceLocation.paneIndex]?.views ?? []);
  const sourceView = views.find((view) => view.identityKey === identityKey);
  if (sourceView) {
    const { earlier, later } = adjacentReorderCommands(sourceView, sourceLocation, views);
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

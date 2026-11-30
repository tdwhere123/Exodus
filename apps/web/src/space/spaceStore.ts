import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { applyDockCommandToLayout, type DockCommand } from "./dock/dockCommands";
import { EXODUS_VIEW_MANIFESTS } from "./exodusViewManifests";
import {
  activateViewInLayout,
  clampResourcesWidth,
  clampSplitRatio,
  closeViewInLayout,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_SPACE_ID,
  getActiveResourceView,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
  type ResourcePresentation,
  type SpaceLayout,
  type SpaceRecord,
  type ViewRef,
} from "./spaceLayout";
import { createSpaceLayoutAdmission } from "./spaceLayoutCodec";
import {
  createSpacePersistence,
  resolveBrowserSpaceStorage,
  type SpaceStorageLike,
} from "./spacePersistence";
import {
  allowsViewContainer,
  createViewRegistry,
  resolvePreferredResourcesWidth,
  type AnyViewManifest,
  type ContainerKind,
  type ViewRegistry,
} from "./viewRegistry";

export const SPACES_STORAGE_KEY = "exodus:spaces:v1";
export const DISABLED_VIEWS_STORAGE_KEY = "exodus:disabled-views:v1";

export type StorageLike = SpaceStorageLike;
export type CreateSpaceMode = "default" | "blank" | "duplicate";

export interface CreateSpaceOptions {
  readonly name: string;
  readonly mode: CreateSpaceMode;
  readonly sourceSpaceId?: string;
  readonly activate?: boolean;
}

export interface TemporaryLayerEntry {
  readonly layout: SpaceLayout;
  readonly presentation: ResourcePresentation;
  readonly label?: string;
}

export interface SpaceStoreSnapshot {
  readonly spaces: readonly SpaceRecord[];
  readonly activeSpaceId: string;
  readonly activeSpace: SpaceRecord;
  readonly temporaryStack: readonly TemporaryLayerEntry[];
  readonly temporaryStacksBySpaceId: ReadonlyMap<string, readonly TemporaryLayerEntry[]>;
  readonly effectiveLayout: SpaceLayout;
  readonly effectivePresentation: ResourcePresentation;
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly revision: number;
}

export interface SpaceStoreOptions {
  readonly storage?: StorageLike | null;
  readonly persistDebounceMs?: number;
  readonly viewManifests?: readonly AnyViewManifest[];
}

export interface SpaceStore {
  readonly registry: ViewRegistry;
  getSnapshot(): SpaceStoreSnapshot;
  subscribe(listener: () => void): () => void;
  switchSpace(spaceId: string): boolean;
  createSpace(options: CreateSpaceOptions): SpaceRecord;
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  restoreDefaultSpace(): void;
  updateSavedLayout(updater: (layout: SpaceLayout) => SpaceLayout): void;
  applyDockCommand(command: DockCommand, expectedRevision?: number): boolean;
  addViewToResources(resource: ResourceRef, paneIndex?: 0 | 1): boolean;
  setResourcesSplitRatio(ratio: number, expectedRevision?: number): void;
  commitResourcesWidth(revision: number, preferredWidthPx: number): boolean;
  pushTemporaryLayer(
    layout: SpaceLayout,
    presentation?: ResourcePresentation,
    label?: string,
  ): void;
  openResourceInTemporaryLayer(
    resource: ResourceRef,
    options?: {
      readonly container?: "activity" | "resources";
      readonly presentation?: ResourcePresentation;
      readonly label?: string;
      readonly paneIndex?: 0 | 1;
    },
  ): boolean;
  openFocusMode(resource?: ResourceRef, label?: string): boolean;
  popTemporaryLayer(): boolean;
  clearTemporaryLayers(): void;
  pinTemporaryToSaved(): boolean;
  activateView(
    group: "activity" | "resources",
    identityKey: string | null,
    paneIndex?: 0 | 1,
  ): void;
  closeView(
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: 0 | 1,
  ): void;
  toggleNavigationExpanded(): void;
  setResourcesCollapsed(collapsed: boolean): void;
  setViewKindEnabled(kind: ResourceRefKind, enabled: boolean): boolean;
  flushPersistence(): void;
  dispose(): void;
}

function defaultSpaceRecord(): SpaceRecord {
  return {
    id: DEFAULT_SPACE_ID,
    name: m(msg("Default")),
    isDefault: true,
    saved: createDefaultSpaceLayout(),
  };
}

function nextCustomSpaceId(spaces: readonly SpaceRecord[]): string {
  const used = new Set(spaces.map((space) => space.id));
  let index = 1;
  while (used.has(`space-${index}`)) index += 1;
  return `space-${index}`;
}

export function createSpaceStore(options?: SpaceStoreOptions): SpaceStore {
  const persistence = createSpacePersistence({
    storage: options?.storage === undefined ? resolveBrowserSpaceStorage() : options.storage,
    spacesKey: SPACES_STORAGE_KEY,
    overridesKey: DISABLED_VIEWS_STORAGE_KEY,
    debounceMs: options?.persistDebounceMs ?? 150,
  });
  const listeners = new Set<() => void>();

  let spaces: SpaceRecord[] = [defaultSpaceRecord()];
  let activeSpaceId = DEFAULT_SPACE_ID;
  let temporaryStacksBySpaceId = new Map<string, readonly TemporaryLayerEntry[]>();
  let viewAvailabilityOverrides: Partial<Record<ResourceRefKind, boolean>> = {};
  const registry = createViewRegistry(
    options?.viewManifests,
    (kind) => viewAvailabilityOverrides[kind],
  );
  let revision = 1;

  const allowsContainer = (view: ViewRef, container: ContainerKind) =>
    allowsViewContainer(view, container, registry);
  const { decodeCollection, requireLayout } = createSpaceLayoutAdmission(allowsContainer);

  const loadedSpaces = persistence.loadSpaces(decodeCollection);
  if (loadedSpaces.decoded) {
    spaces = [...loadedSpaces.decoded.spaces];
    activeSpaceId = loadedSpaces.decoded.activeSpaceId;
  }
  const loadedOverrides = persistence.loadViewOverrides();
  if (loadedOverrides) viewAvailabilityOverrides = { ...loadedOverrides };

  const buildSnapshot = (): SpaceStoreSnapshot => {
    const activeSpace =
      spaces.find((space) => space.id === activeSpaceId) ??
      spaces.find((space) => space.id === DEFAULT_SPACE_ID) ??
      spaces[0]!;
    const stack = temporaryStacksBySpaceId.get(activeSpace.id) ?? [];
    const top = stack.at(-1);
    return {
      spaces,
      activeSpaceId: activeSpace.id,
      activeSpace,
      temporaryStack: stack,
      temporaryStacksBySpaceId,
      effectiveLayout: top?.layout ?? activeSpace.saved,
      effectivePresentation: top?.presentation ?? "dock",
      viewAvailabilityOverrides,
      revision,
    };
  };

  let snapshot = buildSnapshot();

  const commit = (persistSpaces: boolean) => {
    revision += 1;
    snapshot = buildSnapshot();
    if (persistSpaces) {
      persistence.scheduleSpacesSave(
        () => ({ version: 2, activeSpaceId, spaces }),
        decodeCollection,
      );
    }
    for (const listener of listeners) listener();
  };

  const setTemporaryStack = (spaceId: string, stack: readonly TemporaryLayerEntry[]) => {
    temporaryStacksBySpaceId = new Map(temporaryStacksBySpaceId);
    if (stack.length > 0) temporaryStacksBySpaceId.set(spaceId, stack);
    else temporaryStacksBySpaceId.delete(spaceId);
  };

  const replaceSavedLayout = (spaceId: string, saved: SpaceLayout) => {
    spaces = spaces.map((space) => (space.id === spaceId ? { ...space, saved } : space));
  };

  const saveLayoutDirectly = (layout: SpaceLayout, clearTemporary = false) => {
    const { activeSpaceId, temporaryStack } = snapshot;
    replaceSavedLayout(activeSpaceId, requireLayout(layout));
    if (clearTemporary && temporaryStack.length > 0) setTemporaryStack(activeSpaceId, []);
    commit(true);
  };

  const pushTemporaryLayer = (
    layout: SpaceLayout,
    presentation: ResourcePresentation = "dock",
    label?: string,
  ) => {
    const nextLayout = requireLayout(layout, presentation);
    setTemporaryStack(snapshot.activeSpaceId, [
      ...snapshot.temporaryStack,
      { layout: nextLayout, presentation, ...(label ? { label } : {}) },
    ]);
    commit(false);
  };

  const popTemporaryLayer = () => {
    if (snapshot.temporaryStack.length === 0) return false;
    setTemporaryStack(snapshot.activeSpaceId, snapshot.temporaryStack.slice(0, -1));
    commit(false);
    return true;
  };

  const updateCurrentLayerLayout = (updater: (layout: SpaceLayout) => SpaceLayout) => {
    const active = snapshot.activeSpace;
    const stack = snapshot.temporaryStack;
    const nextLayout = updater(snapshot.effectiveLayout);
    if (nextLayout === snapshot.effectiveLayout) return;
    const top = stack.at(-1);
    if (top) {
      setTemporaryStack(active.id, [...stack.slice(0, -1), { ...top, layout: nextLayout }]);
      commit(false);
      return;
    }
    replaceSavedLayout(active.id, nextLayout);
    commit(true);
  };

  const openResource = (
    resource: ResourceRef,
    {
      container = "resources",
      presentation = "dock",
      label,
      paneIndex = 0,
    }: NonNullable<Parameters<SpaceStore["openResourceInTemporaryLayer"]>[1]> = {},
  ) => {
    const view = createViewRef(resource);
    if (!allowsContainer(view, container)) return false;
    if (
      container === "resources" &&
      presentation !== "dock" &&
      !allowsContainer(view, presentation)
    ) {
      return false;
    }
    const current = snapshot.effectiveLayout;
    const next =
      container === "resources"
        ? placeViewInResourcesLayout(
            current,
            view,
            paneIndex,
            resolvePreferredResourcesWidth(view, registry, current.resources.preferredWidthPx),
          )
        : placeViewInActivityLayout(current, view);
    pushTemporaryLayer(next, presentation, label);
    return true;
  };

  const closeView = (
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: 0 | 1,
  ) => {
    let next = snapshot.effectiveLayout;
    let becameEmpty = false;
    for (const key of typeof keys === "string" ? [keys] : keys) {
      const result = closeViewInLayout(next, group, key, paneIndex);
      if (!result) continue;
      next = result.layout;
      becameEmpty = result.becameEmpty;
    }
    if (next === snapshot.effectiveLayout) return false;
    if (!becameEmpty || !popTemporaryLayer()) updateCurrentLayerLayout(() => next);
    return true;
  };

  const updateResources = (
    updater: (resources: SpaceLayout["resources"]) => SpaceLayout["resources"],
  ) =>
    updateCurrentLayerLayout((layout) => {
      const nextResources = updater(layout.resources);
      return nextResources === layout.resources ? layout : { ...layout, resources: nextResources };
    });

  const appendCustomSpace = (name: string, saved: SpaceLayout, activate = true): SpaceRecord => {
    const record: SpaceRecord = { id: nextCustomSpaceId(spaces), name, isDefault: false, saved };
    spaces = [...spaces, record];
    if (activate) activeSpaceId = record.id;
    commit(true);
    return record;
  };

  return {
    registry,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    switchSpace: (spaceId) => {
      if (!spaces.some((space) => space.id === spaceId)) return false;
      if (activeSpaceId === spaceId) return true;
      activeSpaceId = spaceId;
      commit(true);
      return true;
    },
    createSpace: ({ name, mode, sourceSpaceId, activate = true }) => {
      const source =
        (sourceSpaceId ? spaces.find((space) => space.id === sourceSpaceId) : undefined) ??
        snapshot.activeSpace;
      const saved =
        mode === "blank"
          ? createBlankSpaceLayout()
          : mode === "duplicate"
            ? source.saved
            : createDefaultSpaceLayout();
      return appendCustomSpace(name.trim() || m(msg("Space")), saved, activate);
    },
    renameSpace: (spaceId, name) => {
      const trimmed = name.trim();
      const target = spaces.find((space) => space.id === spaceId);
      if (!trimmed || !target || target.isDefault) return false;
      if (target.name === trimmed) return true;
      spaces = spaces.map((space) => (space.id === spaceId ? { ...space, name: trimmed } : space));
      commit(true);
      return true;
    },
    duplicateSpace: (spaceId, name) => {
      const source = spaces.find((space) => space.id === spaceId);
      if (!source) return null;
      return appendCustomSpace(
        name?.trim() || m(msg("{name} copy", { name: source.name })),
        source.saved,
      );
    },
    deleteSpace: (spaceId) => {
      const target = spaces.find((space) => space.id === spaceId);
      if (!target || target.isDefault || target.id === DEFAULT_SPACE_ID) return false;
      spaces = spaces.filter((space) => space.id !== spaceId);
      setTemporaryStack(spaceId, []);
      if (activeSpaceId === spaceId) activeSpaceId = DEFAULT_SPACE_ID;
      commit(true);
      return true;
    },
    restoreDefaultSpace: () => {
      replaceSavedLayout(DEFAULT_SPACE_ID, createDefaultSpaceLayout());
      setTemporaryStack(DEFAULT_SPACE_ID, []);
      persistence.unblock();
      activeSpaceId = DEFAULT_SPACE_ID;
      commit(true);
    },
    updateSavedLayout: (updater) => {
      const nextLayout = updater(snapshot.activeSpace.saved);
      if (nextLayout !== snapshot.activeSpace.saved) saveLayoutDirectly(nextLayout);
    },
    applyDockCommand: (command, expectedRevision = revision) => {
      if (expectedRevision !== revision) return false;
      if (command.kind === "close-tab") {
        return closeView(
          command.location.container,
          command.identityKey,
          command.location.container === "resources" ? command.location.paneIndex : undefined,
        );
      }
      const next = applyDockCommandToLayout(snapshot.effectiveLayout, command, registry);
      if (!next || next === snapshot.effectiveLayout) return false;
      saveLayoutDirectly(next, true);
      return true;
    },
    addViewToResources: (resource, paneIndex = 0) => {
      const view = createViewRef(resource);
      if (!allowsContainer(view, "resources")) return false;
      const width = resolvePreferredResourcesWidth(
        view,
        registry,
        snapshot.effectiveLayout.resources.preferredWidthPx,
      );
      saveLayoutDirectly(
        placeViewInResourcesLayout(snapshot.effectiveLayout, view, paneIndex, width),
        true,
      );
      return true;
    },
    setResourcesSplitRatio: (ratio, expectedRevision = revision) => {
      if (
        expectedRevision !== revision ||
        snapshot.effectiveLayout.resources.panes.length !== 2 ||
        !Number.isFinite(ratio)
      )
        return;
      const splitRatio = clampSplitRatio(ratio);
      updateResources((res) => (res.splitRatio === splitRatio ? res : { ...res, splitRatio }));
    },
    commitResourcesWidth: (expectedRevision, widthPx) => {
      if (expectedRevision !== revision || !Number.isFinite(widthPx) || widthPx <= 0) return false;
      const preferredWidthPx = clampResourcesWidth(widthPx, 0);
      updateResources((res) =>
        res.preferredWidthPx === preferredWidthPx ? res : { ...res, preferredWidthPx },
      );
      return true;
    },
    pushTemporaryLayer,
    openResourceInTemporaryLayer: openResource,
    openFocusMode: (resource, label) => {
      if (resource) {
        return openResource(resource, { presentation: "focus", ...(label ? { label } : {}) });
      }
      const activeResource = getActiveResourceView(snapshot.effectiveLayout.resources);
      if (activeResource && !allowsContainer(activeResource, "focus")) return false;
      pushTemporaryLayer(snapshot.effectiveLayout, "focus", label);
      return true;
    },
    popTemporaryLayer,
    clearTemporaryLayers: () => {
      if (snapshot.temporaryStack.length === 0) return;
      setTemporaryStack(snapshot.activeSpace.id, []);
      commit(false);
    },
    pinTemporaryToSaved: () => {
      if (snapshot.temporaryStack.length === 0) return false;
      saveLayoutDirectly(snapshot.effectiveLayout, true);
      return true;
    },
    activateView: (group, identityKey, paneIndex) =>
      updateCurrentLayerLayout((layout) =>
        activateViewInLayout(layout, group, identityKey, paneIndex, (view, width) =>
          resolvePreferredResourcesWidth(view, registry, width),
        ),
      ),
    closeView,
    toggleNavigationExpanded: () =>
      updateCurrentLayerLayout((layout) => ({
        ...layout,
        navigation: { ...layout.navigation, expanded: !layout.navigation.expanded },
      })),
    setResourcesCollapsed: (collapsed) => {
      if (collapsed && snapshot.effectivePresentation === "focus" && popTemporaryLayer()) return;
      updateResources((res) => (res.collapsed === collapsed ? res : { ...res, collapsed }));
    },
    setViewKindEnabled: (kind, enabled) => {
      if (registry.get(kind)?.disableable === false) return registry.isEnabled(kind) === enabled;
      if (viewAvailabilityOverrides[kind] === enabled) return true;
      viewAvailabilityOverrides = { ...viewAvailabilityOverrides, [kind]: enabled };
      persistence.saveViewOverrides(viewAvailabilityOverrides);
      commit(false);
      return true;
    },
    flushPersistence: persistence.flush,
    dispose: () => {
      persistence.dispose();
      listeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore({
  viewManifests: EXODUS_VIEW_MANIFESTS,
});

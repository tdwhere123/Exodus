import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";

import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { applyDockCommandToLayout, type DockCommand } from "./dock/dockCommands";
import {
  activityConversationId,
  clampResourcesWidth,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_SPACE_ID,
  findViewLocation,
  getActivePaneView,
  getActiveResourceView,
  getSelectedGroupView,
  resourcePanes,
  visiblePaneConversationId,
  type FloatingBounds,
  type MergeableSpaceDocument,
  type ResourcePresentation,
  type SpaceLayout,
  type SpaceRecord,
  type ViewRef,
} from "./spaceLayout";
import {
  activateViewInLayout,
  closeViewInLayout,
  focusFloatingPane,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
  setSplitRatioInLayout,
  updateFloatingPane,
} from "./layout/resourceTree";
import { createSpaceLayoutAdmission } from "./spaceLayoutCodec";
import { openViewInPaneLayout, type PaneDestination } from "./layout/viewPlacement";
import {
  createSpacePersistence,
  resolveBrowserSpaceStorage,
  type SpaceStorageLike,
} from "./persistence/spacePersistence";
import {
  createSpaceLayoutSync,
  type SpaceLayoutServerPort,
  type SpaceLayoutSync,
} from "./persistence/spaceLayoutSync";
import type {
  LocalLayoutRecoveryCopy,
  SpaceLayoutConflict,
} from "./persistence/spaceLayoutRecovery";
import {
  allowsViewContainer,
  createViewRegistry,
  describeResourceTitle,
  resolvePreferredResourcesWidth,
  type AnyViewManifest,
  type ContainerKind,
  type ViewRegistry,
} from "./viewRegistry";

export type {
  SpaceLayoutServerDocument,
  SpaceLayoutServerPort,
  SpaceLayoutServerPutResult,
  SpaceLayoutSync,
} from "./persistence/spaceLayoutSync";
export type {
  LocalLayoutRecoveryCopy,
  SpaceLayoutConflict,
} from "./persistence/spaceLayoutRecovery";

export const SPACES_STORAGE_KEY = "exodus:spaces:v1";
export const DISABLED_VIEWS_STORAGE_KEY = "exodus:disabled-views:v1";

export type StorageLike = SpaceStorageLike;
export interface CreateSpaceOptions {
  readonly name: string;
  readonly mode: "default" | "blank" | "duplicate" | "current";
  readonly sourceSpaceId?: string;
  readonly activate?: boolean;
}

export interface TemporaryLayerEntry {
  readonly layout: SpaceLayout;
  readonly presentation: ResourcePresentation;
  readonly label?: string;
  /** A temporary timeline can move out of activity without changing which layer owns Back. */
  readonly openedTimelineKey?: string;
  readonly returnFocusKey?: string;
}

export interface SpaceStoreSnapshot {
  readonly spaces: readonly SpaceRecord[];
  readonly activeSpaceId: string;
  readonly activeSpace: SpaceRecord;
  readonly temporaryStack: readonly TemporaryLayerEntry[];
  readonly temporaryStacksBySpaceId: ReadonlyMap<string, readonly TemporaryLayerEntry[]>;
  readonly effectiveLayout: SpaceLayout;
  readonly effectivePresentation: ResourcePresentation;
  /** View-local command context. The explicit interaction target stays outside Space. */
  readonly viewConversationId: ConversationId | null;
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly revision: number;
  readonly layoutConflict: SpaceLayoutConflict | null;
  readonly localRecovery: MergeableSpaceDocument | null;
  readonly localRecoveries: readonly LocalLayoutRecoveryCopy[];
  readonly heldRecoveryId: string | null;
  readonly layoutRecoveryFeedback: "saved" | "failed" | "checking" | null;
  readonly layoutSync: SpaceLayoutSync;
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
  focusConversationView(identityKey: string | null): void;
  createSpace(options: CreateSpaceOptions): SpaceRecord;
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  restoreDefaultSpace(): void;
  updateSavedLayout(updater: (layout: SpaceLayout) => SpaceLayout): void;
  applyDockCommand(command: DockCommand, expectedRevision?: number): boolean;
  addViewToResources(resource: ResourceRef, paneIndex?: number): boolean;
  openViewInPane(resource: ResourceRef, target: PaneDestination): boolean;
  setSplitRatio(splitId: string, ratio: number, expectedRevision?: number): void;
  updateFloatingBounds(paneId: string, bounds: FloatingBounds): void;
  setFloatingMinimized(paneId: string, minimized: boolean): void;
  setFloatingPinned(paneId: string, pinned: boolean): void;
  focusFloating(paneId: string): void;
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
      readonly paneIndex?: number;
    },
  ): boolean;
  openFocusMode(resource?: ResourceRef, label?: string): boolean;
  popTemporaryLayer(): boolean;
  clearTemporaryLayers(): void;
  pinTemporaryToSaved(): boolean;
  activateView(
    group: "activity" | "resources",
    identityKey: string | null,
    paneIndex?: number,
  ): void;
  closeView(
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: number,
  ): void;
  toggleNavigationExpanded(): void;
  setResourcesCollapsed(collapsed: boolean): void;
  setViewKindEnabled(kind: ResourceRefKind, enabled: boolean): boolean;
  flushPersistence(): void;
  keepLocalLayout(): boolean;
  chooseSavedLayout(): boolean;
  openLocalRecovery(id?: string): boolean;
  confirmOpenLocalRecovery(): boolean;
  replaceSharedLayout(): boolean;
  attachServer(port: SpaceLayoutServerPort | null): () => void;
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
  const storage = options?.storage === undefined ? resolveBrowserSpaceStorage() : options.storage;
  const persistence = createSpacePersistence({
    storage,
    spacesKey: SPACES_STORAGE_KEY,
    overridesKey: DISABLED_VIEWS_STORAGE_KEY,
    debounceMs: options?.persistDebounceMs ?? 150,
  });
  const listeners = new Set<() => void>();

  let spaces: SpaceRecord[] = [defaultSpaceRecord()];
  let activeSpaceId = DEFAULT_SPACE_ID;
  let focusedPaneKey: string | null = null;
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

  const sync = createSpaceLayoutSync({
    storage,
    canSave: () => {
      const raw = storage?.getItem(SPACES_STORAGE_KEY) ?? null;
      return raw === null || decodeCollection(raw) !== null;
    },
    currentDocument: (): MergeableSpaceDocument => {
      const viewOverrides: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(viewAvailabilityOverrides)) {
        if (typeof value === "boolean") viewOverrides[key] = value;
      }
      return { activeSpaceId, spaces, viewOverrides };
    },
    installDocument: (document, overrides, persistOverrides) => {
      spaces = [...document.spaces];
      activeSpaceId = document.activeSpaceId;
      if (overrides !== undefined) {
        viewAvailabilityOverrides = overrides;
        if (persistOverrides) persistence.saveViewOverrides(viewAvailabilityOverrides);
      }
    },
    commitRemote: () => commit(true),
    writeLocalDocument: () => {
      persistence.scheduleSpacesSave(
        () => ({ version: 3 as const, activeSpaceId, spaces }),
        decodeCollection,
      );
      persistence.saveViewOverrides(viewAvailabilityOverrides);
      notify();
    },
    notify,
  });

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
    const effectiveLayout = top?.layout ?? activeSpace.saved;
    const effectivePresentation = top?.presentation ?? "dock";
    const focused =
      focusedPaneKey === null
        ? null
        : visiblePaneConversationId(effectiveLayout, effectivePresentation, focusedPaneKey);
    if (focused === null) focusedPaneKey = null;
    return {
      spaces,
      activeSpaceId: activeSpace.id,
      activeSpace,
      temporaryStack: stack,
      temporaryStacksBySpaceId,
      effectiveLayout,
      effectivePresentation,
      viewConversationId: focused ?? activityConversationId(effectiveLayout),
      viewAvailabilityOverrides,
      revision,
      ...sync.getSnapshot(),
    };
  };

  let snapshot = buildSnapshot();
  sync.listenToRecoveryStorage();

  function notify(bumpRevision = true) {
    if (snapshot.activeSpaceId !== activeSpaceId) focusedPaneKey = null;
    if (bumpRevision) revision += 1;
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  }

  const commit = (persistSpaces: boolean) => {
    if (persistSpaces) {
      persistence.scheduleSpacesSave(
        () => ({ version: 3 as const, activeSpaceId, spaces }),
        decodeCollection,
      );
      sync.onLocalLayoutChange();
    }
    notify();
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
    openedTimelineKey?: string,
  ) => {
    const nextLayout = requireLayout(layout, presentation);
    const returnFocusKey = focusedPaneKey;
    if (activityConversationId(nextLayout) !== activityConversationId(snapshot.effectiveLayout))
      focusedPaneKey = null;
    setTemporaryStack(snapshot.activeSpaceId, [
      ...snapshot.temporaryStack,
      {
        layout: nextLayout,
        presentation,
        ...(label ? { label } : {}),
        ...(openedTimelineKey && { openedTimelineKey }),
        ...(returnFocusKey && { returnFocusKey }),
      },
    ]);
    commit(false);
  };

  const popTemporaryLayer = () => {
    if (snapshot.temporaryStack.length === 0) return false;
    focusedPaneKey = snapshot.temporaryStack.at(-1)?.returnFocusKey ?? null;
    setTemporaryStack(snapshot.activeSpaceId, snapshot.temporaryStack.slice(0, -1));
    commit(false);
    return true;
  };

  function selectConversationView(layout: SpaceLayout, key: string | null) {
    if (key === null || getSelectedGroupView(layout.activity.extras)?.identityKey === key) {
      if (key !== null && activityConversationId(layout) === null) return false;
      if (focusedPaneKey === null) return false;
      focusedPaneKey = null;
      return true;
    }
    if (
      key === focusedPaneKey ||
      !visiblePaneConversationId(layout, snapshot.effectivePresentation, key)
    )
      return false;
    focusedPaneKey = key;
    return true;
  }

  const updateCurrentLayerLayout = (
    updater: (layout: SpaceLayout) => SpaceLayout,
    focusKey?: string | null,
  ) => {
    const active = snapshot.activeSpace;
    const stack = snapshot.temporaryStack;
    const nextLayout = updater(snapshot.effectiveLayout);
    const changedFocus = focusKey !== undefined && selectConversationView(nextLayout, focusKey);
    if (nextLayout === snapshot.effectiveLayout) {
      if (changedFocus) notify();
      return;
    }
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
    pushTemporaryLayer(
      next,
      presentation,
      label ?? describeResourceTitle(resource, m),
      container === "activity" &&
        resource.kind === "conversation" &&
        resource.presentation !== "composer"
        ? view.identityKey
        : undefined,
    );
    return true;
  };

  const closeView = (
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: number,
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
    const owner = snapshot.temporaryStack.at(-1)?.openedTimelineKey;
    if (owner) {
      if (!findViewLocation(next, owner)) return popTemporaryLayer();
    } else if (becameEmpty && popTemporaryLayer()) return true;
    // Closing the focused tab selects its successor in the same surviving pane.
    const focused = focusedPaneKey && findViewLocation(snapshot.effectiveLayout, focusedPaneKey);
    const successor =
      focused && focused.container === "resources"
        ? resourcePanes(next.resources).find((pane) => pane.id === focused.paneId)?.activeKey
        : undefined;
    updateCurrentLayerLayout(() => next, successor);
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
    focusConversationView: (key) => {
      if (selectConversationView(snapshot.effectiveLayout, key)) notify();
    },
    switchSpace: (spaceId) => {
      if (!spaces.some((space) => space.id === spaceId)) return false;
      if (activeSpaceId === spaceId) return true;
      activeSpaceId = spaceId;
      commit(true);
      return true;
    },
    createSpace: ({ name, mode, sourceSpaceId, activate = true }) => {
      const title = name.trim() || m(msg("Space"));
      // Capture the visible arrangement without pinning temporary layers in the source space.
      if (mode === "current") return appendCustomSpace(title, snapshot.effectiveLayout, activate);
      const source =
        (sourceSpaceId ? spaces.find((space) => space.id === sourceSpaceId) : undefined) ??
        snapshot.activeSpace;
      const saved =
        mode === "blank"
          ? createBlankSpaceLayout()
          : mode === "duplicate"
            ? source.saved
            : createDefaultSpaceLayout();
      return appendCustomSpace(title, saved, activate);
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
        const location = command.location;
        if (location.container === "floating") return closeView("resources", command.identityKey);
        return closeView(
          location.container,
          command.identityKey,
          location.container === "resources" ? location.paneIndex : undefined,
        );
      }
      const next = applyDockCommandToLayout(snapshot.effectiveLayout, command, registry);
      if (!next || next === snapshot.effectiveLayout) return false;
      // Temporary float, dock, and split stay on the current layer. Only pinTemporaryToSaved writes it.
      updateCurrentLayerLayout(() => next, command.identityKey);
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
    openViewInPane: (resource, target) => {
      const view = createViewRef(resource);
      if (!allowsContainer(view, target.container)) return false;
      const next = openViewInPaneLayout(snapshot.effectiveLayout, view, target);
      if (!next) return false;
      updateCurrentLayerLayout(() => next, view.identityKey);
      return true;
    },
    setSplitRatio: (splitId, ratio, expectedRevision = revision) => {
      if (expectedRevision !== revision || !Number.isFinite(ratio)) return;
      updateCurrentLayerLayout((layout) => setSplitRatioInLayout(layout, splitId, ratio));
    },
    updateFloatingBounds: (paneId, bounds) =>
      updateCurrentLayerLayout((layout) =>
        updateFloatingPane(layout, paneId, (pane) =>
          pane.bounds.x === bounds.x &&
          pane.bounds.y === bounds.y &&
          pane.bounds.width === bounds.width &&
          pane.bounds.height === bounds.height
            ? pane
            : { ...pane, bounds },
        ),
      ),
    setFloatingMinimized: (paneId, minimized) =>
      updateCurrentLayerLayout((layout) =>
        updateFloatingPane(layout, paneId, (pane) =>
          pane.minimized === minimized ? pane : { ...pane, minimized },
        ),
      ),
    setFloatingPinned: (paneId, pinned) =>
      updateCurrentLayerLayout((layout) =>
        updateFloatingPane(layout, paneId, (pane) =>
          pane.pinned === pinned ? pane : { ...pane, pinned },
        ),
      ),
    focusFloating: (paneId) => {
      const pane = snapshot.effectiveLayout.floating.find((p) => p.paneId === paneId);
      if (pane)
        updateCurrentLayerLayout(
          (layout) => focusFloatingPane(layout, paneId),
          getActivePaneView(pane.viewGroup)?.identityKey,
        );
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
      updateCurrentLayerLayout(
        (layout) =>
          activateViewInLayout(layout, group, identityKey, paneIndex, (view, width) =>
            resolvePreferredResourcesWidth(view, registry, width),
          ),
        group === "activity" || identityKey !== null ? identityKey : undefined,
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
      sync.onLocalViewOverridesChange();
      commit(false);
      return true;
    },
    flushPersistence: persistence.flush,
    keepLocalLayout: sync.keepLocalLayout,
    chooseSavedLayout: sync.chooseSavedLayout,
    openLocalRecovery: sync.openLocalRecovery,
    confirmOpenLocalRecovery: sync.confirmOpenLocalRecovery,
    replaceSharedLayout: sync.replaceSharedLayout,
    attachServer: sync.attachServer,
    dispose: () => {
      sync.dispose();
      persistence.dispose();
      listeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore();

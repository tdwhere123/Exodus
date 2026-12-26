import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";

import { msg } from "gt-react";
import { createContext } from "react";
import { randomUUID } from "~/host/identity/clientIds";

import { m } from "~/i18n/messages";
import { applyDockCommandToLayout } from "./dock/dockCommands";
import {
  activityConversationId,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_SPACE_ID,
  defaultSpaceRecord,
  findViewLocation,
  getActivePaneView,
  getActiveResourceView,
  isDocumentView,
  getSelectedGroupView,
  resourcePanes,
  visiblePaneConversationId,
  withComposerSlot,
  type MergeableSpaceDocument,
  type ResourcePresentation,
  type SpaceLayout,
  type SpaceRecord,
  type ViewRef,
} from "./spaceLayout";
import {
  activateViewInLayout,
  closeViewsInLayout,
  focusFloatingPane,
  placeViewInActivityLayout,
  placeViewInResourcesLayout,
  setSplitRatioInLayout,
  updateFloatingPane,
} from "./layout/resourceTree";
import { createSpaceLayoutAdmission } from "./spaceLayoutCodec";
import { createResourceWidthActions } from "./workspace/resourceWidthActions";
import { createNavigationActions } from "./layout/navigation";
import { openViewInPaneLayout } from "./layout/viewPlacement";
import {
  createSpacePersistence,
  readWindowLayout,
  resolveBrowserSpaceStorage,
  restoreWindowSelections,
  sharedSpaceLayout,
  writeWindowLayout,
} from "./persistence/spacePersistence";
import { createSpaceLayoutSync } from "./persistence/spaceLayoutSync";
import {
  allowsViewContainer,
  createViewRegistry,
  resolvePreferredResourcesWidth,
  type ContainerKind,
} from "./viewRegistry";

import type {
  SpaceStore,
  SpaceStoreSnapshot,
  TemporaryLayerEntry,
  SpaceStoreOptions,
} from "./workspace/spaceStoreTypes";
export type {
  StorageLike,
  CreateSpaceOptions,
  SpaceStore,
  SpaceStoreSnapshot,
} from "./workspace/spaceStoreTypes";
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

export function createSpaceStore(options?: SpaceStoreOptions): SpaceStore {
  const storage = options?.storage === undefined ? resolveBrowserSpaceStorage() : options.storage;
  const windowStorage =
    options?.windowStorage === undefined
      ? options?.storage === undefined
        ? resolveBrowserSpaceStorage("sessionStorage")
        : null
      : options.windowStorage;
  let localSaveFailed = false;
  const persistence = createSpacePersistence({
    storage,
    spacesKey: SPACES_STORAGE_KEY,
    overridesKey: DISABLED_VIEWS_STORAGE_KEY,
    debounceMs: options?.persistDebounceMs ?? 150,
    onFailure: () => {
      localSaveFailed = true;
      notify(false);
    },
  });
  const listeners = new Set<() => void>();
  const closeListeners = new Set<(views: readonly ViewRef[]) => void>();

  let spaces: SpaceRecord[] = [defaultSpaceRecord(m(msg("Default")))];
  let activeSpaceId = DEFAULT_SPACE_ID;
  let focusedPaneKey: string | null = null;
  const activateSpace = (id: string, paneKey: string | null = null) => {
    if (activeSpaceId === id) return;
    activeSpaceId = id;
    focusedPaneKey = paneKey;
  };
  let temporaryStacksBySpaceId = new Map<string, readonly TemporaryLayerEntry[]>();
  let viewAvailabilityOverrides: Partial<Record<ResourceRefKind, boolean>> = {};
  const registry = createViewRegistry(
    options?.viewManifests,
    (kind) => viewAvailabilityOverrides[kind],
  );
  let revision = 1;
  let resourceOpenRequest = 0;
  let requestedResourcesWidthPx: number | undefined;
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
      const shared = sharedSpaceLayout(spaces);
      return { activeSpaceId: shared.activeSpaceId, spaces: shared.spaces, viewOverrides };
    },
    installDocument: (document, overrides, persistOverrides) => {
      spaces = restoreWindowSelections(document.spaces, spaces, registry);
      for (const id of temporaryStacksBySpaceId.keys()) {
        if (!spaces.some((space) => space.id === id)) setTemporaryStack(id, []);
      }
      if (!spaces.some((space) => space.id === activeSpaceId)) activateSpace(DEFAULT_SPACE_ID);
      if (overrides !== undefined) {
        viewAvailabilityOverrides = overrides;
        if (persistOverrides) persistence.saveViewOverrides(viewAvailabilityOverrides);
      }
    },
    commitRemote: () => commit(true),
    writeLocalDocument: () => {
      persistence.scheduleSpacesSave(() => sharedSpaceLayout(spaces), decodeCollection);
      persistence.saveViewOverrides(viewAvailabilityOverrides);
      notify();
    },
    notify,
  });

  const loadedSpaces = persistence.loadSpaces(decodeCollection);
  const restored = readWindowLayout(
    windowStorage,
    loadedSpaces.decoded?.spaces ?? spaces,
    registry,
  );
  spaces = restored.spaces;
  if (spaces.some((space) => space.id === restored.activeSpaceId))
    activateSpace(restored.activeSpaceId);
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
      resourceOpenRequest,
      requestedResourcesWidthPx,
      // A document may cover the Room or Fork pane that supplied its quote target.
      viewConversationId:
        focused ??
        (effectivePresentation === "focus" &&
        isDocumentView(getActiveResourceView(effectiveLayout.resources))
          ? top?.sourceConversationId
          : null) ??
        activityConversationId(effectiveLayout),
      viewAvailabilityOverrides,
      revision,
      ...sync.getSnapshot(),
      ...(localSaveFailed && { layoutSaveError: "local" as const }),
    };
  };

  let snapshot = buildSnapshot();
  sync.listenToRecoveryStorage();

  function notify(bumpRevision = true) {
    if (bumpRevision) revision += 1;
    const next = buildSnapshot();
    if (
      requestedResourcesWidthPx !== undefined &&
      (snapshot.activeSpaceId !== next.activeSpaceId ||
        snapshot.temporaryStack.length !== next.temporaryStack.length ||
        snapshot.effectiveLayout.resources !== next.effectiveLayout.resources)
    ) {
      requestedResourcesWidthPx = undefined;
      snapshot = { ...next, requestedResourcesWidthPx };
    } else snapshot = next;
    for (const listener of listeners) listener();
  }

  const savePresentation = () => {
    try {
      writeWindowLayout(windowStorage, activeSpaceId, spaces);
    } catch {
      localSaveFailed = true;
    }
  };

  const commit = (persistSpaces: boolean) => {
    if (persistSpaces) {
      localSaveFailed = false;
      savePresentation();
      persistence.scheduleSpacesSave(() => sharedSpaceLayout(spaces), decodeCollection);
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
    openedTimelineKey?: string,
    openedResourceKey?: string,
  ) => {
    const nextLayout = requireLayout(layout, presentation);
    if (openedResourceKey) resourceOpenRequest++;
    const returnFocusKey = focusedPaneKey;
    if (activityConversationId(nextLayout) !== activityConversationId(snapshot.effectiveLayout))
      focusedPaneKey = null;
    setTemporaryStack(snapshot.activeSpaceId, [
      ...snapshot.temporaryStack,
      {
        layout: nextLayout,
        presentation,
        ...(openedTimelineKey && { openedTimelineKey }),
        ...(openedResourceKey && { openedResourceKey }),
        ...(returnFocusKey && { returnFocusKey }),
        ...(presentation === "focus" &&
          snapshot.viewConversationId && { sourceConversationId: snapshot.viewConversationId }),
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

  // Opening, selecting, closing, moving and docking all choose width at the same boundary.
  const sizeResourceSelection = (layout: SpaceLayout) => {
    const { resources } = layout;
    if (resources.root === snapshot.effectiveLayout.resources.root) return layout;
    const preferredWidthPx = resolvePreferredResourcesWidth(resources, registry);
    return resources.preferredWidthPx === preferredWidthPx
      ? layout
      : { ...layout, resources: { ...resources, preferredWidthPx } };
  };

  const updateCurrentLayerLayout = (
    updater: (layout: SpaceLayout) => SpaceLayout,
    focusKey?: string | null,
    windowOnly = false,
  ) => {
    const active = snapshot.activeSpace;
    const stack = snapshot.temporaryStack;
    const nextLayout = sizeResourceSelection(updater(snapshot.effectiveLayout));
    const changedFocus = focusKey !== undefined && selectConversationView(nextLayout, focusKey);
    if (nextLayout === snapshot.effectiveLayout) {
      if (changedFocus) notify();
      else if (snapshot.resourceOpenRequest !== resourceOpenRequest) notify(false);
      return;
    }
    const top = stack.at(-1);
    if (top) {
      setTemporaryStack(active.id, [...stack.slice(0, -1), { ...top, layout: nextLayout }]);
      commit(false);
      return;
    }
    replaceSavedLayout(active.id, nextLayout);
    if (windowOnly) savePresentation();
    commit(!windowOnly);
  };

  const openResource = (
    resource: ResourceRef,
    {
      container = "resources",
      presentation = "dock",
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
        ? sizeResourceSelection(placeViewInResourcesLayout(current, view, paneIndex))
        : placeViewInActivityLayout(current, view);
    pushTemporaryLayer(
      next,
      presentation,
      container === "activity" &&
        resource.kind === "conversation" &&
        resource.presentation !== "composer"
        ? view.identityKey
        : undefined,
      container === "resources" ? view.identityKey : undefined,
    );
    return true;
  };

  const closeView = (
    group: "activity" | "resources",
    keys: string | readonly string[],
    paneIndex?: number,
  ) => {
    const res = closeViewsInLayout(snapshot.effectiveLayout, group, keys, paneIndex);
    if (!res) return false;
    const layer = snapshot.temporaryStack.at(-1);
    const owner = layer?.openedTimelineKey ?? layer?.openedResourceKey;
    const pop = owner ? !findViewLocation(res.layout, owner) : res.becameEmpty;
    let changed = true;
    if (pop && (popTemporaryLayer() || owner)) changed = !owner;
    else {
      const f = focusedPaneKey ? findViewLocation(snapshot.effectiveLayout, focusedPaneKey) : null;
      const successor =
        f?.container === "resources"
          ? resourcePanes(res.layout.resources).find((p) => p.id === f.paneId)?.activeKey
          : undefined;
      updateCurrentLayerLayout(() => res.layout, successor);
    }
    if (closeListeners.size > 0) {
      const gone = res.closed.filter(
        (v) => !findViewLocation(snapshot.effectiveLayout, v.identityKey),
      );
      if (gone.length > 0) for (const fn of closeListeners) fn(gone);
    }
    return changed;
  };

  const updateResources = (
    updater: (resources: SpaceLayout["resources"]) => SpaceLayout["resources"],
  ) =>
    updateCurrentLayerLayout((layout) => {
      const nextResources = updater(layout.resources);
      return nextResources === layout.resources ? layout : { ...layout, resources: nextResources };
    });

  const appendCustomSpace = (
    name: string,
    saved: SpaceLayout,
    activate = true,
    paneKey: string | null = null,
  ): SpaceRecord => {
    // Two offline windows can create spaces from the same revision.
    const record: SpaceRecord = { id: randomUUID(), name, isDefault: false, saved };
    spaces = [...spaces, record];
    if (activate) activateSpace(record.id, paneKey);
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
    releaseResourceFocus: () => {
      const layout = snapshot.effectiveLayout;
      if (!focusedPaneKey || findViewLocation(layout, focusedPaneKey)?.container !== "resources")
        return;
      focusedPaneKey = null;
      notify(false);
    },
    focusConversationView: (key) => {
      if (selectConversationView(snapshot.effectiveLayout, key)) notify();
    },
    switchSpace: (spaceId) => {
      if (!spaces.some((space) => space.id === spaceId)) return false;
      if (activeSpaceId === spaceId) return true;
      activateSpace(spaceId);
      savePresentation();
      commit(false);
      return true;
    },
    createSpace: ({ name, mode, sourceSpaceId, activate = true }) => {
      const title = name.trim() || m(msg("Space"));
      // Saving the visible panes keeps their current conversation without persisting focus.
      if (mode === "current")
        return appendCustomSpace(title, snapshot.effectiveLayout, activate, focusedPaneKey);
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
    moveSpace: (spaceId, direction) => {
      const index = spaces.findIndex((space) => space.id === spaceId);
      const target = index + direction;
      const space = spaces[index];
      if (!space || !spaces[target]) return false;
      spaces = spaces.toSpliced(index, 1).toSpliced(target, 0, space);
      commit(true);
      return true;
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
      if (activeSpaceId === spaceId) activateSpace(DEFAULT_SPACE_ID);
      commit(true);
      return true;
    },
    restoreDefaultSpace: () => {
      replaceSavedLayout(DEFAULT_SPACE_ID, createDefaultSpaceLayout());
      setTemporaryStack(DEFAULT_SPACE_ID, []);
      persistence.unblock();
      activateSpace(DEFAULT_SPACE_ID);
      commit(true);
    },
    updateSavedLayout: (updater) => {
      const nextLayout = updater(snapshot.activeSpace.saved);
      if (nextLayout !== snapshot.activeSpace.saved) saveLayoutDirectly(nextLayout);
    },
    setComposerSlot: (composer) =>
      updateCurrentLayerLayout((layout) => withComposerSlot(layout, composer), undefined, true),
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
      // A closed pane may still own a running PTY. Reuse its display number only.
      const suffix = command.kind === "split-terminal" ? randomUUID() : undefined;
      const next = applyDockCommandToLayout(snapshot.effectiveLayout, command, registry, suffix);
      if (!next || next === snapshot.effectiveLayout) return false;
      if (
        command.kind !== "reorder-tab" &&
        findViewLocation(next, command.identityKey)?.container === "resources"
      )
        resourceOpenRequest++;
      // Temporary float, dock, and split stay on the current layer. Only saveCurrentLayout writes it.
      updateCurrentLayerLayout(() => next, command.identityKey);
      return true;
    },
    addViewToResources: (resource, paneIndex = 0) => {
      const view = createViewRef(resource);
      if (!allowsContainer(view, "resources")) return false;
      resourceOpenRequest++;
      // Opening another resource from a temporary view does not save that layer.
      updateCurrentLayerLayout((layout) => placeViewInResourcesLayout(layout, view, paneIndex));
      return true;
    },
    openViewInPane: (resource, target) => {
      const view = createViewRef(resource);
      if (!allowsContainer(view, target.container)) return false;
      const next = openViewInPaneLayout(snapshot.effectiveLayout, view, target);
      if (!next) return false;
      if (target.container === "resources") resourceOpenRequest++;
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
    ...createResourceWidthActions(
      registry,
      () => snapshot,
      updateResources,
      (width) => {
        if (requestedResourcesWidthPx === width) return;
        requestedResourcesWidthPx = width;
        notify();
      },
    ),
    pushTemporaryLayer,
    openResourceInTemporaryLayer: openResource,
    openFocusMode: (resource) => {
      if (resource) {
        return openResource(resource, { presentation: "focus" });
      }
      const activeResource = getActiveResourceView(snapshot.effectiveLayout.resources);
      if (activeResource && !allowsContainer(activeResource, "focus")) return false;
      pushTemporaryLayer(snapshot.effectiveLayout, "focus");
      return true;
    },
    popTemporaryLayer,
    clearTemporaryLayers: () => {
      if (snapshot.temporaryStack.length === 0) return;
      setTemporaryStack(snapshot.activeSpace.id, []);
      commit(false);
    },
    saveCurrentLayout: () => {
      if (snapshot.temporaryStack.length === 0) return false;
      saveLayoutDirectly(snapshot.effectiveLayout, true);
      return true;
    },
    activateView: (group, identityKey, paneIndex) =>
      updateCurrentLayerLayout(
        (layout) => activateViewInLayout(layout, group, identityKey, paneIndex),
        group === "activity" || identityKey !== null ? identityKey : undefined,
        true,
      ),
    closeView,
    onViewsClosed: (fn) => (closeListeners.add(fn), () => void closeListeners.delete(fn)),
    ...createNavigationActions(
      () => snapshot.effectiveLayout.navigation,
      (navigation) => updateCurrentLayerLayout((layout) => ({ ...layout, navigation })),
    ),
    setResourcesCollapsed: (collapsed) => {
      if (!collapsed) resourceOpenRequest++;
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
      closeListeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore();
export const SpaceStoreContext = createContext(defaultSpaceStore);

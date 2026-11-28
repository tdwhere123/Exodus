import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import {
  activateViewInGroup,
  clampResourcesWidth,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  decodePersistedSpaces,
  decodePersistedViewAvailability,
  decodeSpaceLayout,
  DEFAULT_SPACE_ID,
  removeViewFromGroup,
  type PersistedSpacesPayload,
  type ResourcePresentation,
  type SpaceLayout,
  type SpaceRecord,
  type ViewRef,
  upsertViewInGroup,
} from "./spaceLayout";
import {
  createViewRegistry,
  type AnyViewManifest,
  type ContainerKind,
  type ViewRegistry,
} from "./viewRegistry";

export const SPACES_STORAGE_KEY = "exodus:spaces:v1";
export const DISABLED_VIEWS_STORAGE_KEY = "exodus:disabled-views:v1";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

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
    },
  ): boolean;
  openFocusMode(resource?: ResourceRef, label?: string): boolean;
  popTemporaryLayer(): boolean;
  clearTemporaryLayers(): void;
  pinTemporaryToSaved(): boolean;
  activateView(group: "activity" | "resources", identityKey: string): void;
  closeView(group: "activity" | "resources", identityKey: string): void;
  toggleNavigationExpanded(): void;
  setResourcesCollapsed(collapsed: boolean): void;
  setViewKindEnabled(kind: ResourceRefKind, enabled: boolean): boolean;
  flushPersistence(): void;
  dispose(): void;
}

function resolveBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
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
  while (used.has(`space-${index}`)) {
    index += 1;
  }
  return `space-${index}`;
}

export function createSpaceStore(options?: SpaceStoreOptions): SpaceStore {
  const storage = options?.storage === undefined ? resolveBrowserStorage() : options.storage;
  const persistDebounceMs = options?.persistDebounceMs ?? 150;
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
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let dirtySpaces = false;
  let persistenceBlocked = false;

  const allowsContainer = (view: ViewRef, container: ContainerKind) =>
    registry.get(view.resource.kind)?.containers.includes(container) ?? true;

  const hasAllowedContainers = (layout: SpaceLayout) =>
    (!layout.navigation.view || allowsContainer(layout.navigation.view, "navigation")) &&
    layout.activity.views.every((view) => allowsContainer(view, "activity")) &&
    layout.resources.views.every((view) => allowsContainer(view, "resources"));

  const decodeCollection = (raw: string) => {
    const decoded = decodePersistedSpaces(raw);
    return decoded?.spaces.every((space) => hasAllowedContainers(space.saved)) ? decoded : null;
  };

  const requireLayout = (candidate: SpaceLayout, presentation: ResourcePresentation = "dock") => {
    const layout = decodeSpaceLayout(candidate);
    if (!layout || !hasAllowedContainers(layout)) throw new Error("Invalid Space layout");
    const activeResource = layout.resources.views.find(
      (view) => view.identityKey === layout.resources.activeKey,
    );
    if (
      activeResource &&
      presentation !== "dock" &&
      !allowsContainer(activeResource, presentation)
    ) {
      throw new Error("View does not support the requested presentation");
    }
    return layout;
  };

  if (storage) {
    const rawSpaces = storage.getItem(SPACES_STORAGE_KEY);
    if (rawSpaces !== null) {
      const decoded = decodeCollection(rawSpaces);
      if (decoded) {
        spaces = [...decoded.spaces];
        activeSpaceId = decoded.activeSpaceId;
      } else {
        persistenceBlocked = true;
      }
    }
    const rawOverrides = storage.getItem(DISABLED_VIEWS_STORAGE_KEY);
    if (rawOverrides !== null) {
      const decodedOverrides = decodePersistedViewAvailability(rawOverrides);
      if (decodedOverrides) {
        viewAvailabilityOverrides = { ...decodedOverrides };
      }
    }
  }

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

  const writeSpacesNow = () => {
    dirtySpaces = false;
    if (!storage || persistenceBlocked) return;
    const payload: PersistedSpacesPayload = {
      version: 1,
      activeSpaceId,
      spaces,
    };
    try {
      const serialized = JSON.stringify(payload);
      if (decodeCollection(serialized)) storage.setItem(SPACES_STORAGE_KEY, serialized);
    } catch {
      // Ignore quota or private-browsing storage failures without breaking runtime state.
    }
  };

  const writeOverridesNow = () => {
    if (!storage) return;
    try {
      storage.setItem(
        DISABLED_VIEWS_STORAGE_KEY,
        JSON.stringify({ version: 1, overrides: viewAvailabilityOverrides }),
      );
    } catch {
      // Ignore storage write failures cleanly.
    }
  };

  const scheduleSpacesPersistence = () => {
    if (!storage || persistenceBlocked) return;
    dirtySpaces = true;
    if (persistDebounceMs <= 0) {
      writeSpacesNow();
      return;
    }
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      writeSpacesNow();
    }, persistDebounceMs);
  };

  const commit = (persistSpaces: boolean) => {
    revision += 1;
    snapshot = buildSnapshot();
    if (persistSpaces) {
      scheduleSpacesPersistence();
    }
    for (const listener of listeners) {
      listener();
    }
  };

  const flushPersistence = () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (dirtySpaces) {
      writeSpacesNow();
    }
  };

  const handleBeforeUnload = () => {
    flushPersistence();
  };

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", handleBeforeUnload);
  }

  const setTemporaryStack = (spaceId: string, stack: readonly TemporaryLayerEntry[]) => {
    temporaryStacksBySpaceId = new Map(temporaryStacksBySpaceId);
    if (stack.length > 0) temporaryStacksBySpaceId.set(spaceId, stack);
    else temporaryStacksBySpaceId.delete(spaceId);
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

  const updateActiveSaved = (updater: (layout: SpaceLayout) => SpaceLayout) => {
    const active = snapshot.activeSpace;
    const nextLayout = updater(active.saved);
    if (nextLayout === active.saved) return;
    const validatedLayout = requireLayout(nextLayout);
    spaces = spaces.map((space) =>
      space.id === active.id ? { ...space, saved: validatedLayout } : space,
    );
    commit(true);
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
    spaces = spaces.map((space) =>
      space.id === active.id ? { ...space, saved: nextLayout } : space,
    );
    commit(true);
  };

  const openResource = (
    resource: ResourceRef,
    {
      container = "resources",
      presentation = "dock",
      label,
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
    const { identityKey } = view;
    const { navigation, activity, resources } = current;
    pushTemporaryLayer(
      {
        ...current,
        navigation:
          navigation.view?.identityKey === identityKey ? { ...navigation, view: null } : navigation,
        activity:
          container === "activity"
            ? upsertViewInGroup(activity, view)
            : removeViewFromGroup(activity, identityKey),
        resources:
          container === "resources"
            ? { ...resources, ...upsertViewInGroup(resources, view), collapsed: false }
            : { ...resources, ...removeViewFromGroup(resources, identityKey) },
      },
      presentation,
      label,
    );
    return true;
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
      const trimmedName = name.trim() || m(msg("Space"));
      const source =
        (sourceSpaceId ? spaces.find((space) => space.id === sourceSpaceId) : undefined) ??
        snapshot.activeSpace;
      const saved =
        mode === "blank"
          ? createBlankSpaceLayout()
          : mode === "duplicate"
            ? source.saved
            : createDefaultSpaceLayout();
      const record: SpaceRecord = {
        id: nextCustomSpaceId(spaces),
        name: trimmedName,
        isDefault: false,
        saved,
      };
      spaces = [...spaces, record];
      if (activate) {
        activeSpaceId = record.id;
      }
      commit(true);
      return record;
    },
    renameSpace: (spaceId, name) => {
      const trimmed = name.trim();
      if (trimmed.length === 0) return false;
      const target = spaces.find((space) => space.id === spaceId);
      if (!target || target.isDefault) return false;
      if (target.name === trimmed) return true;
      spaces = spaces.map((space) => (space.id === spaceId ? { ...space, name: trimmed } : space));
      commit(true);
      return true;
    },
    duplicateSpace: (spaceId, name) => {
      const source = spaces.find((space) => space.id === spaceId);
      if (!source) return null;
      const copyName = name?.trim() || m(msg("{name} copy", { name: source.name }));
      const record: SpaceRecord = {
        id: nextCustomSpaceId(spaces),
        name: copyName,
        isDefault: false,
        saved: source.saved,
      };
      spaces = [...spaces, record];
      activeSpaceId = record.id;
      commit(true);
      return record;
    },
    deleteSpace: (spaceId) => {
      const target = spaces.find((space) => space.id === spaceId);
      if (!target || target.isDefault || target.id === DEFAULT_SPACE_ID) {
        return false;
      }
      spaces = spaces.filter((space) => space.id !== spaceId);
      setTemporaryStack(spaceId, []);
      if (activeSpaceId === spaceId) {
        activeSpaceId = DEFAULT_SPACE_ID;
      }
      commit(true);
      return true;
    },
    restoreDefaultSpace: () => {
      const restored = createDefaultSpaceLayout();
      spaces = spaces.map((space) =>
        space.id === DEFAULT_SPACE_ID ? { ...space, saved: restored } : space,
      );
      setTemporaryStack(DEFAULT_SPACE_ID, []);
      persistenceBlocked = false;
      activeSpaceId = DEFAULT_SPACE_ID;
      commit(true);
    },
    updateSavedLayout: (updater) => {
      updateActiveSaved(updater);
    },
    commitResourcesWidth: (expectedRevision, widthPx) => {
      if (expectedRevision !== revision || !Number.isFinite(widthPx) || widthPx <= 0) return false;
      const preferredWidthPx = clampResourcesWidth(widthPx, 0);
      updateCurrentLayerLayout((layout) =>
        layout.resources.preferredWidthPx === preferredWidthPx
          ? layout
          : { ...layout, resources: { ...layout.resources, preferredWidthPx } },
      );
      return true;
    },
    pushTemporaryLayer,
    openResourceInTemporaryLayer: openResource,
    openFocusMode: (resource, label) => {
      if (resource) {
        return openResource(resource, { presentation: "focus", ...(label ? { label } : {}) });
      }
      const current = snapshot.effectiveLayout;
      const activeResource = current.resources.views.find(
        (view) => view.identityKey === current.resources.activeKey,
      );
      if (activeResource && !allowsContainer(activeResource, "focus")) return false;
      pushTemporaryLayer(current, "focus", label);
      return true;
    },
    popTemporaryLayer,
    clearTemporaryLayers: () => {
      const activeId = snapshot.activeSpace.id;
      if (snapshot.temporaryStack.length === 0) return;
      setTemporaryStack(activeId, []);
      commit(false);
    },
    pinTemporaryToSaved: () => {
      const active = snapshot.activeSpace;
      if (snapshot.temporaryStack.length === 0) return false;
      const committedLayout = requireLayout(snapshot.effectiveLayout);
      spaces = spaces.map((space) =>
        space.id === active.id ? { ...space, saved: committedLayout } : space,
      );
      setTemporaryStack(active.id, []);
      commit(true);
      return true;
    },
    activateView: (group, identityKey) => {
      updateCurrentLayerLayout((layout) =>
        group === "activity"
          ? { ...layout, activity: activateViewInGroup(layout.activity, identityKey) }
          : {
              ...layout,
              resources: {
                ...layout.resources,
                ...activateViewInGroup(layout.resources, identityKey),
                collapsed: false,
              },
            },
      );
    },
    closeView: (group, identityKey) => {
      const groupLayout = snapshot.effectiveLayout[group];
      const remaining = removeViewFromGroup(groupLayout, identityKey);
      if (remaining === groupLayout) return;
      if (remaining.views.length === 0 && popTemporaryLayer()) return;
      updateCurrentLayerLayout((layout) => {
        if (group === "activity") {
          return { ...layout, activity: remaining };
        }
        return {
          ...layout,
          resources: {
            ...layout.resources,
            ...remaining,
            collapsed: remaining.views.length === 0 || layout.resources.collapsed,
          },
        };
      });
    },
    toggleNavigationExpanded: () => {
      updateCurrentLayerLayout((layout) => ({
        ...layout,
        navigation: { ...layout.navigation, expanded: !layout.navigation.expanded },
      }));
    },
    setResourcesCollapsed: (collapsed) => {
      if (collapsed && snapshot.effectivePresentation === "focus" && popTemporaryLayer()) return;
      updateCurrentLayerLayout((layout) => ({
        ...layout,
        resources: { ...layout.resources, collapsed },
      }));
    },
    setViewKindEnabled: (kind, enabled) => {
      if (registry.get(kind)?.disableable === false) return registry.isEnabled(kind) === enabled;
      if (viewAvailabilityOverrides[kind] === enabled) return true;
      viewAvailabilityOverrides = {
        ...viewAvailabilityOverrides,
        [kind]: enabled,
      };
      writeOverridesNow();
      commit(false);
      return true;
    },
    flushPersistence,
    dispose: () => {
      flushPersistence();
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", handleBeforeUnload);
      }
      listeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore();

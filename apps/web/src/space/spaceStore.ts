import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import {
  activateViewInGroup,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  decodePersistedSpaces,
  decodePersistedViewAvailability,
  DEFAULT_SPACE_ID,
  removeViewFromGroup,
  type PersistedSpacesPayload,
  type ResourcePresentation,
  type SpaceLayout,
  type SpaceRecord,
  upsertViewInGroup,
} from "./spaceLayout";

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
  readonly effectiveLayout: SpaceLayout;
  readonly effectivePresentation: ResourcePresentation;
  readonly viewAvailabilityOverrides: Readonly<Partial<Record<ResourceRefKind, boolean>>>;
  readonly revision: number;
}

export interface SpaceStoreOptions {
  readonly storage?: StorageLike | null;
  readonly persistDebounceMs?: number;
}

export interface SpaceStore {
  getSnapshot(): SpaceStoreSnapshot;
  subscribe(listener: () => void): () => void;
  switchSpace(spaceId: string): boolean;
  createSpace(options: CreateSpaceOptions): SpaceRecord;
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  restoreDefaultSpace(): void;
  updateSavedLayout(updater: (layout: SpaceLayout) => SpaceLayout): void;
  applyLayoutCommit(layout: SpaceLayout): void;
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
  ): void;
  openFocusMode(resource?: ResourceRef, label?: string): void;
  popTemporaryLayer(): boolean;
  clearTemporaryLayers(): void;
  pinTemporaryToSaved(): boolean;
  activateView(group: "activity" | "resources", identityKey: string): void;
  closeView(group: "activity" | "resources", identityKey: string): void;
  toggleNavigationExpanded(): void;
  setResourcesCollapsed(collapsed: boolean): void;
  setViewKindEnabled(kind: ResourceRefKind, enabled: boolean, disableable?: boolean): boolean;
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
  let temporaryStacksBySpaceId: Record<string, TemporaryLayerEntry[]> = {};
  let viewAvailabilityOverrides: Partial<Record<ResourceRefKind, boolean>> = {};
  let revision = 1;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let dirtySpaces = false;

  if (storage) {
    const rawSpaces = storage.getItem(SPACES_STORAGE_KEY);
    if (rawSpaces !== null) {
      const decoded = decodePersistedSpaces(rawSpaces);
      if (decoded) {
        spaces = [...decoded.spaces];
        activeSpaceId = decoded.activeSpaceId;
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
    const stack = temporaryStacksBySpaceId[activeSpace.id] ?? [];
    const top = stack.at(-1);
    return {
      spaces,
      activeSpaceId: activeSpace.id,
      activeSpace,
      temporaryStack: stack,
      effectiveLayout: top?.layout ?? activeSpace.saved,
      effectivePresentation: top?.presentation ?? "dock",
      viewAvailabilityOverrides,
      revision,
    };
  };

  let snapshot = buildSnapshot();

  const writeSpacesNow = () => {
    dirtySpaces = false;
    if (!storage) return;
    const payload: PersistedSpacesPayload = {
      version: 1,
      activeSpaceId,
      spaces,
    };
    try {
      storage.setItem(SPACES_STORAGE_KEY, JSON.stringify(payload));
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
    dirtySpaces = true;
    if (!storage) return;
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

  const updateActiveSaved = (updater: (layout: SpaceLayout) => SpaceLayout) => {
    const active = snapshot.activeSpace;
    const nextLayout = updater(active.saved);
    if (nextLayout === active.saved) return;
    spaces = spaces.map((space) =>
      space.id === active.id ? { ...space, saved: nextLayout } : space,
    );
    commit(true);
  };

  const updateCurrentLayerLayout = (
    updater: (layout: SpaceLayout) => SpaceLayout,
    persistWhenSaved: boolean,
  ) => {
    const active = snapshot.activeSpace;
    const stack = temporaryStacksBySpaceId[active.id] ?? [];
    if (stack.length > 0) {
      const top = stack.at(-1)!;
      const nextLayout = updater(top.layout);
      if (nextLayout === top.layout) return;
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [active.id]: [...stack.slice(0, -1), { ...top, layout: nextLayout }],
      };
      commit(false);
      return;
    }
    const nextLayout = updater(active.saved);
    if (nextLayout === active.saved) return;
    spaces = spaces.map((space) =>
      space.id === active.id ? { ...space, saved: nextLayout } : space,
    );
    commit(persistWhenSaved);
  };

  return {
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
      if (Object.hasOwn(temporaryStacksBySpaceId, spaceId)) {
        const nextStacks = { ...temporaryStacksBySpaceId };
        delete nextStacks[spaceId];
        temporaryStacksBySpaceId = nextStacks;
      }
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
      if (Object.hasOwn(temporaryStacksBySpaceId, DEFAULT_SPACE_ID)) {
        const nextStacks = { ...temporaryStacksBySpaceId };
        delete nextStacks[DEFAULT_SPACE_ID];
        temporaryStacksBySpaceId = nextStacks;
      }
      activeSpaceId = DEFAULT_SPACE_ID;
      commit(true);
    },
    updateSavedLayout: (updater) => {
      updateActiveSaved(updater);
    },
    applyLayoutCommit: (layout) => {
      updateCurrentLayerLayout(() => layout, true);
    },
    pushTemporaryLayer: (layout, presentation = "dock", label) => {
      const activeId = snapshot.activeSpace.id;
      const currentStack = temporaryStacksBySpaceId[activeId] ?? [];
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [activeId]: [...currentStack, { layout, presentation, ...(label ? { label } : {}) }],
      };
      commit(false);
    },
    openResourceInTemporaryLayer: (resource, openOptions) => {
      const current = snapshot.effectiveLayout;
      const view = createViewRef(resource);
      const container = openOptions?.container ?? "resources";
      const nextLayout: SpaceLayout =
        container === "activity"
          ? {
              ...current,
              activity: upsertViewInGroup(current.activity, view, { activate: true }),
            }
          : {
              ...current,
              resources: {
                ...current.resources,
                ...upsertViewInGroup(current.resources, view, { activate: true }),
                collapsed: false,
              },
            };
      const activeId = snapshot.activeSpace.id;
      const currentStack = temporaryStacksBySpaceId[activeId] ?? [];
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [activeId]: [
          ...currentStack,
          {
            layout: nextLayout,
            presentation: openOptions?.presentation ?? "dock",
            ...(openOptions?.label ? { label: openOptions.label } : {}),
          },
        ],
      };
      commit(false);
    },
    openFocusMode: (resource, label) => {
      const current = snapshot.effectiveLayout;
      const nextLayout: SpaceLayout = resource
        ? {
            ...current,
            resources: {
              ...current.resources,
              ...upsertViewInGroup(current.resources, createViewRef(resource), { activate: true }),
              collapsed: false,
            },
          }
        : current;
      const activeId = snapshot.activeSpace.id;
      const currentStack = temporaryStacksBySpaceId[activeId] ?? [];
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [activeId]: [
          ...currentStack,
          {
            layout: nextLayout,
            presentation: "focus",
            ...(label ? { label } : {}),
          },
        ],
      };
      commit(false);
    },
    popTemporaryLayer: () => {
      const activeId = snapshot.activeSpace.id;
      const currentStack = temporaryStacksBySpaceId[activeId] ?? [];
      if (currentStack.length === 0) return false;
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [activeId]: currentStack.slice(0, -1),
      };
      commit(false);
      return true;
    },
    clearTemporaryLayers: () => {
      const activeId = snapshot.activeSpace.id;
      const currentStack = temporaryStacksBySpaceId[activeId] ?? [];
      if (currentStack.length === 0) return;
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [activeId]: [],
      };
      commit(false);
    },
    pinTemporaryToSaved: () => {
      const active = snapshot.activeSpace;
      const currentStack = temporaryStacksBySpaceId[active.id] ?? [];
      if (currentStack.length === 0) return false;
      const committedLayout = snapshot.effectiveLayout;
      spaces = spaces.map((space) =>
        space.id === active.id ? { ...space, saved: committedLayout } : space,
      );
      temporaryStacksBySpaceId = {
        ...temporaryStacksBySpaceId,
        [active.id]: [],
      };
      commit(true);
      return true;
    },
    activateView: (group, identityKey) => {
      updateCurrentLayerLayout(
        (layout) =>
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
        true,
      );
    },
    closeView: (group, identityKey) => {
      updateCurrentLayerLayout((layout) => {
        if (group === "activity") {
          return { ...layout, activity: removeViewFromGroup(layout.activity, identityKey) };
        }
        const nextResources = removeViewFromGroup(layout.resources, identityKey);
        return {
          ...layout,
          resources: {
            ...layout.resources,
            ...nextResources,
            collapsed: nextResources.views.length === 0 ? true : layout.resources.collapsed,
          },
        };
      }, true);
    },
    toggleNavigationExpanded: () => {
      updateCurrentLayerLayout(
        (layout) => ({
          ...layout,
          navigation: { ...layout.navigation, expanded: !layout.navigation.expanded },
        }),
        true,
      );
    },
    setResourcesCollapsed: (collapsed) => {
      updateCurrentLayerLayout(
        (layout) => ({
          ...layout,
          resources: { ...layout.resources, collapsed },
        }),
        true,
      );
    },
    setViewKindEnabled: (kind, enabled, disableable = true) => {
      if (!disableable && !enabled) return false;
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

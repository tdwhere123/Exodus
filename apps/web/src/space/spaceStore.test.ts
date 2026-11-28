import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  CENTER_ACTIVITY_MIN_WIDTH_PX,
  clampResourcesWidth,
  createViewRef,
  decodePersistedSpaces,
  decodeSpaceLayout,
  DEFAULT_SPACE_ID,
  MIN_DOCKED_WORKSPACE_WIDTH_PX,
  PANEL_SEPARATOR_WIDTH_PX,
  RESOURCES_DEFAULT_WIDTH_PX,
  RESOURCES_MIN_WIDTH_PX,
  shouldUseSheetPresentation,
} from "./spaceLayout";
import {
  createSpaceStore,
  DISABLED_VIEWS_STORAGE_KEY,
  SPACES_STORAGE_KEY,
  type StorageLike,
} from "./spaceStore";

function createMemoryStorage(initial?: Record<string, string>): StorageLike & {
  readonly data: Map<string, string>;
  setCalls: number;
} {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  const storage = {
    data,
    setCalls: 0,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.setCalls += 1;
      data.set(key, value);
    },
  };
  return storage;
}

function createDisposableStore(options?: Parameters<typeof createSpaceStore>[0]) {
  const store = createSpaceStore(options);
  return Object.assign(store, {
    [Symbol.dispose]: () => store.dispose(),
  });
}

describe("spaceLayout", () => {
  it("enforces center floor and Sheet threshold while reserving separator width", () => {
    expect(MIN_DOCKED_WORKSPACE_WIDTH_PX).toBe(
      CENTER_ACTIVITY_MIN_WIDTH_PX + RESOURCES_MIN_WIDTH_PX + PANEL_SEPARATOR_WIDTH_PX,
    );
    expect(shouldUseSheetPresentation(700, true)).toBe(true);
    expect(shouldUseSheetPresentation(701, true)).toBe(false);
    expect(shouldUseSheetPresentation(500, false)).toBe(false);

    expect(clampResourcesWidth(600, 900)).toBe(
      900 - CENTER_ACTIVITY_MIN_WIDTH_PX - PANEL_SEPARATOR_WIDTH_PX,
    );
    expect(clampResourcesWidth(120, 1200)).toBe(RESOURCES_MIN_WIDTH_PX);
  });

  it("rejects corrupt payloads, payload leaks, and mismatched identity keys", () => {
    expect(decodePersistedSpaces("not-json")).toBeNull();
    expect(
      decodePersistedSpaces(JSON.stringify({ version: 2, activeSpaceId: "default", spaces: [] })),
    ).toBeNull();

    const validRef = {
      kind: "file" as const,
      projectId: "proj-1" as ProjectId,
      path: "src/app.ts",
    };
    const validView = createViewRef(validRef);

    expect(
      decodeSpaceLayout({
        version: 1,
        navigation: { expanded: true, view: null },
        activity: {
          views: [{ ...validView, identityKey: "wrong-key" }],
          activeKey: validView.identityKey,
        },
        resources: {
          views: [],
          activeKey: null,
          collapsed: true,
          preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
        },
      }),
    ).toBeNull();

    expect(
      decodeSpaceLayout({
        version: 1,
        navigation: { expanded: true, view: null },
        activity: {
          views: [{ ...validView, messages: ["leaked-payload"] }],
          activeKey: validView.identityKey,
        },
        resources: {
          views: [],
          activeKey: null,
          collapsed: true,
          preferredWidthPx: RESOURCES_DEFAULT_WIDTH_PX,
        },
      }),
    ).toBeNull();

    const normalized = decodeSpaceLayout({
      version: 1,
      navigation: { expanded: true, view: null },
      activity: {
        views: [validView],
        activeKey: "nonexistent-key",
      },
      resources: {
        views: [],
        activeKey: "stale-key",
        collapsed: true,
        preferredWidthPx: 100,
      },
    });
    expect(normalized).not.toBeNull();
    expect(normalized?.activity.activeKey).toBe(validView.identityKey);
    expect(normalized?.resources.activeKey).toBeNull();
    expect(normalized?.resources.preferredWidthPx).toBe(RESOURCES_MIN_WIDTH_PX);
  });
});

describe("spaceStore", () => {
  it("protects default space from deletion and supports restore system default", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });

    const initial = store.getSnapshot();
    expect(initial.activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(initial.activeSpace.isDefault).toBe(true);
    expect(initial.activeSpace.saved.navigation.view?.resource.kind).toBe("contacts");
    expect(initial.activeSpace.saved.activity.views[0]?.resource.kind).toBe("conversation");
    expect(initial.activeSpace.saved.resources.collapsed).toBe(true);

    expect(store.deleteSpace(DEFAULT_SPACE_ID)).toBe(false);
    expect(store.renameSpace(DEFAULT_SPACE_ID, "Renamed")).toBe(false);
    expect(store.getSnapshot().spaces).toHaveLength(1);

    store.updateSavedLayout((layout) => ({
      ...layout,
      navigation: { ...layout.navigation, expanded: false },
      resources: { ...layout.resources, collapsed: false, preferredWidthPx: 440 },
    }));
    expect(store.getSnapshot().effectiveLayout.navigation.expanded).toBe(false);

    store.restoreDefaultSpace();
    const restored = store.getSnapshot();
    expect(restored.effectiveLayout.navigation.expanded).toBe(true);
    expect(restored.effectiveLayout.resources.collapsed).toBe(true);
    expect(restored.effectiveLayout.resources.preferredWidthPx).toBe(RESOURCES_DEFAULT_WIDTH_PX);
    expect(restored.temporaryStack).toHaveLength(0);
  });

  it("supports creating, renaming, duplicating, switching, and deleting custom spaces", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });

    const blankSpace = store.createSpace({ name: "Reading", mode: "blank" });
    expect(blankSpace.isDefault).toBe(false);
    expect(store.getSnapshot().activeSpaceId).toBe(blankSpace.id);
    expect(store.getSnapshot().effectiveLayout.activity.views).toHaveLength(0);

    expect(store.renameSpace(blankSpace.id, "   ")).toBe(false);
    expect(store.renameSpace(blankSpace.id, "Deep Reading")).toBe(true);
    expect(store.getSnapshot().activeSpace.name).toBe("Deep Reading");

    const copy = store.duplicateSpace(blankSpace.id, "Deep Reading Copy");
    expect(copy).not.toBeNull();
    expect(store.getSnapshot().activeSpaceId).toBe(copy!.id);
    expect(store.getSnapshot().spaces).toHaveLength(3);

    expect(store.deleteSpace(copy!.id)).toBe(true);
    expect(store.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(store.getSnapshot().spaces).toHaveLength(2);
  });

  it("persists saved layers with debounce under exodus:spaces:v1 and reloads cleanly", () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const store = createSpaceStore({ storage, persistDebounceMs: 120 });

      const custom = store.createSpace({ name: "Code", mode: "default" });
      store.updateSavedLayout((layout) => ({
        ...layout,
        resources: { ...layout.resources, collapsed: false, preferredWidthPx: 410 },
      }));

      expect(storage.data.get(SPACES_STORAGE_KEY)).toBeUndefined();
      vi.advanceTimersByTime(120);
      const raw = storage.data.get(SPACES_STORAGE_KEY);
      expect(raw).toBeDefined();
      store.dispose();

      using reloaded = createDisposableStore({ storage, persistDebounceMs: 120 });
      const snap = reloaded.getSnapshot();
      expect(snap.activeSpaceId).toBe(custom.id);
      expect(snap.activeSpace.name).toBe("Code");
      expect(snap.effectiveLayout.resources.preferredWidthPx).toBe(410);
      expect(snap.effectiveLayout.resources.collapsed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps temporary layer stack off disk and separate from saved layout until pinned", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });

    const savedSnapshotBefore = store.getSnapshot().activeSpace.saved;
    const fileRef = {
      kind: "file" as const,
      projectId: "proj-1" as ProjectId,
      path: "src/space/spaceStore.ts",
    };

    store.openResourceInTemporaryLayer(fileRef, { label: "Inspect store" });
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().effectiveLayout.resources.views).toHaveLength(1);
    expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(false);
    expect(store.getSnapshot().activeSpace.saved).toBe(savedSnapshotBefore);

    store.openFocusMode();
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(store.getSnapshot().effectivePresentation).toBe("focus");

    store.flushPersistence();
    const persistedBeforePin = decodePersistedSpaces(storage.data.get(SPACES_STORAGE_KEY) ?? "");
    expect(
      persistedBeforePin?.spaces[0]?.saved.resources.views ??
        store.getSnapshot().activeSpace.saved.resources.views,
    ).toHaveLength(0);

    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().effectivePresentation).toBe("dock");

    expect(store.pinTemporaryToSaved()).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().activeSpace.saved.resources.views).toHaveLength(1);
    expect(store.getSnapshot().activeSpace.saved.resources.views[0]?.identityKey).toBe(
      resourceRefIdentityKey(fileRef),
    );

    const persistedAfterPin = decodePersistedSpaces(storage.data.get(SPACES_STORAGE_KEY) ?? "");
    expect(persistedAfterPin?.spaces[0]?.saved.resources.views).toHaveLength(1);
  });

  it("emits zero network/RPC calls on space switch and persists disabled view flags", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const storage = createMemoryStorage();
      using store = createDisposableStore({ storage, persistDebounceMs: 0 });
      const second = store.createSpace({ name: "Secondary", mode: "default" });
      store.openResourceInTemporaryLayer({
        kind: "conversation",
        conversationId: "secondary-conv" as ConversationId,
      });

      expect(store.switchSpace(DEFAULT_SPACE_ID)).toBe(true);
      expect(store.getSnapshot().temporaryStack).toHaveLength(0);
      expect(store.switchSpace(second.id)).toBe(true);
      expect(store.getSnapshot().temporaryStack).toHaveLength(1);
      expect(fetchSpy).not.toHaveBeenCalled();

      expect(store.setViewKindEnabled("contacts", false, false)).toBe(false);
      expect(store.setViewKindEnabled("terminal", false, true)).toBe(true);
      expect(storage.data.get(DISABLED_VIEWS_STORAGE_KEY)).toContain("terminal");

      using reloaded = createDisposableStore({ storage, persistDebounceMs: 0 });
      expect(reloaded.getSnapshot().viewAvailabilityOverrides.terminal).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

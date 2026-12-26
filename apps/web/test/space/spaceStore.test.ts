import {
  EnvironmentId,
  type ConversationId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { ChatCircle, File, GitBranch, TerminalWindow, UsersThree } from "~/ui/icons";
import {
  createViewRef,
  DEFAULT_RESOURCES_PANE_ID,
  DEFAULT_SPACE_ID,
  MAX_EXTENSION_SECTIONS,
  resourcePanes,
  RESOURCES_DEFAULT_WIDTH_PX,
  type SpaceLayout,
} from "~/space/spaceLayout";
import { EXODUS_VIEW_MANIFESTS } from "~/space/exodusViewManifests";
import { decodePersistedSpaces } from "~/space/spaceLayoutCodec";
import { createSpaceLayoutServerPort } from "~/space/persistence/spaceLayoutServerPort";
import type { SpaceLayoutServerDocument, SpaceLayoutServerPort } from "~/space/spaceStore";
import {
  createSpaceStore,
  DISABLED_VIEWS_STORAGE_KEY,
  SPACES_STORAGE_KEY,
  type SpaceStore,
  type StorageLike,
} from "~/space/spaceStore";
import { defineViewManifest } from "~/space/viewRegistry";

const FILE_REF = { kind: "file", projectId: "proj-1" as ProjectId, path: "README.md" } as const;
const GIT_REF = { kind: "git", projectId: "proj-1" as ProjectId } as const;
const SECTION = {
  environmentId: EnvironmentId.make("local"),
  extensionId: "personal.notes",
  sectionId: "document.extract",
};

const CONTACTS_MANIFEST = defineViewManifest({
  kind: "contacts",
  domain: "relations",
  title: () => "Contacts",
  icon: UsersThree,
  containers: ["navigation"],
  identityKey: resourceRefIdentityKey,
  persistenceKey: resourceRefIdentityKey,
  load: async () => ({ default: () => null }),
  defaultEnabled: true,
  disableable: false,
});

const TERMINAL_MANIFEST = defineViewManifest({
  kind: "terminal",
  domain: "environment",
  title: (ref) => ref.terminalId,
  icon: TerminalWindow,
  containers: ["resources", "sheet", "focus"],
  identityKey: resourceRefIdentityKey,
  persistenceKey: resourceRefIdentityKey,
  load: async () => ({ default: () => null }),
  defaultEnabled: true,
  disableable: true,
});

const WIDE_FILE_MANIFEST = defineViewManifest({
  kind: "file",
  domain: "files",
  title: (ref) => ref.path,
  icon: File,
  containers: ["activity", "resources", "sheet", "focus"],
  identityKey: resourceRefIdentityKey,
  persistenceKey: resourceRefIdentityKey,
  widthHint: { preferredPx: 540, minPx: 360, maxPx: 720 },
  load: async () => ({ default: () => null }),
  defaultEnabled: true,
  disableable: true,
});

const GIT_MANIFEST = defineViewManifest({
  kind: "git",
  domain: "git",
  title: () => "Git",
  icon: GitBranch,
  containers: ["resources", "sheet"],
  identityKey: resourceRefIdentityKey,
  persistenceKey: resourceRefIdentityKey,
  load: async () => ({ default: () => null }),
  defaultEnabled: true,
  disableable: true,
});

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

describe("spaceStore", () => {
  it("keeps each window's selection and composer through offline edits and a remote layout update", async () => {
    const storage = createMemoryStorage();
    const windowStorage = createMemoryStorage();
    using left = createDisposableStore({ storage, windowStorage, persistDebounceMs: 0 });
    const other = left.createSpace({ name: "Reading", mode: "default" });
    let latest: SpaceLayoutServerDocument = { revision: 0, layout: {}, viewOverrides: {} };
    const subscribers = new Set<(document: SpaceLayoutServerDocument) => void>();
    const put = vi.fn<SpaceLayoutServerPort["put"]>(
      async ({ expectedRevision, layout, viewOverrides }) => {
        if (expectedRevision !== latest.revision) return { status: "conflict", latest };
        latest = { revision: latest.revision + 1, layout, viewOverrides };
        for (const receive of subscribers) receive(latest);
        return { status: "ok", document: latest };
      },
    );
    const port: SpaceLayoutServerPort = {
      read: async () => latest,
      subscribe: (receive) => {
        subscribers.add(receive);
        return () => subscribers.delete(receive);
      },
      put,
    };
    const detach = left.attachServer(port);
    await vi.waitFor(() => expect(left.getSnapshot().layoutSync).toBe("synced"));
    using right = createDisposableStore({
      storage,
      windowStorage: createMemoryStorage(),
      persistDebounceMs: 0,
    });
    const detachRight = right.attachServer(port);
    await Promise.resolve();
    expect(right.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    left.setComposerSlot({
      mode: "floating",
      floatingBounds: { x: 55, y: 20, width: 420, height: 240 },
    });
    right.switchSpace(other.id);
    expect(right.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    right.switchSpace(DEFAULT_SPACE_ID);
    await Promise.resolve();
    expect(put).toHaveBeenCalledTimes(1);
    detach();
    left.addViewToResources(FILE_REF);
    right.toggleNavigationExpanded();
    await vi.waitFor(() => expect(right.getSnapshot().layoutSync).toBe("synced"));
    const reconnect = left.attachServer(port);
    await vi.waitFor(() => expect(left.getSnapshot().layoutSync).toBe("synced"));
    expect(left.getSnapshot().activeSpaceId).toBe(other.id);
    expect(left.getSnapshot().effectiveLayout.composer.floatingBounds?.x).toBe(55);
    expect(right.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(JSON.stringify(latest.layout)).not.toContain("floatingBounds");
    right.switchSpace(other.id);
    expect(
      resourcePanes(right.getSnapshot().effectiveLayout.resources)[0]?.views[0]?.resource,
    ).toEqual(FILE_REF);
    expect(right.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    left.addViewToResources(GIT_REF);
    await vi.waitFor(() => expect(left.getSnapshot().layoutSync).toBe("synced"));
    const selected = (store: SpaceStore) =>
      resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.activeKey;
    expect(selected(left)).toBe(resourceRefIdentityKey(GIT_REF));
    expect(selected(right)).toBe(resourceRefIdentityKey(FILE_REF));
    const revision = latest.revision;
    right.activateView("resources", resourceRefIdentityKey(GIT_REF));
    left.activateView("resources", resourceRefIdentityKey(FILE_REF));
    await Promise.resolve();
    expect(latest.revision).toBe(revision);
    right.renameSpace(other.id, "Renamed");
    await vi.waitFor(() => expect(left.getSnapshot().activeSpace.name).toBe("Renamed"));
    expect(selected(left)).toBe(resourceRefIdentityKey(FILE_REF));
    expect(selected(right)).toBe(resourceRefIdentityKey(GIT_REF));
    using reload = createDisposableStore({ storage, windowStorage });
    expect(reload.getSnapshot().activeSpaceId).toBe(other.id);
    expect(reload.getSnapshot().effectiveLayout.composer.mode).toBe("floating");
    reconnect();
    detachRight();
  });

  it("drops temporary composer moves on Back and surfaces failed writes without losing the layout", async () => {
    using store = createDisposableStore({ storage: null });
    const initial = store.getSnapshot();
    store.openResourceInTemporaryLayer(FILE_REF);
    store.setComposerSlot({ mode: "floating" });
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("floating");
    expect(store.getSnapshot().activeSpace.saved).toBe(initial.activeSpace.saved);
    store.popTemporaryLayer();
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("docked");
    store.attachServer({
      read: async () => ({
        revision: 1,
        layout: { version: 3, activeSpaceId: DEFAULT_SPACE_ID, spaces: initial.spaces },
        viewOverrides: {},
      }),
      subscribe: () => () => {},
      put: async () => ({ status: "unavailable" }),
    });
    await Promise.resolve();
    store.openResourceInTemporaryLayer(FILE_REF);
    store.setComposerSlot({ mode: "floating" });
    expect(store.saveCurrentLayout()).toBe(true);
    await vi.waitFor(() => expect(store.getSnapshot().layoutSaveError).toBe("server"));
    expect(store.getSnapshot().layoutSync).toBe("pending");
    expect(store.getSnapshot().effectiveLayout.composer.mode).toBe("floating");
  });

  it("adopts a later window restoring the same section state as an earlier acknowledged edit", async () => {
    using store = createDisposableStore({ storage: null });
    const { activeSpaceId, spaces } = store.getSnapshot();
    let receive!: (value: SpaceLayoutServerDocument) => void;
    const saved: SpaceLayoutServerDocument[] = [];
    store.attachServer({
      read: async () => ({
        revision: 1,
        layout: { version: 3, activeSpaceId, spaces },
        viewOverrides: {},
      }),
      subscribe: (listener) => {
        receive = listener;
        return () => {};
      },
      put: async ({ expectedRevision, layout, viewOverrides }) => {
        const document = { revision: expectedRevision + 1, layout, viewOverrides };
        saved.push(document);
        return { status: "ok", document };
      },
    });
    await Promise.resolve();
    store.editNavigation({ action: "toggleExpanded", id: "rooms" });
    await vi.waitFor(() => expect(store.getSnapshot().layoutSync).toBe("synced"));
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    await vi.waitFor(() => expect(store.getSnapshot().layoutSync).toBe("synced"));
    expect(saved.map((d) => d.revision)).toEqual([2, 3]);
    receive({ ...saved[0]!, revision: 4 });
    expect(store.getSnapshot().effectiveLayout.navigation.sections?.[0]?.visible).toBe(true);
    await Promise.resolve();
    expect(saved).toHaveLength(2);
  });
  it("does not let a queued section edit overwrite another window after a late conflict", async () => {
    using store = createDisposableStore({ storage: null });
    using other = createDisposableStore({ storage: null });
    const document = (window: SpaceStore, revision: number) => ({
      revision,
      viewOverrides: {},
      layout: { version: 3, activeSpaceId: DEFAULT_SPACE_ID, spaces: window.getSnapshot().spaces },
    });
    const base = document(store, 1);
    other.editNavigation({ action: "up", id: "rooms" });
    const writes: number[] = [];
    const pending = Promise.withResolvers<Awaited<ReturnType<SpaceLayoutServerPort["put"]>>>();
    store.attachServer({
      read: async () => base,
      subscribe: () => () => {},
      put: (input) => {
        writes.push(input.expectedRevision);
        return pending.promise;
      },
    });
    await Promise.resolve();
    store.editNavigation({ action: "toggleExpanded", id: "rooms" });
    await vi.waitFor(() => expect(writes).toEqual([1]));
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    pending.resolve({ status: "conflict", latest: document(other, 2) });
    await vi.waitFor(() => expect(store.getSnapshot().layoutSync).toBe("conflict"));
    expect(writes).toEqual([1]);
    expect(store.chooseSavedLayout()).toBe(true);
    expect(store.getSnapshot().effectiveLayout.navigation).toEqual(
      other.getSnapshot().effectiveLayout.navigation,
    );
  });
  it("does not advance the write revision past unreadable groups and recovers from a valid snapshot", async () => {
    using store = createDisposableStore({ storage: null });
    const { activeSpace, activeSpaceId } = store.getSnapshot();
    const room = { id: "rooms", visible: true, expanded: true };
    const broken = {
      revision: 4,
      viewOverrides: {},
      layout: {
        version: 3,
        activeSpaceId,
        spaces: [
          {
            ...activeSpace,
            saved: {
              ...activeSpace.saved,
              navigation: { ...activeSpace.saved.navigation, sections: [room, room] },
            },
          },
        ],
      },
    };
    let receive!: (value: SpaceLayoutServerDocument) => void;
    const revisions: number[] = [];
    store.attachServer({
      read: async () => broken,
      subscribe: (listener) => {
        receive = listener;
        return () => {};
      },
      put: async (input) => {
        revisions.push(input.expectedRevision);
        return { status: "conflict", latest: broken };
      },
    });
    await Promise.resolve();
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    await vi.waitFor(() => expect(store.getSnapshot().layoutSync).toBe("pending"));
    await Promise.resolve();
    expect(revisions).toEqual([0]);
    receive({
      revision: 5,
      layout: { version: 3, activeSpaceId, spaces: store.getSnapshot().spaces },
      viewOverrides: {},
    });
    expect(store.getSnapshot().layoutSync).toBe("synced");
  });

  it("round trips to the legacy representation when order and visibility are restored", () => {
    using store = createDisposableStore({ storage: null });
    const initial = store.getSnapshot().effectiveLayout;
    store.editNavigation({ action: "up", id: "rooms" });
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    store.editNavigation({ action: "down", id: "rooms" });
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    expect(store.getSnapshot().effectiveLayout).toStrictEqual(initial);
  });
  it("saves section edits by space, drops temporary edits on Back and resets only the groups", () => {
    const storage = createMemoryStorage();
    const windowStorage = createMemoryStorage();
    using store = createDisposableStore({ storage, windowStorage, persistDebounceMs: 0 });
    store.addViewToResources(FILE_REF);
    store.toggleNavigationExpanded();
    const original = store.getSnapshot().effectiveLayout;
    const b = store.createSpace({ name: "B", mode: "current" });
    store.editNavigation({ action: "up", id: "rooms" });
    store.editNavigation({ action: "toggleExpanded", id: "rooms" });
    store.editNavigation({ action: "toggleVisible", id: "neighbors" });
    const custom = store.getSnapshot().effectiveLayout;
    expect(custom.navigation.sections).toEqual([
      { id: "rooms", visible: true, expanded: false },
      { id: "neighbors", visible: false, expanded: true },
    ]);
    store.switchSpace(DEFAULT_SPACE_ID);
    expect(store.getSnapshot().effectiveLayout).toEqual(original);
    store.switchSpace(b.id);
    expect(store.openResourceInTemporaryLayer({ ...FILE_REF, path: "other.md" })).toBe(true);
    store.editNavigation({ action: "reset" });
    expect(store.getSnapshot().effectiveLayout.navigation.sections).toBeUndefined();
    store.popTemporaryLayer();
    expect(store.getSnapshot().effectiveLayout).toEqual(custom);
    store.flushPersistence();
    using reopened = createDisposableStore({ storage, windowStorage });
    expect(reopened.getSnapshot().effectiveLayout).toEqual(custom);
    reopened.editNavigation({ action: "reset" });
    expect(reopened.getSnapshot().effectiveLayout).toEqual(original);
  });
  it("preserves extension entries when built-in groups move, reload and reset in either edit order", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    store.setExtensionSection(SECTION, true);
    store.editNavigation({ action: "up", id: "rooms" });
    const custom = store.getSnapshot().effectiveLayout.navigation;
    expect(custom.extensionSections).toEqual([SECTION]);
    expect(custom.sections?.[0]?.id).toBe("rooms");
    store.flushPersistence();
    using reopened = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(reopened.getSnapshot().effectiveLayout.navigation).toStrictEqual(custom);
    reopened.setExtensionSection(SECTION, false);
    expect(reopened.getSnapshot().effectiveLayout.navigation.sections).toEqual(custom.sections);
    reopened.setExtensionSection(SECTION, true);
    expect(JSON.stringify(reopened.getSnapshot().effectiveLayout.navigation)).toBe(
      JSON.stringify(custom),
    );
    reopened.editNavigation({ action: "reset" });
    const reset = reopened.getSnapshot().effectiveLayout.navigation;
    expect(reset.sections).toBeUndefined();
    expect(reset.extensionSections).toEqual([SECTION]);
  });

  it("persists section membership only in the edited Space and drops temporary changes on Back", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    const original = store.getSnapshot().effectiveLayout;
    const copy = store.createSpace({ name: "Reading", mode: "current" });
    const ref = { ...SECTION };
    expect(store.setExtensionSection(ref, true)).toBe(true);
    ref.sectionId = "other";
    const added = store.getSnapshot();
    expect(added.effectiveLayout.navigation.extensionSections).toEqual([SECTION]);
    expect(store.setExtensionSection(SECTION, true)).toBe(true);
    expect(store.getSnapshot()).toBe(added);
    expect(store.openResourceInTemporaryLayer(FILE_REF)).toBe(true);
    expect(store.setExtensionSection(SECTION, false)).toBe(true);
    expect(store.getSnapshot().effectiveLayout.navigation.extensionSections).toBeUndefined();
    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().effectiveLayout.navigation.extensionSections).toEqual([SECTION]);
    store.switchSpace(DEFAULT_SPACE_ID);
    expect(store.getSnapshot().effectiveLayout).toEqual(original);
    store.flushPersistence();
    using reopened = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(reopened.getSnapshot().effectiveLayout).toEqual(original);
    reopened.switchSpace(copy.id);
    expect(reopened.getSnapshot().effectiveLayout.navigation.extensionSections).toEqual([SECTION]);
    expect(reopened.setExtensionSection(SECTION, false)).toBe(true);
    expect(reopened.getSnapshot().effectiveLayout).toStrictEqual(original);
  });

  it("refuses malformed or excess sections without making the layout unsavable", () => {
    using store = createDisposableStore({ storage: null });
    const withPayload = { ...SECTION, source: "private" };
    expect(store.setExtensionSection(withPayload, true)).toBe(false);
    for (let i = 0; i < MAX_EXTENSION_SECTIONS; i++) {
      expect(store.setExtensionSection({ ...SECTION, sectionId: `section-${i}` }, true)).toBe(true);
    }
    const full = store.getSnapshot();
    expect(store.setExtensionSection(SECTION, true)).toBe(false);
    expect(store.getSnapshot()).toBe(full);
    expect(store.setExtensionSection({ ...SECTION, sectionId: "section-0" }, false)).toBe(true);
    expect(store.setExtensionSection(SECTION, true)).toBe(true);
  });

  it("rejects an old Space revision even when the new Space shares the same layout", () => {
    using store = createDisposableStore({ storage: null });
    store.addViewToResources(FILE_REF);
    const defaultSpace = store.getSnapshot();
    const copy = store.duplicateSpace(DEFAULT_SPACE_ID)!;
    expect(store.getSnapshot().effectiveLayout).toBe(defaultSpace.effectiveLayout);
    expect(
      store.applyDockCommand(
        {
          kind: "close-tab",
          location: { container: "resources", paneIndex: 0 },
          identityKey: resourceRefIdentityKey(FILE_REF),
        },
        defaultSpace.revision,
      ),
    ).toBe(false);
    expect(store.getSnapshot().activeSpace).toBe(copy);
  });

  it("opens another resource alongside its tab without reordering a tab already open", () => {
    using store = createDisposableStore({ storage: null });
    const alpha = FILE_REF;
    const beta = { ...FILE_REF, path: "beta.md" };
    const gamma = { ...FILE_REF, path: "gamma.md" };
    const a = resourceRefIdentityKey(alpha);
    const b = resourceRefIdentityKey(beta);
    const c = resourceRefIdentityKey(gamma);
    store.addViewToResources(alpha);
    store.openViewInPane(beta, { container: "resources", alongsideIdentityKey: a });
    store.openViewInPane(gamma, { container: "resources", alongsideIdentityKey: b });
    store.openViewInPane(alpha, { container: "resources", alongsideIdentityKey: c });
    const [pane] = resourcePanes(store.getSnapshot().effectiveLayout.resources);
    expect(pane?.views.map((view) => view.identityKey)).toEqual([a, b, c]);
    expect(pane?.activeKey).toBe(a);
  });

  it("opens a sibling in a temporary layer without saving either file to the Space", () => {
    using store = createDisposableStore({ storage: null });
    const beta = { ...FILE_REF, path: "beta.md" };
    const prior = store.getSnapshot().activeSpace.saved;
    expect(store.openResourceInTemporaryLayer(FILE_REF)).toBe(true);
    expect(
      store.openViewInPane(beta, {
        container: "resources",
        alongsideIdentityKey: resourceRefIdentityKey(FILE_REF),
      }),
    ).toBe(true);
    const snapshot = store.getSnapshot();
    expect(snapshot.temporaryStack).toHaveLength(1);
    expect(snapshot.activeSpace.saved).toBe(prior);
    const [pane] = resourcePanes(snapshot.effectiveLayout.resources);
    expect(pane?.views.map((view) => view.resource)).toEqual([FILE_REF, beta]);
    expect(pane?.activeKey).toBe(resourceRefIdentityKey(beta));
    store.popTemporaryLayer();
    expect(store.getSnapshot().effectiveLayout).toBe(prior);
  });

  it("rejects resource payloads and malformed layouts without losing saved Spaces on reload", () => {
    const storage = createMemoryStorage();
    const windowStorage = createMemoryStorage();
    using store = createDisposableStore({ storage, windowStorage, persistDebounceMs: 0 });
    const first = store.createSpace({ name: "Writing", mode: "blank" });
    const last = store.createSpace({ name: "Reading", mode: "blank" });
    const invalidRef = { ...FILE_REF, contents: "must never be persisted" };
    expect(() => store.openResourceInTemporaryLayer(invalidRef)).toThrow();
    expect(store.saveCurrentLayout()).toBe(false);
    expect(() =>
      store.updateSavedLayout((layout) => ({
        ...layout,
        resources: {
          ...layout.resources,
          panes: [
            {
              id: DEFAULT_RESOURCES_PANE_ID,
              views: [{ ...createViewRef(FILE_REF), resource: invalidRef }],
              activeKey: resourceRefIdentityKey(FILE_REF),
            },
          ],
        },
      })),
    ).toThrow("Invalid Space layout");
    expect(() =>
      store.pushTemporaryLayer({
        ...last.saved,
        resources: { ...last.saved.resources, preferredWidthPx: Number.NaN },
      }),
    ).toThrow("Invalid Space layout");
    expect(store.getSnapshot().activeSpace.saved).toBe(last.saved);

    expect(store.openResourceInTemporaryLayer(FILE_REF)).toBe(true);
    expect(store.saveCurrentLayout()).toBe(true);
    using reloaded = createDisposableStore({ storage, windowStorage, persistDebounceMs: 0 });
    expect(reloaded.getSnapshot().spaces.map((space) => space.id)).toEqual([
      "default",
      first.id,
      last.id,
    ]);
    expect(
      resourcePanes(reloaded.getSnapshot().effectiveLayout.resources)[0]!.views[0]?.resource,
    ).toEqual(FILE_REF);
    expect(storage.getItem(SPACES_STORAGE_KEY)).not.toContain("contents");
    expect(JSON.parse(storage.getItem(SPACES_STORAGE_KEY)!).version).toBe(3);
  });

  it.each(["{", '{"version":1,"activeSpaceId":"default","spaces":[]}'])(
    "preserves unreadable storage during navigation changes until explicit restore",
    (raw) => {
      const storage = createMemoryStorage({ [SPACES_STORAGE_KEY]: raw });
      using store = createDisposableStore({ storage, persistDebounceMs: 10 });
      store.toggleNavigationExpanded();
      store.flushPersistence();
      expect(storage.getItem(SPACES_STORAGE_KEY)).toBe(raw);
      expect(storage.setCalls).toBe(0);
      store.restoreDefaultSpace();
      store.flushPersistence();
      expect(decodePersistedSpaces(storage.getItem(SPACES_STORAGE_KEY)!)).not.toBeNull();
    },
  );

  it("restores the exact predecessor when closing the last temporary tab or dismissing Focus", () => {
    using store = createDisposableStore({ storage: null });
    store.setResourcesCollapsed(false);
    const saved = store.getSnapshot().effectiveLayout;
    store.openResourceInTemporaryLayer(FILE_REF);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.closeView("resources", resourceRefIdentityKey(FILE_REF));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().effectiveLayout).toBe(saved);

    store.openFocusMode(FILE_REF);
    listener.mockClear();
    store.setResourcesCollapsed(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().effectiveLayout).toBe(saved);
    expect(saved.resources.collapsed).toBe(false);
    unsubscribe();
  });

  it("switches, closes and reopens resources with independent per-Space reading widths", () => {
    const storage = createMemoryStorage();
    const options = { storage, viewManifests: EXODUS_VIEW_MANIFESTS, persistDebounceMs: 0 };
    using store = createDisposableStore(options);
    const device = { kind: "device", hostId: "local", deviceId: "emulator" } as const;
    const terminal = { kind: "terminal", terminalId: "term-1" } as const;
    const width = () => store.getSnapshot().effectiveLayout.resources.preferredWidthPx;
    const drag = (size: number) => store.commitResourcesWidth(store.getSnapshot().revision, size);
    store.addViewToResources(GIT_REF);
    expect(width()).toBe(640);
    store.addViewToResources(device);
    expect(width()).toBe(460);
    drag(390);
    store.openViewInPane(GIT_REF, { container: "resources", paneId: DEFAULT_RESOURCES_PANE_ID });
    expect(width()).toBe(640);
    drag(728);
    store.openViewInPane(terminal, {
      container: "resources",
      alongsideIdentityKey: resourceRefIdentityKey(device),
    });
    expect(width()).toBe(RESOURCES_DEFAULT_WIDTH_PX);
    drag(415);
    store.addViewToResources({ kind: "attention" });
    expect(width()).toBe(415);
    store.activateView("resources", resourceRefIdentityKey(device));
    expect(width()).toBe(390);
    store.activateView("resources", resourceRefIdentityKey(GIT_REF));
    expect(width()).toBe(728);
    store.closeView("resources", resourceRefIdentityKey(GIT_REF));
    expect(width()).toBe(390);
    store.createSpace({ name: "Clean", mode: "blank" });
    store.addViewToResources(device);
    expect(width()).toBe(460);
    store.switchSpace(DEFAULT_SPACE_ID);
    store.flushPersistence();
    using reloaded = createDisposableStore(options);
    reloaded.addViewToResources(GIT_REF);
    expect(reloaded.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBe(728);
    reloaded.resetResourcesWidth(reloaded.getSnapshot().revision);
    expect(reloaded.getSnapshot().effectiveLayout.resources).toMatchObject({
      preferredWidthPx: 640,
      manualWidthsPx: { device: 390, shared: 415 },
    });
    expect(reloaded.getSnapshot().effectiveLayout.resources.manualWidthsPx).not.toHaveProperty(
      "git",
    );
  });

  it("borrows room for the active detail only, without pinning, persisting or overriding a drag", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({
      storage,
      viewManifests: EXODUS_VIEW_MANIFESTS,
      persistDebounceMs: 0,
    });
    store.addViewToResources(GIT_REF);
    const before = store.getSnapshot();
    const saved = storage.data.get(SPACES_STORAGE_KEY);
    const request = (width: number | null) =>
      store.requestResourcesWidth(store.getSnapshot().revision, GIT_REF, width);
    expect(store.requestResourcesWidth(before.revision, FILE_REF, 860)).toBe(false);
    expect(request(800)).toBe(true);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBe(800);
    expect(store.getSnapshot().effectiveLayout).toBe(before.effectiveLayout);
    expect(store.commitResourcesWidth(before.revision, 780)).toBe(false);
    request(null);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBeUndefined();
    request(812);
    store.openResourceInTemporaryLayer(FILE_REF);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBeUndefined();
    store.addViewToResources(GIT_REF);
    request(852);
    store.commitResourcesWidth(store.getSnapshot().revision, 450);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBeUndefined();
    expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBe(450);
    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().effectiveLayout).toBe(before.effectiveLayout);
    expect(storage.data.get(SPACES_STORAGE_KEY)).toBe(saved);
    request(802);
    store.addViewToResources(FILE_REF);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBeUndefined();
    store.activateView("resources", resourceRefIdentityKey(GIT_REF));
    expect(store.getSnapshot().effectiveLayout.resources.preferredWidthPx).toBe(640);
    expect(store.getSnapshot().requestedResourcesWidthPx).toBeUndefined();
  });

  it("rejects old resize revisions across Space and layer changes and applies only current width", () => {
    using store = createDisposableStore({ storage: null });
    const original = store.getSnapshot();
    const blank = store.createSpace({ name: "Blank", mode: "blank" });
    expect(store.commitResourcesWidth(original.revision, 480)).toBe(false);
    expect(store.getSnapshot().effectiveLayout).toBe(blank.saved);

    const blankRevision = store.getSnapshot().revision;
    store.openResourceInTemporaryLayer(FILE_REF);
    const current = store.getSnapshot();
    expect(store.commitResourcesWidth(blankRevision, 480)).toBe(false);
    expect(store.commitResourcesWidth(current.revision, 480)).toBe(true);
    expect(store.getSnapshot().effectiveLayout).toEqual({
      ...current.effectiveLayout,
      resources: {
        ...current.effectiveLayout.resources,
        preferredWidthPx: 480,
        manualWidthsPx: { shared: 480 },
      },
    });
    expect(store.getSnapshot().activeSpace.saved).toBe(blank.saved);
  });

  it("rejects disallowed groups and moves an identity atomically between allowed groups", () => {
    using store = createDisposableStore({
      storage: null,
      viewManifests: [
        CONTACTS_MANIFEST,
        TERMINAL_MANIFEST,
        defineViewManifest({
          kind: "conversation",
          domain: "conversation",
          title: (ref) => ref.conversationId,
          icon: ChatCircle,
          containers: ["activity", "resources"],
          identityKey: resourceRefIdentityKey,
          persistenceKey: resourceRefIdentityKey,
          load: async () => ({ default: () => null }),
          defaultEnabled: true,
          disableable: false,
        }),
      ],
    });
    const extraConv = createViewRef({
      kind: "conversation",
      conversationId: "extra" as ConversationId,
      presentation: "timeline",
    });
    store.updateSavedLayout((layout) => ({
      ...layout,
      activity: {
        anchor: "interaction-target",
        extras: { views: [extraConv], activeKey: extraConv.identityKey },
      },
    }));
    const saved = store.getSnapshot().activeSpace.saved;
    expect(
      store.openResourceInTemporaryLayer(
        { kind: "terminal", terminalId: "term" },
        { container: "activity" },
      ),
    ).toBe(false);
    expect(store.openResourceInTemporaryLayer({ kind: "contacts" })).toBe(false);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);

    expect(() =>
      store.pushTemporaryLayer({
        ...saved,
        resources: {
          ...saved.resources,
          panes: [
            {
              id: DEFAULT_RESOURCES_PANE_ID,
              views: [extraConv],
              activeKey: extraConv.identityKey,
            },
          ],
        } as SpaceLayout["resources"],
      }),
    ).toThrow("Invalid Space layout");
    expect(store.openResourceInTemporaryLayer(extraConv.resource)).toBe(true);
    expect(store.getSnapshot().effectiveLayout.activity.extras.views).toEqual([]);
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]!.views).toEqual([
      extraConv,
    ]);
    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().effectiveLayout).toBe(saved);
  });

  it("starts with a single Default space, protects it from deletion, and supports direct drag persistence", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({
      storage,
      persistDebounceMs: 0,
      viewManifests: [CONTACTS_MANIFEST, WIDE_FILE_MANIFEST, GIT_MANIFEST],
    });

    const initial = store.getSnapshot();
    expect(initial.spaces).toHaveLength(1);
    expect(initial.activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(initial.activeSpace.isDefault).toBe(true);
    expect(initial.activeSpace.saved.navigation.view?.resource.kind).toBe("contacts");
    expect(initial.activeSpace.saved.activity.anchor).toBe("interaction-target");
    expect(initial.activeSpace.saved.activity.extras.views).toEqual([]);
    expect(initial.activeSpace.saved.resources.collapsed).toBe(true);
    expect(resourcePanes(initial.activeSpace.saved.resources)).toHaveLength(1);

    expect(store.deleteSpace(DEFAULT_SPACE_ID)).toBe(false);
    expect(store.renameSpace(DEFAULT_SPACE_ID, "Renamed")).toBe(false);

    // Adding views directly persists into saved and applies manifest widthHint.
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    expect(store.getSnapshot().activeSpace.saved.resources.preferredWidthPx).toBe(540);
    expect(store.addViewToResources(GIT_REF)).toBe(true);

    // The saved layer is the current layer, so this split reloads with the tree.
    // applyDockCommand does not save a temporary layer or clear its back stack.
    expect(
      store.applyDockCommand({
        kind: "split-resources",
        identityKey: resourceRefIdentityKey(GIT_REF),
        orientation: "horizontal",
      }),
    ).toBe(true);
    expect(resourcePanes(store.getSnapshot().activeSpace.saved.resources)).toHaveLength(2);
    const splitRoot = store.getSnapshot().activeSpace.saved.resources.root;
    if (splitRoot.kind !== "split") throw new Error("expected a resource split");
    store.setSplitRatio(splitRoot.id, 0.62);
    expect(store.getSnapshot().activeSpace.saved.resources.root).toMatchObject({
      kind: "split",
      ratio: 0.62,
    });

    // Reload verifies v3 persistence of the split tree and ratio.
    using reloaded = createDisposableStore({
      storage,
      persistDebounceMs: 0,
      viewManifests: [CONTACTS_MANIFEST, WIDE_FILE_MANIFEST, GIT_MANIFEST],
    });
    expect(resourcePanes(reloaded.getSnapshot().activeSpace.saved.resources)).toHaveLength(2);
    expect(reloaded.getSnapshot().activeSpace.saved.resources.root).toMatchObject({
      kind: "split",
      ratio: 0.62,
    });

    // Closing last view of pane 1 merges back to 1 pane.
    reloaded.closeView("resources", resourceRefIdentityKey(GIT_REF), 1);
    expect(resourcePanes(reloaded.getSnapshot().activeSpace.saved.resources)).toHaveLength(1);

    // Restoring default resets Default space back to clean system default.
    reloaded.restoreDefaultSpace();
    const restored = reloaded.getSnapshot();
    expect(restored.effectiveLayout.navigation.expanded).toBe(true);
    expect(restored.effectiveLayout.resources.collapsed).toBe(true);
    expect(restored.effectiveLayout.resources.preferredWidthPx).toBe(RESOURCES_DEFAULT_WIDTH_PX);
    expect(resourcePanes(restored.effectiveLayout.resources)).toHaveLength(1);
    expect(resourcePanes(restored.effectiveLayout.resources)[0]!.views).toHaveLength(0);
  });

  it("supports creating, renaming, duplicating, switching, and deleting custom spaces", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });

    const customSpace = store.createSpace({ name: "Reading", mode: "blank" });
    expect(customSpace.isDefault).toBe(false);
    expect(store.getSnapshot().activeSpaceId).toBe(customSpace.id);
    expect(store.getSnapshot().effectiveLayout.activity.extras.views).toHaveLength(0);

    expect(store.renameSpace(customSpace.id, "   ")).toBe(false);
    expect(store.renameSpace(customSpace.id, "Deep Reading")).toBe(true);
    expect(store.getSnapshot().activeSpace.name).toBe("Deep Reading");

    const copy = store.duplicateSpace(customSpace.id, "Deep Reading Copy");
    expect(copy).not.toBeNull();
    expect(store.getSnapshot().activeSpaceId).toBe(copy!.id);
    expect(store.getSnapshot().spaces).toHaveLength(3);

    expect(store.deleteSpace(copy!.id)).toBe(true);
    expect(store.getSnapshot().activeSpaceId).toBe(DEFAULT_SPACE_ID);
    expect(store.getSnapshot().spaces).toHaveLength(2);
  });

  it("persists saved layers with debounce under exodus:spaces:v1 as v2 and reloads cleanly", () => {
    vi.useFakeTimers();
    try {
      const storage = createMemoryStorage();
      const windowStorage = createMemoryStorage();
      const store = createSpaceStore({ storage, windowStorage, persistDebounceMs: 120 });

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

      using reloaded = createDisposableStore({ storage, windowStorage, persistDebounceMs: 120 });
      const snap = reloaded.getSnapshot();
      expect(snap.activeSpaceId).toBe(custom.id);
      expect(snap.activeSpace.name).toBe("Code");
      expect(snap.effectiveLayout.resources.preferredWidthPx).toBe(410);
      expect(snap.effectiveLayout.resources.collapsed).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves the visible arrangement into a new space without copying focus or changing the source", () => {
    const storage = createMemoryStorage();
    const windowStorage = createMemoryStorage();
    using store = createDisposableStore({ storage, windowStorage });
    const original = store.getSnapshot().activeSpace.saved;
    store.openResourceInTemporaryLayer(FILE_REF);
    store.openFocusMode();
    const visible = store.getSnapshot().effectiveLayout;
    expect(visible).not.toEqual(original);
    const created = store.createSpace({ name: "Reading", mode: "current" });
    expect(created.saved).toEqual(visible);
    expect(store.getSnapshot().effectivePresentation).toBe("dock");
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    store.flushPersistence();
    using reopened = createDisposableStore({ storage, windowStorage });
    expect(reopened.getSnapshot().activeSpace.id).toBe(created.id);
    expect(reopened.getSnapshot().activeSpace.saved).toEqual(visible);
    reopened.switchSpace(DEFAULT_SPACE_ID);
    expect(reopened.getSnapshot().effectiveLayout).toEqual(original);
    store.switchSpace(DEFAULT_SPACE_ID);
    expect(store.getSnapshot().effectivePresentation).toBe("focus");
    expect(store.getSnapshot().activeSpace.saved).toEqual(original);
  });

  it("keeps temporary layer stack off disk and separate from saved layout until explicitly saved", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });

    const savedSnapshotBefore = store.getSnapshot().activeSpace.saved;
    const fileRef = {
      kind: "file" as const,
      projectId: "proj-1" as ProjectId,
      path: "src/space/spaceStore.ts",
    };

    store.openResourceInTemporaryLayer(fileRef);
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]!.views).toHaveLength(1);
    expect(store.getSnapshot().effectiveLayout.resources.collapsed).toBe(false);
    expect(store.getSnapshot().activeSpace.saved).toBe(savedSnapshotBefore);

    store.openFocusMode();
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(store.getSnapshot().effectivePresentation).toBe("focus");

    store.flushPersistence();
    const persistedBeforeSave = decodePersistedSpaces(storage.data.get(SPACES_STORAGE_KEY) ?? "");
    const persistedResources = persistedBeforeSave?.spaces[0]?.saved.resources;
    expect(
      (persistedResources
        ? resourcePanes(persistedResources)[0]?.views
        : resourcePanes(store.getSnapshot().activeSpace.saved.resources)[0]?.views) ?? [],
    ).toHaveLength(0);

    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().effectivePresentation).toBe("dock");

    expect(store.saveCurrentLayout()).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(resourcePanes(store.getSnapshot().activeSpace.saved.resources)[0]!.views).toHaveLength(
      1,
    );
    expect(
      resourcePanes(store.getSnapshot().activeSpace.saved.resources)[0]!.views[0]?.identityKey,
    ).toBe(resourceRefIdentityKey(fileRef));

    const persistedAfterSave = decodePersistedSpaces(storage.data.get(SPACES_STORAGE_KEY) ?? "");
    const savedResources = persistedAfterSave?.spaces[0]?.saved.resources;
    expect(savedResources ? resourcePanes(savedResources)[0]?.views : []).toHaveLength(1);
  });

  it("persists space order without activating a moved space or changing its layout", () => {
    const storage = createMemoryStorage();
    const windowStorage = createMemoryStorage();
    using store = createDisposableStore({ storage, windowStorage, persistDebounceMs: 0 });
    const second = store.createSpace({ name: "Reading", mode: "current" });
    const third = store.createSpace({ name: "Writing", mode: "blank" });
    const before = store.getSnapshot();
    expect(store.moveSpace(second.id, -1)).toBe(true);
    expect(store.moveSpace(second.id, -1)).toBe(false);
    expect(store.moveSpace("missing", 1)).toBe(false);
    expect(store.getSnapshot().activeSpaceId).toBe(before.activeSpaceId);
    expect(store.getSnapshot().effectiveLayout).toEqual(before.effectiveLayout);
    store.flushPersistence();
    using reopened = createDisposableStore({ storage, windowStorage });
    expect(reopened.getSnapshot().spaces.map(({ id }) => id)).toEqual([
      second.id,
      DEFAULT_SPACE_ID,
      third.id,
    ]);
    expect(reopened.getSnapshot().activeSpaceId).toBe(before.activeSpaceId);
  });

  it("emits zero network/RPC calls on space switch and persists disabled view flags", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const storage = createMemoryStorage();
      const viewManifests = [CONTACTS_MANIFEST, TERMINAL_MANIFEST];
      using store = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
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

      expect(store.setViewKindEnabled("contacts", false)).toBe(false);
      expect(store.setViewKindEnabled("terminal", false)).toBe(true);
      expect(storage.data.get(DISABLED_VIEWS_STORAGE_KEY)).toContain("terminal");

      using reloaded = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
      expect(reloaded.registry.isEnabled("terminal")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a temporary preview, including a Fork, after float, dock, and split", () => {
    const storage = createMemoryStorage();
    const viewManifests = [CONTACTS_MANIFEST, WIDE_FILE_MANIFEST];
    using store = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    const saved = JSON.stringify(store.getSnapshot().activeSpace.saved);
    const preview = { kind: "preview", sessionId: "preview-session" } as const;
    const fork = {
      kind: "conversation",
      conversationId: "fork-1" as ConversationId,
    } as const;
    const previewKey = resourceRefIdentityKey(preview);
    const forkKey = resourceRefIdentityKey(fork);

    expect(store.openResourceInTemporaryLayer(preview)).toBe(true);
    expect(store.openResourceInTemporaryLayer(fork)).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(
      store.applyDockCommand({
        kind: "split-resources",
        identityKey: forkKey,
        orientation: "horizontal",
      }),
    ).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(resourcePanes(store.getSnapshot().effectiveLayout.resources)).toHaveLength(2);
    expect(store.applyDockCommand({ kind: "float-view", identityKey: forkKey })).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(store.getSnapshot().effectiveLayout.floating).toHaveLength(1);
    expect(store.applyDockCommand({ kind: "dock-back", identityKey: forkKey })).toBe(true);
    expect(store.applyDockCommand({ kind: "float-view", identityKey: previewKey })).toBe(true);
    expect(store.applyDockCommand({ kind: "dock-back", identityKey: previewKey })).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(2);
    expect(store.getSnapshot().effectiveLayout.floating).toHaveLength(0);
    expect(JSON.stringify(store.getSnapshot().activeSpace.saved)).toBe(saved);

    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.popTemporaryLayer()).toBe(true);
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    store.flushPersistence();

    using reopened = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    const restored = JSON.stringify(reopened.getSnapshot().activeSpace.saved);
    expect(restored).toBe(saved);
    expect(restored).not.toContain("preview-session");
    expect(restored).not.toContain("fork-1");
  });

  it("keeps a failed layout read pending until a real empty snapshot allows upload", async () => {
    using store = createDisposableStore({ storage: createMemoryStorage(), persistDebounceMs: 0 });
    expect(store.getSnapshot().layoutSync).toBe("synced");
    const observed = vi.fn(() => store.getSnapshot().layoutSync);
    const unsubscribe = store.subscribe(observed);
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    unsubscribe();
    expect(observed).toHaveBeenCalledTimes(1);
    expect(observed).toHaveReturnedWith("pending");
    const offline = new Error("Layout unavailable");
    const empty = { revision: 0, layout: {}, viewOverrides: {} };
    const put = vi.fn(async () => AsyncResult.success({ ...empty, revision: 1 }));
    let publish!: (document: SpaceLayoutServerDocument) => void;
    const port = createSpaceLayoutServerPort({
      read: async () => AsyncResult.failure(Cause.fail(offline)),
      subscribe: (onDocument) => {
        publish = onDocument;
        return () => {};
      },
      put,
    });
    const read = port.read();
    const detach = store.attachServer({ ...port, read: () => read });
    try {
      await expect(read).rejects.toBe(offline);
      expect(put).not.toHaveBeenCalled();
      expect(store.getSnapshot().layoutSync).toBe("pending");
      publish(empty);
      await vi.waitFor(() => expect(store.getSnapshot().layoutSync).toBe("synced"));
      expect(put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedRevision: 0 }));
    } finally {
      detach();
    }
  });

  it("uploads a local cache to an empty server document and adopts a conflicting revision", async () => {
    using store = createDisposableStore({ storage: createMemoryStorage(), persistDebounceMs: 0 });
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    const localKey = resourceRefIdentityKey(FILE_REF);
    const releases: Array<(result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>) => void> = [];
    const puts: number[] = [];
    const port: SpaceLayoutServerPort = {
      read: async () => ({ revision: 0, layout: {}, viewOverrides: {} }),
      subscribe: () => () => {},
      put: (input) =>
        new Promise((resolve) => {
          puts.push(input.expectedRevision);
          releases.push(resolve);
        }),
    };
    const detach = store.attachServer(port);
    await vi.waitFor(() => expect(puts).toEqual([0]));
    releases[0]?.({
      status: "ok",
      document: { revision: 1, layout: { version: 3 }, viewOverrides: {} },
    });
    await Promise.resolve();
    await Promise.resolve();
    store.toggleNavigationExpanded();
    await vi.waitFor(() => expect(puts).toEqual([0, 1]));
    const remoteSaved = store.getSnapshot().activeSpace.saved;
    releases[1]?.({
      status: "conflict",
      latest: {
        revision: 4,
        layout: {
          version: 3,
          activeSpaceId: DEFAULT_SPACE_ID,
          spaces: [
            {
              id: DEFAULT_SPACE_ID,
              name: "Remote",
              isDefault: true,
              saved: remoteSaved,
            },
          ],
        },
        viewOverrides: {},
      },
    });
    await vi.waitFor(() => expect(store.getSnapshot().activeSpace.name).toBe("Remote"));
    expect(
      resourcePanes(store.getSnapshot().effectiveLayout.resources)[0]?.views[0]?.identityKey,
    ).toBe(localKey);
    detach();
  });

  it("keeps the second local edit when the first server write is still in flight", async () => {
    const storage = createMemoryStorage();
    const viewManifests = [WIDE_FILE_MANIFEST, GIT_MANIFEST];
    using store = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    let revision = 0;
    let latest: {
      revision: number;
      layout: Readonly<Record<string, unknown>>;
      viewOverrides: Readonly<Record<string, boolean>>;
    } = { revision: 0, layout: {}, viewOverrides: {} };
    const pending: Array<{
      readonly input: Parameters<SpaceLayoutServerPort["put"]>[0];
      readonly resolve: (result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>) => void;
    }> = [];
    const port: SpaceLayoutServerPort = {
      read: async () => ({ revision: 0, layout: {}, viewOverrides: {} }),
      subscribe: () => () => {},
      put: (input) =>
        new Promise((resolve) => {
          pending.push({ input, resolve });
        }),
    };
    const detach = store.attachServer(port);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(pending[0]?.input.expectedRevision).toBe(0);
    expect(JSON.stringify(pending[0]?.input.layout)).not.toContain('"kind":"git"');

    expect(store.addViewToResources(GIT_REF)).toBe(true);
    expect(store.setExtensionSection(SECTION, true)).toBe(true);
    store.toggleNavigationExpanded();
    const release = (item: (typeof pending)[number]) => {
      if (item.input.expectedRevision !== revision) {
        item.resolve({ status: "conflict", latest });
        return;
      }
      revision += 1;
      latest = {
        revision,
        layout: item.input.layout,
        viewOverrides: item.input.viewOverrides,
      };
      item.resolve({ status: "ok", document: latest });
    };
    release(pending.shift()!);
    const gitWrites: number[] = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const appeared = await vi
        .waitFor(() => expect(pending.length).toBeGreaterThan(0), { timeout: 300 })
        .then(() => true)
        .catch(() => false);
      if (!appeared) break;
      const item = pending.shift()!;
      const body = JSON.stringify(item.input.layout);
      if (body.includes('"kind":"git"')) gitWrites.push(item.input.expectedRevision);
      release(item);
    }

    expect(gitWrites.length).toBeGreaterThan(0);
    expect(gitWrites.every((expectedRevision) => expectedRevision >= 1)).toBe(true);
    expect(
      decodePersistedSpaces(JSON.stringify(latest.layout))?.spaces[0]?.saved.navigation
        .extensionSections,
    ).toEqual([SECTION]);
    const kinds = resourcePanes(store.getSnapshot().activeSpace.saved.resources).flatMap((pane) =>
      pane.views.map((view) => view.resource.kind),
    );
    expect(kinds).toContain("file");
    expect(kinds).toContain("git");
    store.flushPersistence();
    detach();

    using reopened = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    const reopenedKinds = resourcePanes(reopened.getSnapshot().activeSpace.saved.resources).flatMap(
      (pane) => pane.views.map((view) => view.resource.kind),
    );
    expect(reopenedKinds).toContain("file");
    expect(reopenedKinds).toContain("git");
  });

  it("keeps the second edit when the first save is pushed to the subscriber before the RPC returns", async () => {
    const storage = createMemoryStorage();
    const viewManifests = [WIDE_FILE_MANIFEST, GIT_MANIFEST];
    using store = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    const subscribed: Array<(document: SpaceLayoutServerDocument) => void> = [];
    const pending: Array<{
      readonly input: Parameters<SpaceLayoutServerPort["put"]>[0];
      readonly resolve: (result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>) => void;
    }> = [];
    const port: SpaceLayoutServerPort = {
      read: async () => ({ revision: 0, layout: {}, viewOverrides: {} }),
      subscribe: (listener) => {
        subscribed.push(listener);
        return () => {
          subscribed.length = 0;
        };
      },
      put: (input) =>
        new Promise((resolve) => {
          pending.push({ input, resolve });
        }),
    };
    const detach = store.attachServer(port);
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    expect(subscribed).toHaveLength(1);
    const first = pending[0]!.input;
    expect(store.addViewToResources(GIT_REF)).toBe(true);

    subscribed[0]?.({
      revision: 1,
      layout: first.layout,
      viewOverrides: first.viewOverrides,
    });
    expect(
      resourcePanes(store.getSnapshot().activeSpace.saved.resources).flatMap((pane) =>
        pane.views.map((view) => view.resource.kind),
      ),
    ).toEqual(["file", "git"]);

    pending.shift()?.resolve({
      status: "ok",
      document: { revision: 1, layout: first.layout, viewOverrides: first.viewOverrides },
    });
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
    const retry = pending.shift()!;
    expect(retry.input.expectedRevision).toBe(1);
    expect(JSON.stringify(retry.input.layout)).toContain('"kind":"git"');
    retry.resolve({
      status: "ok",
      document: {
        revision: 2,
        layout: retry.input.layout,
        viewOverrides: retry.input.viewOverrides,
      },
    });
    await Promise.resolve();
    expect(
      resourcePanes(store.getSnapshot().activeSpace.saved.resources).flatMap((pane) =>
        pane.views.map((view) => view.resource.kind),
      ),
    ).toEqual(["file", "git"]);
    store.flushPersistence();
    detach();

    using reopened = createDisposableStore({ storage, persistDebounceMs: 0, viewManifests });
    expect(
      resourcePanes(reopened.getSnapshot().activeSpace.saved.resources).flatMap((pane) =>
        pane.views.map((view) => view.resource.kind),
      ),
    ).toEqual(["file", "git"]);
  });

  it("keeps the conflict until a shared-layout replacement is saved", async () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    const before = store.getSnapshot();
    const serverLayout = {
      version: 3,
      activeSpaceId: before.activeSpaceId,
      spaces: before.spaces,
    };
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    const releases: Array<(result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>) => void> = [];
    const port: SpaceLayoutServerPort = {
      read: async () => ({ revision: 2, layout: serverLayout, viewOverrides: {} }),
      subscribe: () => () => {},
      put: () =>
        new Promise((resolve) => {
          releases.push(resolve);
        }),
    };
    const detach = store.attachServer(port);
    await vi.waitFor(() => expect(store.getSnapshot().layoutConflict).not.toBeNull());
    expect(store.replaceSharedLayout()).toBe(true);
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    expect(store.getSnapshot().layoutConflict).not.toBeNull();
    expect(store.getSnapshot().layoutSync).not.toBe("synced");
    releases[0]!({
      status: "ok",
      document: {
        revision: 3,
        layout: {
          version: 3,
          activeSpaceId: store.getSnapshot().activeSpaceId,
          spaces: store.getSnapshot().spaces,
        },
        viewOverrides: {},
      },
    });
    await vi.waitFor(() => expect(store.getSnapshot().layoutConflict).toBeNull());
    expect(store.getSnapshot().layoutSync).toBe("synced");
    store.flushPersistence();
    detach();
    using reopened = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(reopened.getSnapshot().layoutConflict).toBeNull();
    expect(reopened.getSnapshot().layoutSync).toBe("synced");
    expect(
      resourcePanes(reopened.getSnapshot().activeSpace.saved.resources).some((pane) =>
        pane.views.some((view) => view.resource.kind === "file"),
      ),
    ).toBe(true);
  });

  it("ignores a listener and read response from a previously attached host", async () => {
    using store = createDisposableStore({ storage: createMemoryStorage(), persistDebounceMs: 0 });
    const local = store.getSnapshot();
    const remote = (revision: number, name: string): SpaceLayoutServerDocument => ({
      revision,
      layout: {
        version: 3,
        activeSpaceId: DEFAULT_SPACE_ID,
        spaces: [{ ...local.activeSpace, name }],
      },
      viewOverrides: {},
    });
    const firstRead = Promise.withResolvers<SpaceLayoutServerDocument>();
    const firstSubscribers = new Set<(document: SpaceLayoutServerDocument) => void>();
    const stopFirst = store.attachServer({
      read: () => firstRead.promise,
      subscribe: (listener) => {
        firstSubscribers.add(listener);
        return () => {
          firstSubscribers.delete(listener);
        };
      },
      put: async () => ({ status: "unavailable" }),
    });
    const stopSecond = store.attachServer({
      read: async () => remote(1, "Current host"),
      subscribe: () => () => {},
      put: async () => ({ status: "unavailable" }),
    });
    await vi.waitFor(() => expect(store.getSnapshot().activeSpace.name).toBe("Current host"));
    for (const notify of firstSubscribers) notify(remote(20, "Previous host notification"));
    firstRead.resolve(remote(21, "Previous host read"));
    await firstRead.promise;
    expect(store.getSnapshot().activeSpace.name).toBe("Current host");
    expect(store.getSnapshot().layoutConflict).toBeNull();
    stopFirst();
    stopSecond();
  });

  it("persists a conflict copy separately from the active layout and recovers it on reload", async () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    const before = store.getSnapshot();
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    const localDocument = store.getSnapshot().spaces;
    const stop = store.attachServer({
      read: async () => ({
        revision: 2,
        layout: { version: 3, activeSpaceId: before.activeSpaceId, spaces: before.spaces },
        viewOverrides: {},
      }),
      subscribe: () => () => {},
      put: async () => ({ status: "unavailable" }),
    });
    await vi.waitFor(() => expect(store.getSnapshot().layoutConflict?.revision).toBe(2));
    expect(store.keepLocalLayout()).toBe(true);
    expect(store.getSnapshot().layoutRecoveryFeedback).toBe("saved");
    expect(store.chooseSavedLayout()).toBe(true);
    stop();
    using reopened = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(reopened.getSnapshot().spaces).toEqual(before.spaces);
    expect(reopened.getSnapshot().localRecoveries).toHaveLength(1);
    expect(reopened.getSnapshot().localRecovery?.spaces).toEqual(localDocument);
    expect(reopened.openLocalRecovery()).toBe(true);
    expect(reopened.getSnapshot().spaces).toEqual(localDocument);
    expect(reopened.getSnapshot().layoutConflict?.revision).toBe(2);
  });

  it("does not report a local copy when storage cannot keep it", async () => {
    const storage = createMemoryStorage();
    storage.setItem = () => {
      throw new Error("quota");
    };
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    const before = store.getSnapshot();
    const serverLayout = {
      version: 3,
      activeSpaceId: before.activeSpaceId,
      spaces: before.spaces,
    };
    expect(store.addViewToResources(FILE_REF)).toBe(true);
    const port: SpaceLayoutServerPort = {
      read: async () => ({ revision: 2, layout: serverLayout, viewOverrides: {} }),
      subscribe: () => () => {},
      put: () => new Promise(() => undefined),
    };
    const detach = store.attachServer(port);
    await vi.waitFor(() => expect(store.getSnapshot().layoutConflict).not.toBeNull());
    expect(store.keepLocalLayout()).toBe(false);
    expect(store.getSnapshot().layoutRecoveryFeedback).toBe("failed");
    expect(store.getSnapshot().localRecovery).toBeNull();
    expect(store.getSnapshot().layoutConflict).not.toBeNull();
    detach();
  });

  it("updates and persists four-edge navigation docking via setNavigationEdge", () => {
    const storage = createMemoryStorage();
    using store = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(store.getSnapshot().effectiveLayout.navigation.edge).toBeUndefined();

    store.setNavigationEdge("top");
    expect(store.getSnapshot().effectiveLayout.navigation.edge).toBe("top");

    store.setNavigationEdge("right");
    expect(store.getSnapshot().effectiveLayout.navigation.edge).toBe("right");

    using reopened = createDisposableStore({ storage, persistDebounceMs: 0 });
    expect(reopened.getSnapshot().effectiveLayout.navigation.edge).toBe("right");

    reopened.setNavigationEdge("left");
    expect(reopened.getSnapshot().effectiveLayout.navigation.edge).toBeUndefined();
  });

  it("notifies onViewsClosed on explicit tab close but not on collapse or space switch", () => {
    using store = createDisposableStore({
      storage: null,
      viewManifests: EXODUS_VIEW_MANIFESTS,
    });
    const terminalA = { kind: "terminal" as const, terminalId: "term-a" };
    const terminalB = { kind: "terminal" as const, terminalId: "term-b" };
    store.addViewToResources(terminalA);
    store.addViewToResources(terminalB);

    const closed: string[] = [];
    const unsubscribe = store.onViewsClosed((views) => {
      for (const view of views) {
        if (view.resource.kind === "terminal") closed.push(view.resource.terminalId);
      }
    });

    // Hiding the resource panel or switching spaces must not emit close events.
    store.setResourcesCollapsed(true);
    store.setResourcesCollapsed(false);
    store.createSpace({ name: "Other", mode: "blank" });
    store.switchSpace(DEFAULT_SPACE_ID);
    expect(closed).toEqual([]);

    // Explicit closeView emits the closed terminal view.
    store.closeView("resources", resourceRefIdentityKey(terminalA));
    expect(closed).toEqual(["term-a"]);

    // Explicit close-tab dock command emits the closed terminal view.
    const { revision } = store.getSnapshot();
    store.applyDockCommand(
      {
        kind: "close-tab",
        location: { container: "resources", paneIndex: 0 },
        identityKey: resourceRefIdentityKey(terminalB),
      },
      revision,
    );
    expect(closed).toEqual(["term-a", "term-b"]);
    unsubscribe();
  });
});

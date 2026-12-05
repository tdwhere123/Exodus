import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";

export interface SpaceLayoutServerDocument {
  readonly revision: number;
  readonly layout: Readonly<Record<string, unknown>>;
  readonly viewOverrides: Readonly<Record<string, boolean>>;
}

export type SpaceLayoutServerPutResult =
  | { readonly status: "ok"; readonly document: SpaceLayoutServerDocument }
  | { readonly status: "conflict"; readonly latest: SpaceLayoutServerDocument }
  | { readonly status: "unavailable" };

export interface SpaceLayoutServerPort {
  read(): Promise<SpaceLayoutServerDocument>;
  subscribe(onDocument: (document: SpaceLayoutServerDocument) => void): () => void;
  put(input: {
    readonly expectedRevision: number;
    readonly layout: Readonly<Record<string, unknown>>;
    readonly viewOverrides: Readonly<Record<string, boolean>>;
  }): Promise<SpaceLayoutServerPutResult>;
}
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { applyDockCommandToLayout, type DockCommand } from "./dock/dockCommands";
import {
  clampResourcesWidth,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_SPACE_ID,
  getActiveResourceView,
  mergeSpaceDocuments,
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
import { createSpaceLayoutAdmission, decodePersistedSpaces } from "./spaceLayoutCodec";
import {
  createSpacePersistence,
  resolveBrowserSpaceStorage,
  type SpaceStorageLike,
} from "./spacePersistence";
import {
  allowsViewContainer,
  createViewRegistry,
  describeResourceTitle,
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
  addViewToResources(resource: ResourceRef, paneIndex?: number): boolean;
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
  let serverPort: SpaceLayoutServerPort | null = null;
  let serverRevision = 0;
  let serverChain: Promise<void> = Promise.resolve();
  let applyingRemote = false;
  let serverGeneration = 0;
  // Bumps on every local publish. A receipt only confirms the snapshot that was sent.
  let localPublishSeq = 0;
  let ackedSeq = 0;
  let confirmed: MergeableSpaceDocument | null = null;
  let sentRecords: Array<{
    readonly seq: number;
    readonly layoutJson: string;
    readonly overridesJson: string;
  }> = [];
  let lastRetry: { readonly seq: number; readonly revision: number } | null = null;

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
        () => ({ version: 3 as const, activeSpaceId, spaces }),
        decodeCollection,
      );
      if (!applyingRemote) {
        localPublishSeq += 1;
        publishServer();
      }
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
    pushTemporaryLayer(next, presentation, label ?? describeResourceTitle(resource, m));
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

  const overrideRecord = (): Record<string, boolean> => {
    const record: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(viewAvailabilityOverrides)) {
      if (typeof value === "boolean") record[key] = value;
    }
    return record;
  };

  const publishServer = () => {
    const port = serverPort;
    if (!port || applyingRemote) return;
    const generation = serverGeneration;
    serverChain = serverChain.then(async () => {
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      // Read the confirmed revision and the current document at send time. An edit that
      // landed while an older put was in flight must not reuse that put's expected revision.
      const sentSeq = localPublishSeq;
      const expectedRevision = serverRevision;
      const layout = { version: 3, activeSpaceId, spaces } as unknown as Record<string, unknown>;
      const viewOverrides = overrideRecord();
      sentRecords = [
        ...sentRecords.slice(-7),
        {
          seq: sentSeq,
          layoutJson: JSON.stringify(layout),
          overridesJson: JSON.stringify(viewOverrides),
        },
      ];
      let result: Awaited<ReturnType<SpaceLayoutServerPort["put"]>>;
      try {
        result = await port.put({ expectedRevision, layout, viewOverrides });
      } catch {
        return;
      }
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      if (result.status === "ok") receiveServerDocument(result.document, sentSeq, "ok");
      else if (result.status === "conflict") receiveServerDocument(result.latest, sentSeq, "conflict");
    });
  };

  const retryUnconfirmed = () => {
    if (!serverPort || applyingRemote) return;
    if (lastRetry?.seq === localPublishSeq && lastRetry.revision === serverRevision) return;
    lastRetry = { seq: localPublishSeq, revision: serverRevision };
    publishServer();
  };

  const hasEditsSinceLastSend = () => {
    const latest = sentRecords.at(-1);
    if (!latest) return localPublishSeq > ackedSeq;
    return localPublishSeq > latest.seq;
  };

  const currentDocument = (): MergeableSpaceDocument => ({
    activeSpaceId,
    spaces,
    viewOverrides: overrideRecord(),
  });

  const rememberConfirmed = () => {
    confirmed = JSON.parse(JSON.stringify(currentDocument())) as MergeableSpaceDocument;
    ackedSeq = localPublishSeq;
  };

  const currentMatchesSent = (seq: number) => {
    const record = sentRecords.findLast((item) => item.seq === seq);
    const json = JSON.stringify({ version: 3, activeSpaceId, spaces });
    return record?.layoutJson === json && record.overridesJson === JSON.stringify(overrideRecord());
  };

  const canonicalDocument = (document: MergeableSpaceDocument): MergeableSpaceDocument | null => {
    const decoded = decodePersistedSpaces(
      JSON.stringify({ version: 3, activeSpaceId: document.activeSpaceId, spaces: document.spaces }),
    );
    return decoded
      ? { activeSpaceId: decoded.activeSpaceId, spaces: decoded.spaces, viewOverrides: document.viewOverrides }
      : null;
  };

  const adoptDocument = (
    decoded: { readonly activeSpaceId: string; readonly spaces: readonly SpaceRecord[] },
    remoteOverrides: Record<string, boolean>,
    sameOverrides: boolean,
    revision: number,
  ) => {
    serverRevision = revision;
    applyingRemote = true;
    spaces = [...decoded.spaces];
    activeSpaceId = decoded.activeSpaceId;
    if (!sameOverrides) {
      viewAvailabilityOverrides = remoteOverrides;
      persistence.saveViewOverrides(viewAvailabilityOverrides);
    }
    commit(true);
    applyingRemote = false;
    rememberConfirmed();
  };

  const reconcileUnconfirmed = (
    remote: MergeableSpaceDocument,
    revision: number,
    ackIfServerHasMerge: boolean,
  ) => {
    if (revision > serverRevision) serverRevision = revision;
    const base = confirmed ? canonicalDocument(confirmed) : null;
    const local = canonicalDocument(currentDocument());
    const remoteDocument = canonicalDocument(remote);
    const merged =
      base && local && remoteDocument ? mergeSpaceDocuments(base, local, remoteDocument) : null;
    if (!merged || !local) return;
    const mergedJson = JSON.stringify(merged);
    if (mergedJson !== JSON.stringify(local)) {
      applyingRemote = true;
      spaces = [...merged.spaces];
      activeSpaceId = merged.activeSpaceId;
      if (JSON.stringify(merged.viewOverrides) !== JSON.stringify(overrideRecord())) {
        viewAvailabilityOverrides = { ...merged.viewOverrides };
        persistence.saveViewOverrides(viewAvailabilityOverrides);
      }
      commit(true);
      applyingRemote = false;
    }
    if (mergedJson !== JSON.stringify(remoteDocument)) retryUnconfirmed();
    else if (ackIfServerHasMerge) rememberConfirmed();
  };

  const receiveServerDocument = (
    document: SpaceLayoutServerDocument,
    sentSeq: number | null,
    origin: "ok" | "conflict" | "snapshot",
  ) => {
    if (applyingRemote || document.revision < serverRevision) return;
    if (
      origin === "ok" &&
      sentSeq !== null &&
      sentSeq === localPublishSeq &&
      currentMatchesSent(sentSeq)
    ) {
      if (document.revision > serverRevision) serverRevision = document.revision;
      rememberConfirmed();
      return;
    }
    const decoded =
      document.layout.version === 1 ||
      document.layout.version === 2 ||
      document.layout.version === 3
        ? decodePersistedSpaces(JSON.stringify(document.layout))
        : null;
    if (!decoded) {
      if (document.revision > serverRevision) serverRevision = document.revision;
      if (document.revision === 0) {
        publishServer();
        return;
      }
      if (sentSeq !== null && sentSeq !== localPublishSeq) retryUnconfirmed();
      return;
    }
    const remoteOverrides: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(document.viewOverrides)) {
      if (typeof value === "boolean") remoteOverrides[key] = value;
    }
    const remoteDocument: MergeableSpaceDocument = {
      activeSpaceId: decoded.activeSpaceId,
      spaces: decoded.spaces,
      viewOverrides: remoteOverrides,
    };
    const localDocument = currentDocument();
    const remoteSpacesJson = JSON.stringify({
      version: 3,
      activeSpaceId: decoded.activeSpaceId,
      spaces: decoded.spaces,
    });
    const localSpacesJson = JSON.stringify({ version: 3, activeSpaceId, spaces });
    const remoteOverridesJson = JSON.stringify(remoteOverrides);
    const sameOverrides = remoteOverridesJson === JSON.stringify(localDocument.viewOverrides);
    const lastSendConflict =
      origin === "conflict" &&
      sentSeq !== null &&
      sentSeq === localPublishSeq &&
      !hasEditsSinceLastSend();
    if (remoteSpacesJson === localSpacesJson && sameOverrides && !lastSendConflict) {
      if (document.revision > serverRevision) serverRevision = document.revision;
      rememberConfirmed();
      return;
    }
    const rawLayoutJson = JSON.stringify(document.layout);
    const olderSnapshot =
      !lastSendConflict &&
      (sentRecords.some(
        (record) =>
          record.seq < localPublishSeq &&
          record.layoutJson === rawLayoutJson &&
          record.overridesJson === remoteOverridesJson,
      ) ||
        (sentSeq !== null && sentSeq !== localPublishSeq && origin !== "snapshot"));
    if (olderSnapshot) {
      if (document.revision > serverRevision) serverRevision = document.revision;
      retryUnconfirmed();
      return;
    }
    if (lastSendConflict || hasEditsSinceLastSend() || localPublishSeq > ackedSeq) {
      reconcileUnconfirmed(remoteDocument, document.revision, !lastSendConflict);
      return;
    }
    adoptDocument(decoded, remoteOverrides, sameOverrides, document.revision);
  };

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
      updateCurrentLayerLayout(() => next);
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
        updateFloatingPane(layout, paneId, (pane) => (pane.pinned === pinned ? pane : { ...pane, pinned })),
      ),
    focusFloating: (paneId) => updateCurrentLayerLayout((layout) => focusFloatingPane(layout, paneId)),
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
      localPublishSeq += 1;
      publishServer();
      commit(false);
      return true;
    },
    flushPersistence: persistence.flush,
    attachServer: (port) => {
      serverGeneration += 1;
      serverPort = port;
      serverRevision = 0;
      ackedSeq = 0;
      confirmed = null;
      sentRecords = [];
      lastRetry = null;
      if (!port) return () => {};
      const generation = serverGeneration;
      let cancelled = false;
      const onDocument = (document: SpaceLayoutServerDocument) => {
        if (!cancelled && generation === serverGeneration) receiveServerDocument(document, null, "snapshot");
      };
      const unsubscribe = port.subscribe(onDocument);
      void port.read().then(
        (document) => onDocument(document),
        () => undefined,
      );
      return () => {
        cancelled = true;
        unsubscribe();
        if (generation === serverGeneration) {
          serverPort = null;
          serverGeneration += 1;
        }
      };
    },
    dispose: () => {
      serverGeneration += 1;
      serverPort = null;
      persistence.dispose();
      listeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore();

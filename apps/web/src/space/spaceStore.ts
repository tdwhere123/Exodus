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

import { randomUUID } from "~/host/identity/clientIds";
import { m } from "~/i18n/messages";
import { applyDockCommandToLayout, type DockCommand } from "./dock/dockCommands";
import {
  clampResourcesWidth,
  createBlankSpaceLayout,
  createDefaultSpaceLayout,
  createViewRef,
  DEFAULT_SPACE_ID,
  findViewLocation,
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

/** The server document a window could not merge. Local edits stay beside it. */
export interface SpaceLayoutConflict {
  readonly revision: number;
  readonly remote: MergeableSpaceDocument;
}

/** `synced` is only the state where local and the saved server layout agree. */
export type SpaceLayoutSync = "synced" | "pending" | "conflict";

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
  createSpace(options: CreateSpaceOptions): SpaceRecord;
  renameSpace(spaceId: string, name: string): boolean;
  duplicateSpace(spaceId: string, name?: string): SpaceRecord | null;
  deleteSpace(spaceId: string): boolean;
  restoreDefaultSpace(): void;
  updateSavedLayout(updater: (layout: SpaceLayout) => SpaceLayout): void;
  applyDockCommand(command: DockCommand, expectedRevision?: number): boolean;
  addViewToResources(resource: ResourceRef, paneIndex?: number): boolean;
  openResourceTab(resource: ResourceRef, alongsideIdentityKey: string): boolean;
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

const LAYOUT_CONFLICT_KEY = "exodus:space-layout-conflict:v1";
const LAYOUT_PENDING_KEY = "exodus:space-layout-pending:v1";
const LAYOUT_RECOVERY_KEY = "exodus:space-layout-recovery:v1";
const LAYOUT_RECOVERY_COPY_PREFIX = "exodus:space-layout-recovery:v1:copy:";

interface LocalLayoutRecovery {
  readonly id: string;
  readonly document: MergeableSpaceDocument;
  readonly conflictRevision: number;
  readonly remote: MergeableSpaceDocument;
  readonly savedAt: number;
}

export interface LocalLayoutRecoveryCopy {
  readonly id: string;
  readonly document: MergeableSpaceDocument;
  readonly savedAt: number;
}

function readPendingSave(storage: SpaceStorageLike | null): boolean {
  return storage?.getItem(LAYOUT_PENDING_KEY) === "1";
}

function readLayoutConflict(storage: SpaceStorageLike | null): SpaceLayoutConflict | null {
  if (!storage) return null;
  const raw = storage.getItem(LAYOUT_CONFLICT_KEY);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as {
    version?: unknown;
    revision?: unknown;
    remote?: MergeableSpaceDocument;
  };
  if (record.version !== 1 || typeof record.revision !== "number" || !record.remote) return null;
  const decoded = decodePersistedSpaces(
    JSON.stringify({
      version: 3,
      activeSpaceId: record.remote.activeSpaceId,
      spaces: record.remote.spaces,
    }),
  );
  if (!decoded) return null;
  return {
    revision: record.revision,
    remote: {
      activeSpaceId: decoded.activeSpaceId,
      spaces: decoded.spaces,
      viewOverrides: record.remote.viewOverrides,
    },
  };
}

function decodeMergeable(value: unknown): MergeableSpaceDocument | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as {
    activeSpaceId?: unknown;
    spaces?: unknown;
    viewOverrides?: unknown;
  };
  if (typeof record.activeSpaceId !== "string" || !Array.isArray(record.spaces)) return null;
  const decoded = decodePersistedSpaces(
    JSON.stringify({ version: 3, activeSpaceId: record.activeSpaceId, spaces: record.spaces }),
  );
  if (!decoded) return null;
  const viewOverrides: Record<string, boolean> = {};
  if (typeof record.viewOverrides === "object" && record.viewOverrides !== null) {
    for (const [key, entry] of Object.entries(record.viewOverrides)) {
      if (typeof entry === "boolean") viewOverrides[key] = entry;
    }
  }
  return { activeSpaceId: decoded.activeSpaceId, spaces: decoded.spaces, viewOverrides };
}

function recoveryCopy(value: unknown, fallbackId: string): LocalLayoutRecovery | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as {
    id?: unknown;
    document?: unknown;
    conflictRevision?: unknown;
    remote?: unknown;
    savedAt?: unknown;
  };
  if (typeof record.conflictRevision !== "number") return null;
  const document = decodeMergeable(record.document);
  const remote = decodeMergeable(record.remote);
  if (!document || !remote) return null;
  const id = typeof record.id === "string" && record.id.length > 0 ? record.id : fallbackId;
  const savedAt =
    typeof record.savedAt === "number" && Number.isFinite(record.savedAt) ? record.savedAt : 0;
  return { id, document, conflictRevision: record.conflictRevision, remote, savedAt };
}

function listStorageKeys(storage: SpaceStorageLike): readonly string[] | null {
  const listed = storage as { length?: unknown; key?: (index: number) => string | null };
  if (typeof listed.length !== "number" || typeof listed.key !== "function") return null;
  const keys: string[] = [];
  for (let index = 0; index < listed.length; index += 1) {
    const key = listed.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

function readRecoveryIndex(storage: SpaceStorageLike): {
  readonly generation: number;
  readonly ids: readonly string[] | null;
  readonly embedded: readonly LocalLayoutRecovery[];
} {
  const raw = storage.getItem(LAYOUT_RECOVERY_KEY);
  if (!raw) return { generation: 0, ids: null, embedded: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { generation: 0, ids: null, embedded: [] };
  }
  if (typeof parsed !== "object" || parsed === null)
    return { generation: 0, ids: null, embedded: [] };
  const record = parsed as {
    version?: unknown;
    generation?: unknown;
    ids?: unknown;
    copies?: unknown;
  };
  if (record.version === 3 && Array.isArray(record.ids)) {
    return {
      generation: typeof record.generation === "number" ? record.generation : 0,
      ids: record.ids.filter((id): id is string => typeof id === "string" && id.length > 0),
      embedded: [],
    };
  }
  if (record.version === 2 && Array.isArray(record.copies)) {
    return {
      generation: 0,
      ids: null,
      embedded: record.copies.flatMap((copy, index) => {
        const decoded = recoveryCopy(copy, `recovery-${index + 1}`);
        return decoded ? [decoded] : [];
      }),
    };
  }
  if (record.version !== 1) return { generation: 0, ids: null, embedded: [] };
  const decoded = recoveryCopy(record, "recovery-1");
  return { generation: 0, ids: null, embedded: decoded ? [decoded] : [] };
}

function readRecoveryCopy(storage: SpaceStorageLike, id: string): LocalLayoutRecovery | null {
  const raw = storage.getItem(`${LAYOUT_RECOVERY_COPY_PREFIX}${id}`);
  if (!raw) return null;
  try {
    return recoveryCopy(JSON.parse(raw), id);
  } catch {
    return null;
  }
}

function readRecoveryRecord(storage: SpaceStorageLike): {
  readonly generation: number;
  readonly copies: readonly LocalLayoutRecovery[];
} {
  const index = readRecoveryIndex(storage);
  const byId = new Map<string, LocalLayoutRecovery>();
  const enumerated = listStorageKeys(storage);
  if (enumerated) {
    for (const key of enumerated) {
      if (!key.startsWith(LAYOUT_RECOVERY_COPY_PREFIX)) continue;
      const copy = readRecoveryCopy(storage, key.slice(LAYOUT_RECOVERY_COPY_PREFIX.length));
      if (copy) byId.set(copy.id, copy);
    }
  } else if (index.ids) {
    for (const id of index.ids) {
      const copy = readRecoveryCopy(storage, id);
      if (copy) byId.set(copy.id, copy);
    }
  }
  for (const copy of index.embedded) {
    if (!byId.has(copy.id)) byId.set(copy.id, copy);
  }
  const copies = [...byId.values()].sort(
    (left, right) =>
      left.savedAt - right.savedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  return { generation: index.generation, copies };
}

function readLocalRecoveries(storage: SpaceStorageLike | null): LocalLayoutRecovery[] {
  if (!storage) return [];
  return [...readRecoveryRecord(storage).copies];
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
  let temporaryStacksBySpaceId = new Map<string, readonly TemporaryLayerEntry[]>();
  let viewAvailabilityOverrides: Partial<Record<ResourceRefKind, boolean>> = {};
  const registry = createViewRegistry(
    options?.viewManifests,
    (kind) => viewAvailabilityOverrides[kind],
  );
  let revision = 1;
  let serverPort: SpaceLayoutServerPort | null = null;
  // Revision this client has merged and may send as the next expectedRevision.
  let serverRevision = 0;
  // Latest remote revision observed. A failed merge must not become the save base.
  const storedConflict = readLayoutConflict(storage);
  let seenRevision = storedConflict?.revision ?? 0;
  let layoutConflict = storedConflict;
  let localRecoveries = readLocalRecoveries(storage);
  let heldRecoveryId: string | null = null;
  let layoutRecoveryFeedback: "saved" | "failed" | "checking" | null = null;
  let shownServer: { readonly revision: number; readonly remote: MergeableSpaceDocument } | null =
    null;
  let confirmingRecovery = false;
  let pendingSave = readPendingSave(storage) || storedConflict !== null;
  let serverChain: Promise<void> = Promise.resolve();
  let applyingRemote = false;
  let serverGeneration = 0;
  // Bumps on every local publish. A receipt only confirms the snapshot that was sent.
  // A reopened conflict or pending save starts ahead of ackedSeq so attach cannot look synced.
  let localPublishSeq = pendingSave ? 1 : 0;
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
      layoutConflict,
      localRecovery: localRecoveries[0]?.document ?? null,
      localRecoveries: localRecoveries.map((copy) => ({
        id: copy.id,
        document: copy.document,
        savedAt: copy.savedAt,
      })),
      heldRecoveryId,
      layoutRecoveryFeedback,
      layoutSync: layoutConflict ? "conflict" : localPublishSeq > ackedSeq ? "pending" : "synced",
    };
  };

  let snapshot = buildSnapshot();

  const refreshRecoveriesFromStorage = () => {
    if (!storage) return;
    localRecoveries = readLocalRecoveries(storage);
    revision += 1;
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  };

  const onRecoveryStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === LAYOUT_RECOVERY_KEY ||
      event.key.startsWith(LAYOUT_RECOVERY_COPY_PREFIX)
    ) {
      refreshRecoveriesFromStorage();
    }
  };

  if (typeof window !== "undefined" && storage === window.localStorage) {
    window.addEventListener("storage", onRecoveryStorage);
  }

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
        markPending();
        publishServer();
      }
    }
    for (const listener of listeners) listener();
  };

  const noteSeen = (next: number) => {
    if (next > seenRevision) seenRevision = next;
  };

  const noteSaveBase = (next: number) => {
    noteSeen(next);
    if (next > serverRevision) serverRevision = next;
  };

  const writePending = (pending: boolean) => {
    pendingSave = pending;
    if (!storage) return;
    const raw = storage.getItem(SPACES_STORAGE_KEY);
    if (raw !== null && decodeCollection(raw) === null) return;
    try {
      storage.setItem(LAYOUT_PENDING_KEY, pending ? "1" : "");
    } catch {
      // Ignore quota or private-browsing storage failures.
    }
  };

  const markPending = () => {
    if (!pendingSave) writePending(true);
  };

  const persistConflict = (next: SpaceLayoutConflict | null) => {
    layoutConflict = next;
    if (!storage) return;
    try {
      storage.setItem(
        LAYOUT_CONFLICT_KEY,
        next === null
          ? ""
          : JSON.stringify({ version: 1, revision: next.revision, remote: next.remote }),
      );
    } catch {
      // Ignore quota or private-browsing storage failures.
    }
  };

  const recoveryKey = (document: MergeableSpaceDocument): string | null => {
    const decoded = canonicalDocument(document);
    return decoded ? JSON.stringify(decoded) : null;
  };

  const writeRecoveryCopy = (copy: LocalLayoutRecovery): boolean => {
    if (!storage) return false;
    const serialized = JSON.stringify({
      version: 1,
      id: copy.id,
      document: copy.document,
      conflictRevision: copy.conflictRevision,
      remote: copy.remote,
      savedAt: copy.savedAt,
    });
    try {
      storage.setItem(`${LAYOUT_RECOVERY_COPY_PREFIX}${copy.id}`, serialized);
    } catch {
      return false;
    }
    return storage.getItem(`${LAYOUT_RECOVERY_COPY_PREFIX}${copy.id}`) === serialized;
  };

  const publishRecoveryIndex = (copies: readonly LocalLayoutRecovery[]): boolean => {
    if (!storage) return false;
    const generation = readRecoveryIndex(storage).generation + 1;
    try {
      storage.setItem(
        LAYOUT_RECOVERY_KEY,
        JSON.stringify({
          version: 3,
          generation,
          ids: copies.map((copy) => copy.id),
        }),
      );
    } catch {
      return false;
    }
    const afterIds = new Set(readRecoveryRecord(storage).copies.map((copy) => copy.id));
    return copies.every((copy) => afterIds.has(copy.id));
  };

  const persistRecovery = (next: {
    readonly document: MergeableSpaceDocument;
    readonly conflictRevision: number;
    readonly remote: MergeableSpaceDocument;
  }): boolean => {
    if (!storage) return false;
    const key = recoveryKey(next.document);
    if (!key) return false;
    const before = readRecoveryRecord(storage);
    const existing = before.copies.find((copy) => recoveryKey(copy.document) === key);
    const saved: LocalLayoutRecovery = {
      id: existing?.id ?? randomUUID(),
      document: next.document,
      conflictRevision: next.conflictRevision,
      remote: next.remote,
      savedAt: existing && existing.savedAt > 0 ? existing.savedAt : Date.now(),
    };
    for (const copy of before.copies) {
      if (copy.id === saved.id) continue;
      if (storage.getItem(`${LAYOUT_RECOVERY_COPY_PREFIX}${copy.id}`) !== null) continue;
      if (!writeRecoveryCopy(copy)) return false;
    }
    if (!writeRecoveryCopy(saved)) return false;
    // The shared index is a cache rebuilt from the copy records. A writer that
    // snapshotted an older generation retries instead of keeping that snapshot.
    let indexCached = false;
    for (let attempt = 0; attempt < 3 && !indexCached; attempt += 1) {
      const merged = new Map<string, LocalLayoutRecovery>();
      for (const copy of readRecoveryRecord(storage).copies) merged.set(copy.id, copy);
      for (const copy of before.copies) merged.set(copy.id, copy);
      merged.set(saved.id, saved);
      indexCached = publishRecoveryIndex([...merged.values()]);
    }
    const after = readRecoveryRecord(storage);
    const afterIds = new Set(after.copies.map((copy) => copy.id));
    const own =
      after.copies.find((copy) => copy.id === saved.id) ?? readRecoveryCopy(storage, saved.id);
    const ownKept = own !== null && own !== undefined && recoveryKey(own.document) === key;
    const previousKept = before.copies.every(
      (copy) => afterIds.has(copy.id) || readRecoveryCopy(storage, copy.id) !== null,
    );
    if (!ownKept || !previousKept) return false;
    const visible = new Map(after.copies.map((copy) => [copy.id, copy] as const));
    if (own) visible.set(own.id, own);
    for (const copy of before.copies) {
      if (!visible.has(copy.id)) {
        const stored = readRecoveryCopy(storage, copy.id);
        if (stored) visible.set(stored.id, stored);
      }
    }
    localRecoveries = [...visible.values()];
    return true;
  };

  const overridesFrom = (
    record: Readonly<Record<string, boolean>>,
  ): Partial<Record<ResourceRefKind, boolean>> => {
    const overrides: Partial<Record<ResourceRefKind, boolean>> = {};
    for (const [key, value] of Object.entries(record)) {
      overrides[key as ResourceRefKind] = value;
    }
    return overrides;
  };

  const writeLocalDocument = () => {
    persistence.scheduleSpacesSave(
      () => ({ version: 3 as const, activeSpaceId, spaces }),
      decodeCollection,
    );
    persistence.saveViewOverrides(viewAvailabilityOverrides);
    revision += 1;
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  };

  const showConflict = (next: SpaceLayoutConflict | null) => {
    persistConflict(next);
    if (next !== null) markPending();
    snapshot = buildSnapshot();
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

  const enqueuePut = (expectedRevision: () => number) => {
    const port = serverPort;
    if (!port || applyingRemote) return;
    const generation = serverGeneration;
    serverChain = serverChain.then(async () => {
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      // Read the revision and the document at send time. An edit that landed while an
      // older put was in flight must not reuse that put's expected revision.
      const sentSeq = localPublishSeq;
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
        result = await port.put({ expectedRevision: expectedRevision(), layout, viewOverrides });
      } catch {
        return;
      }
      if (serverPort !== port || generation !== serverGeneration || applyingRemote) return;
      if (result.status === "ok") receiveServerDocument(result.document, sentSeq, "ok");
      else if (result.status === "conflict")
        receiveServerDocument(result.latest, sentSeq, "conflict");
    });
  };

  const publishServer = () => {
    // An unresolved conflict stays local. Publishing the whole layout at the
    // remote revision would overwrite the other window.
    if (!serverPort || applyingRemote || layoutConflict !== null || confirmingRecovery) return;
    enqueuePut(() => serverRevision);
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

  const rememberBase = () => {
    confirmed = JSON.parse(JSON.stringify(currentDocument())) as MergeableSpaceDocument;
  };

  const rememberConfirmed = () => {
    rememberBase();
    ackedSeq = localPublishSeq;
    writePending(false);
  };

  const currentMatchesSent = (seq: number) => {
    const record = sentRecords.findLast((item) => item.seq === seq);
    const json = JSON.stringify({ version: 3, activeSpaceId, spaces });
    return record?.layoutJson === json && record.overridesJson === JSON.stringify(overrideRecord());
  };

  const canonicalDocument = (document: MergeableSpaceDocument): MergeableSpaceDocument | null => {
    const decoded = decodePersistedSpaces(
      JSON.stringify({
        version: 3,
        activeSpaceId: document.activeSpaceId,
        spaces: document.spaces,
      }),
    );
    return decoded
      ? {
          activeSpaceId: decoded.activeSpaceId,
          spaces: decoded.spaces,
          viewOverrides: document.viewOverrides,
        }
      : null;
  };

  const adoptDocument = (
    decoded: { readonly activeSpaceId: string; readonly spaces: readonly SpaceRecord[] },
    remoteOverrides: Record<string, boolean>,
    sameOverrides: boolean,
    revision: number,
  ) => {
    noteSaveBase(revision);
    persistConflict(null);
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
    noteSeen(revision);
    const base = confirmed ? canonicalDocument(confirmed) : null;
    const local = canonicalDocument(currentDocument());
    const remoteDocument = canonicalDocument(remote);
    const merged =
      base && local && remoteDocument ? mergeSpaceDocuments(base, local, remoteDocument) : null;
    if (!merged || !local || !remoteDocument) {
      showConflict({ revision, remote: remoteDocument ?? remote });
      return;
    }
    noteSaveBase(revision);
    persistConflict(null);
    const mergedJson = JSON.stringify(merged);
    const installed = mergedJson !== JSON.stringify(local);
    if (installed) {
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
    else rememberBase();
    if (!installed) showConflict(null);
  };

  const receiveServerDocument = (
    document: SpaceLayoutServerDocument,
    sentSeq: number | null,
    origin: "ok" | "conflict" | "snapshot",
  ) => {
    if (applyingRemote || document.revision < seenRevision) return;
    if (
      origin === "ok" &&
      sentSeq !== null &&
      sentSeq === localPublishSeq &&
      currentMatchesSent(sentSeq)
    ) {
      confirmingRecovery = false;
      noteSaveBase(document.revision);
      persistConflict(null);
      rememberConfirmed();
      showConflict(null);
      return;
    }
    const decoded =
      document.layout.version === 1 ||
      document.layout.version === 2 ||
      document.layout.version === 3
        ? decodePersistedSpaces(JSON.stringify(document.layout))
        : null;
    if (!decoded) {
      noteSeen(document.revision);
      if (document.revision === 0) {
        publishServer();
        return;
      }
      const blocked =
        origin === "conflict" &&
        sentSeq !== null &&
        sentSeq === localPublishSeq &&
        !hasEditsSinceLastSend();
      if (!blocked && layoutConflict === null) noteSaveBase(document.revision);
      if (!blocked && sentSeq !== null && sentSeq !== localPublishSeq) retryUnconfirmed();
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
    noteSeen(document.revision);
    shownServer = { revision: document.revision, remote: remoteDocument };
    if (confirmingRecovery) {
      const sameLayout =
        JSON.stringify({ version: 3, activeSpaceId, spaces }) ===
          JSON.stringify({
            version: 3,
            activeSpaceId: remoteDocument.activeSpaceId,
            spaces: remoteDocument.spaces,
          }) && JSON.stringify(overrideRecord()) === JSON.stringify(remoteDocument.viewOverrides);
      if (layoutRecoveryFeedback === "checking") layoutRecoveryFeedback = null;
      if (sameLayout) {
        confirmingRecovery = false;
        noteSaveBase(document.revision);
        persistConflict(null);
        rememberConfirmed();
        showConflict(null);
        return;
      }
      showConflict({ revision: document.revision, remote: remoteDocument });
      return;
    }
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
    if (remoteSpacesJson === localSpacesJson && sameOverrides) {
      noteSaveBase(document.revision);
      persistConflict(null);
      if (lastSendConflict) rememberBase();
      else rememberConfirmed();
      showConflict(null);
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
      noteSeen(document.revision);
      if (layoutConflict === null) {
        noteSaveBase(document.revision);
        retryUnconfirmed();
      }
      return;
    }
    if (
      layoutConflict !== null ||
      lastSendConflict ||
      hasEditsSinceLastSend() ||
      localPublishSeq > ackedSeq
    ) {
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

  const layoutIsUnsynced = () => layoutConflict !== null || localPublishSeq > ackedSeq;

  const saveUnsyncedRecovery = (): boolean => {
    const document = canonicalDocument(currentDocument());
    if (!document) return false;
    const key = recoveryKey(document);
    if (!key) return false;
    if (localRecoveries.some((copy) => recoveryKey(copy.document) === key)) return true;
    const conflict = layoutConflict;
    const remote = conflict
      ? canonicalDocument(conflict.remote)
      : shownServer
        ? canonicalDocument(shownServer.remote)
        : document;
    if (!remote) return false;
    return persistRecovery({
      document,
      conflictRevision: conflict?.revision ?? shownServer?.revision ?? seenRevision,
      remote,
    });
  };

  const noteHoldFailure = () => {
    layoutRecoveryFeedback = "failed";
    revision += 1;
    snapshot = buildSnapshot();
    for (const listener of listeners) listener();
  };

  const applyLocalRecovery = (recovery: LocalLayoutRecovery): boolean => {
    const decoded = canonicalDocument(recovery.document);
    const storedRemote = canonicalDocument(recovery.remote);
    if (!decoded || !storedRemote) return false;
    const shown =
      shownServer && shownServer.revision >= seenRevision
        ? canonicalDocument(shownServer.remote)
        : null;
    if (serverPort && shownServer && shownServer.revision >= seenRevision && !shown) return false;
    confirmingRecovery = true;
    spaces = [...decoded.spaces];
    activeSpaceId = decoded.activeSpaceId;
    viewAvailabilityOverrides = overridesFrom(decoded.viewOverrides);
    if (localPublishSeq <= ackedSeq) localPublishSeq = ackedSeq + 1;
    markPending();
    if (!serverPort) {
      noteSeen(recovery.conflictRevision);
      persistConflict({ revision: recovery.conflictRevision, remote: storedRemote });
      writeLocalDocument();
      return true;
    }
    if (shown && shownServer) {
      layoutRecoveryFeedback = null;
      persistConflict({ revision: shownServer.revision, remote: shown });
      writeLocalDocument();
      return true;
    }
    layoutRecoveryFeedback = "checking";
    persistConflict(null);
    writeLocalDocument();
    const port = serverPort;
    const generation = serverGeneration;
    void port.read().then(
      (document) => {
        if (generation !== serverGeneration || !confirmingRecovery) return;
        receiveServerDocument(document, null, "snapshot");
      },
      () => {
        if (generation !== serverGeneration || !confirmingRecovery) return;
        layoutRecoveryFeedback = "failed";
        revision += 1;
        snapshot = buildSnapshot();
        for (const listener of listeners) listener();
      },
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
    openResourceTab: (resource, alongsideIdentityKey) => {
      const view = createViewRef(resource);
      if (!allowsContainer(view, "resources")) return false;
      updateCurrentLayerLayout((layout) => {
        const existing = findViewLocation(layout, view.identityKey);
        if (existing?.container === "floating") return focusFloatingPane(layout, existing.paneId);
        if (existing?.container === "resources") {
          const visible = layout.resources.collapsed
            ? { ...layout, resources: { ...layout.resources, collapsed: false } }
            : layout;
          return activateViewInLayout(
            visible,
            "resources",
            view.identityKey,
            existing.paneIndex,
            (_, width) => width,
          );
        }
        const anchor = findViewLocation(layout, alongsideIdentityKey);
        const paneIndex = anchor?.container === "resources" ? anchor.paneIndex : 0;
        return placeViewInResourcesLayout(
          layout,
          view,
          paneIndex,
          layout.resources.preferredWidthPx,
        );
      });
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
    focusFloating: (paneId) =>
      updateCurrentLayerLayout((layout) => focusFloatingPane(layout, paneId)),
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
    keepLocalLayout: () => {
      const conflict = layoutConflict;
      if (!conflict) return false;
      const document = canonicalDocument(currentDocument());
      const remote = canonicalDocument(conflict.remote);
      if (!document || !remote) return false;
      const saved = persistRecovery({ document, conflictRevision: conflict.revision, remote });
      layoutRecoveryFeedback = saved ? "saved" : "failed";
      revision += 1;
      snapshot = buildSnapshot();
      for (const listener of listeners) listener();
      return saved;
    },
    chooseSavedLayout: () => {
      const conflict = layoutConflict;
      if (!conflict) return false;
      if (serverPort && conflict.revision !== seenRevision) return false;
      const decoded = canonicalDocument(conflict.remote);
      if (!decoded) return false;
      confirmingRecovery = false;
      spaces = [...decoded.spaces];
      activeSpaceId = decoded.activeSpaceId;
      viewAvailabilityOverrides = overridesFrom(decoded.viewOverrides);
      noteSaveBase(conflict.revision);
      persistConflict(null);
      writePending(false);
      ackedSeq = localPublishSeq;
      writeLocalDocument();
      rememberBase();
      return true;
    },
    openLocalRecovery: (id?: string) => {
      const recovery = id ? localRecoveries.find((copy) => copy.id === id) : localRecoveries[0];
      if (!recovery) return false;
      if (layoutIsUnsynced()) {
        if (!saveUnsyncedRecovery()) {
          noteHoldFailure();
          return false;
        }
        heldRecoveryId = recovery.id;
        revision += 1;
        snapshot = buildSnapshot();
        for (const listener of listeners) listener();
        return false;
      }
      heldRecoveryId = null;
      return applyLocalRecovery(recovery);
    },
    confirmOpenLocalRecovery: () => {
      const recovery = localRecoveries.find((copy) => copy.id === heldRecoveryId);
      if (!recovery) return false;
      if (layoutIsUnsynced()) {
        const document = canonicalDocument(currentDocument());
        const key = document ? recoveryKey(document) : null;
        const savedAlready =
          key !== null && localRecoveries.some((copy) => recoveryKey(copy.document) === key);
        if (!savedAlready) {
          if (!saveUnsyncedRecovery()) {
            noteHoldFailure();
            return false;
          }
          revision += 1;
          snapshot = buildSnapshot();
          for (const listener of listeners) listener();
          return false;
        }
      }
      heldRecoveryId = null;
      return applyLocalRecovery(recovery);
    },
    replaceSharedLayout: () => {
      const conflict = layoutConflict;
      if (!conflict || !serverPort || conflict.revision !== seenRevision) return false;
      localPublishSeq += 1;
      markPending();
      const saveRevision = conflict.revision;
      revision += 1;
      snapshot = buildSnapshot();
      for (const listener of listeners) listener();
      enqueuePut(() => saveRevision);
      return true;
    },
    attachServer: (port) => {
      serverGeneration += 1;
      serverPort = port;
      serverRevision = 0;
      seenRevision = Math.max(seenRevision, layoutConflict?.revision ?? 0);
      const retainUnsynced = layoutConflict !== null || pendingSave || localPublishSeq > ackedSeq;
      if (!retainUnsynced) {
        localPublishSeq = 0;
        ackedSeq = 0;
        confirmed = null;
        sentRecords = [];
      } else if (localPublishSeq <= ackedSeq) {
        localPublishSeq = ackedSeq + 1;
      }
      lastRetry = null;
      if (!port) return () => {};
      const generation = serverGeneration;
      let cancelled = false;
      const onDocument = (document: SpaceLayoutServerDocument) => {
        if (!cancelled && generation === serverGeneration)
          receiveServerDocument(document, null, "snapshot");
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
      if (typeof window !== "undefined" && storage === window.localStorage) {
        window.removeEventListener("storage", onRecoveryStorage);
      }
      persistence.dispose();
      listeners.clear();
    },
  };
}

export const defaultSpaceStore = createSpaceStore();

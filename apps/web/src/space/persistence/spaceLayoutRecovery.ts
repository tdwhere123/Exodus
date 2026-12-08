import { randomUUID } from "~/host/identity/clientIds";

import type { MergeableSpaceDocument } from "../spaceLayout";
import { decodePersistedSpaces } from "../spaceLayoutCodec";
import type { SpaceStorageLike } from "./spacePersistence";

/** The server document a window could not merge. Local edits stay beside it. */
export interface SpaceLayoutConflict {
  readonly revision: number;
  readonly remote: MergeableSpaceDocument;
}

const LAYOUT_CONFLICT_KEY = "exodus:space-layout-conflict:v1";
const LAYOUT_PENDING_KEY = "exodus:space-layout-pending:v1";
const LAYOUT_RECOVERY_KEY = "exodus:space-layout-recovery:v1";
const LAYOUT_RECOVERY_COPY_PREFIX = "exodus:space-layout-recovery:v1:copy:";

export interface LocalLayoutRecovery {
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

export function readPendingSave(storage: SpaceStorageLike | null): boolean {
  return storage?.getItem(LAYOUT_PENDING_KEY) === "1";
}

export function readLayoutConflict(storage: SpaceStorageLike | null): SpaceLayoutConflict | null {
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

export function readLocalRecoveries(storage: SpaceStorageLike | null): LocalLayoutRecovery[] {
  if (!storage) return [];
  return [...readRecoveryRecord(storage).copies];
}

export function writeLayoutConflict(
  storage: SpaceStorageLike | null,
  next: SpaceLayoutConflict | null,
) {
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
}

export function writePendingSave(
  storage: SpaceStorageLike | null,
  pending: boolean,
  canSave: () => boolean,
) {
  if (!storage || !canSave()) return;
  try {
    storage.setItem(LAYOUT_PENDING_KEY, pending ? "1" : "");
  } catch {
    // Ignore quota or private-browsing storage failures.
  }
}

export function isRecoveryStorageKey(key: string | null) {
  return key === null || key === LAYOUT_RECOVERY_KEY || key.startsWith(LAYOUT_RECOVERY_COPY_PREFIX);
}

export function canonicalDocument(document: MergeableSpaceDocument): MergeableSpaceDocument | null {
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
}

export function recoveryKey(document: MergeableSpaceDocument): string | null {
  const decoded = canonicalDocument(document);
  return decoded ? JSON.stringify(decoded) : null;
}

function writeRecoveryCopy(storage: SpaceStorageLike, copy: LocalLayoutRecovery): boolean {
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
}

function publishRecoveryIndex(
  storage: SpaceStorageLike,
  copies: readonly LocalLayoutRecovery[],
): boolean {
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
}

export function persistRecovery(
  storage: SpaceStorageLike | null,
  next: {
    readonly document: MergeableSpaceDocument;
    readonly conflictRevision: number;
    readonly remote: MergeableSpaceDocument;
  },
): LocalLayoutRecovery[] | null {
  if (!storage) return null;
  const key = recoveryKey(next.document);
  if (!key) return null;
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
    if (!writeRecoveryCopy(storage, copy)) return null;
  }
  if (!writeRecoveryCopy(storage, saved)) return null;
  // The shared index is a cache rebuilt from the copy records. A writer that
  // snapshotted an older generation retries instead of keeping that snapshot.
  let indexCached = false;
  for (let attempt = 0; attempt < 3 && !indexCached; attempt += 1) {
    const merged = new Map<string, LocalLayoutRecovery>();
    for (const copy of readRecoveryRecord(storage).copies) merged.set(copy.id, copy);
    for (const copy of before.copies) merged.set(copy.id, copy);
    merged.set(saved.id, saved);
    indexCached = publishRecoveryIndex(storage, [...merged.values()]);
  }
  const after = readRecoveryRecord(storage);
  const afterIds = new Set(after.copies.map((copy) => copy.id));
  const own =
    after.copies.find((copy) => copy.id === saved.id) ?? readRecoveryCopy(storage, saved.id);
  const ownKept = own !== null && own !== undefined && recoveryKey(own.document) === key;
  const previousKept = before.copies.every(
    (copy) => afterIds.has(copy.id) || readRecoveryCopy(storage, copy.id) !== null,
  );
  if (!ownKept || !previousKept) return null;
  const visible = new Map(after.copies.map((copy) => [copy.id, copy] as const));
  if (own) visible.set(own.id, own);
  for (const copy of before.copies) {
    if (!visible.has(copy.id)) {
      const stored = readRecoveryCopy(storage, copy.id);
      if (stored) visible.set(stored.id, stored);
    }
  }
  return [...visible.values()];
}

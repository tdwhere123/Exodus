import {
  ConversationId,
  type BotId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  COMPOSER_SUBMISSION_KEY_PREFIX,
  restoreComposerSubmission,
} from "../send/composerSubmissionPersistence";
import {
  decodeConversationDraft,
  decodeExplicitTargetReason,
  decodeInteractionTarget,
  type ComposerSendState,
  type ConversationDraft,
  type DraftAttachmentRef,
  type DraftAttachmentUpload,
  type ExplicitTargetReason,
  type FrozenComposerSubmission,
  type InteractionTarget,
  type SelectionReference,
} from "./interactionTargetTypes";

const DRAFT_KEY_PREFIX = "exodus:interaction-draft:v1:";
const decodeConversationId = Schema.decodeUnknownSync(ConversationId);
export type DraftSession =
  | "unknown"
  | "disconnected"
  | "unauthenticated"
  | {
      readonly environmentId: EnvironmentId;
      readonly localSubjectId: string;
      readonly canSend: boolean;
    };

export function draftOwnerKey(session: Extract<DraftSession, object>) {
  return JSON.stringify([session.environmentId, session.localSubjectId]);
}

function createDraftPartition(prefix: string) {
  return {
    draftPrefix: prefix + DRAFT_KEY_PREFIX,
    submissionPrefix: prefix + COMPOSER_SUBMISSION_KEY_PREFIX,
    target: null as InteractionTarget | null,
    entries: new Map<ConversationId, DraftEntry>(),
    sendStates: new Map<string, { state: ComposerSendState; raw: string | null }>(),
    pendingIds: new Set<ConversationId>(),
    uploads: new Map<DraftAttachmentRef["id"], DraftAttachmentUpload>(),
  };
}

interface InteractionTargetStoreOptions {
  readonly storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  readonly session?: DraftSession;
  readonly persistDebounceMs?: number;
}

type StoredDraft =
  | { kind: "missing"; raw: null }
  | { kind: "corrupt"; raw: string }
  | { kind: "valid"; raw: string; draft: ConversationDraft };

const missing: StoredDraft = { kind: "missing", raw: null };

interface DraftEntry {
  stored: StoredDraft;
  pending?: { draft: ConversationDraft | undefined };
}

function resolveBrowserStorage(): Storage | "unavailable" | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? "unavailable";
  } catch {
    return "unavailable";
  }
}

function freezeSnapshot<T extends object>(snapshot: T): T {
  if (Object.isFrozen(snapshot)) return snapshot;
  Object.freeze(snapshot);
  for (const value of Object.values(snapshot)) {
    if (value !== null && typeof value === "object") freezeSnapshot(value);
  }
  return snapshot;
}

function isEmptyDraft(draft: ConversationDraft) {
  return (
    draft.text.trim() === "" &&
    draft.attachments.length === 0 &&
    draft.selection == null &&
    draft.roomRecipientSelectionInvalid !== true &&
    (draft.roomRecipientBotIds?.length ?? 0) === 0
  );
}

function decodeStoredDraft(id: ConversationId, raw: string | null): StoredDraft {
  if (raw === null) return missing;
  try {
    const draft = decodeConversationDraft(JSON.parse(raw));
    if (draft.conversationId === id) return { kind: "valid", raw, draft: freezeSnapshot(draft) };
  } catch {
    // Keep the raw record available for explicit recovery.
  }
  return { kind: "corrupt", raw };
}

function visibleDraft(entry: DraftEntry) {
  if (entry.pending) return entry.pending.draft;
  return entry.stored.kind === "valid" ? entry.stored.draft : undefined;
}

type DraftEdit = Partial<{
  readonly text: string;
  readonly richDoc: unknown;
  readonly attachments: readonly DraftAttachmentRef[];
  readonly selection: SelectionReference | null;
  readonly roomRecipientBotIds: readonly BotId[];
}>;

type FreezeSubmissionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "storage_write_failed" };

export type { DraftAttachmentRef, SelectionReference } from "./interactionTargetTypes";
export type InteractionTargetStore = ReturnType<typeof createInteractionTargetStore>;

export function createInteractionTargetStore(options?: InteractionTargetStoreOptions) {
  const storageConfig = options?.storage === undefined ? resolveBrowserStorage() : options.storage;
  const storage = storageConfig === "unavailable" ? null : storageConfig;
  const observeBrowserStorage = options?.storage === undefined && storage !== null;
  const debounceMs = options?.persistDebounceMs ?? 150;
  const listeners = new Set<() => void>();
  const partitions = new Map<string, ReturnType<typeof createDraftPartition>>();
  const timers = new Map<ConversationId, ReturnType<typeof setTimeout>>();
  // Standalone stores use their caller's isolated storage. The app starts locked.
  let session: DraftSession | undefined;
  let partition = createDraftPartition("");
  const storageKey = (id: ConversationId) => partition.draftPrefix + id;
  const readable = () => typeof session !== "string";
  const canSend = (environmentId: EnvironmentId | null | undefined) =>
    session === undefined ||
    (typeof session === "object" && session.canSend && session.environmentId === environmentId);

  const cancelTimer = (id: ConversationId) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
  };

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const read = (id: ConversationId) => {
    let entry = partition.entries.get(id);
    if (!entry) {
      entry = { stored: missing };
      partition.entries.set(id, entry);
    }
    if (!storage) return { entry, available: true };
    try {
      const raw = storage.getItem(storageKey(id));
      if (entry.stored.raw !== raw) {
        // An edit based on a replaced record must never overwrite that record.
        entry.stored = decodeStoredDraft(id, raw);
        delete entry.pending;
        partition.pendingIds.delete(id);
        cancelTimer(id);
      }
      return { entry, available: true };
    } catch {
      return { entry, available: false };
    }
  };

  const persistDraft = (id: ConversationId) => {
    cancelTimer(id);
    if (!storage) return true;
    const before = partition.entries.get(id)?.pending?.draft;
    const { entry, available } = read(id);
    if (!available) return false;
    if (!entry.pending) {
      if (visibleDraft(entry) !== before) notify();
      return true;
    }
    const { draft } = entry.pending;
    try {
      if (draft === undefined) {
        storage.removeItem(storageKey(id));
        entry.stored = missing;
      } else {
        const raw = JSON.stringify(draft);
        storage.setItem(storageKey(id), raw);
        entry.stored = { kind: "valid", raw, draft };
      }
      delete entry.pending;
      partition.pendingIds.delete(id);
      return true;
    } catch {
      // Preserve the in-memory edit for a later retry.
      return false;
    }
  };

  const flushPersistence = () => {
    for (const id of partition.pendingIds) persistDraft(id);
  };

  const commitDraft = (
    id: ConversationId,
    entry: DraftEntry,
    draft: ConversationDraft | undefined,
  ) => {
    if (visibleDraft(entry) === draft) return;
    entry.pending = { draft };
    if (storage) {
      partition.pendingIds.add(id);
      cancelTimer(id);
      if (debounceMs <= 0) persistDraft(id);
      else
        timers.set(
          id,
          setTimeout(() => persistDraft(id), debounceMs),
        );
    }
    notify();
  };

  const setSession = (next: DraftSession) => {
    if (typeof next === "object" && (!next.environmentId || !next.localSubjectId.trim()))
      next = "unknown";
    if (
      session === next ||
      (typeof session === "object" &&
        typeof next === "object" &&
        session.environmentId === next.environmentId &&
        session.localSubjectId === next.localSubjectId &&
        session.canSend === next.canSend)
    )
      return;
    flushPersistence();
    for (const record of partition.sendStates.values()) {
      if (record.state.phase === "sending" && record.state.submission) {
        record.state = { ...record.state, phase: "unknown", submission: record.state.submission };
      }
    }
    for (const [id, upload] of partition.uploads) {
      if (upload.status === "uploading")
        partition.uploads.set(id, { status: "failed", file: upload.file, reason: "unavailable" });
    }
    const previousTarget = partition.target;
    session = typeof next === "object" ? Object.freeze({ ...next }) : next;
    if (typeof next === "object") {
      const prefix = "exodus:interaction:v2:" + draftOwnerKey(next) + ":";
      partition = partitions.get(prefix) ?? createDraftPartition(prefix);
      // Preserve an explicit startup selection until the first session resolves.
      if (partitions.size === 0) partition.target = previousTarget;
      partitions.set(prefix, partition);
    } else {
      partition = createDraftPartition("");
      if (partitions.size === 0) partition.target = previousTarget;
    }
    // Invalidate delayed target-bound actions, including preview captures.
    if (partition.target) partition.target = Object.freeze({ ...partition.target });
    notify();
  };
  if (options?.storage === undefined || options.session !== undefined)
    setSession(options?.session ?? "unknown");

  const getDraft = (id: ConversationId) => (readable() ? visibleDraft(read(id).entry) : undefined);

  const getComposerSendState = (scopeKey: string) => {
    if (!readable()) return undefined;
    const cached = partition.sendStates.get(scopeKey);
    if (!storage) return cached?.state;
    try {
      const raw = storage.getItem(partition.submissionPrefix + scopeKey);
      if (cached !== undefined && raw === cached.raw) return cached.state;
      if (raw === null) {
        partition.sendStates.delete(scopeKey);
        return undefined;
      }
      const state = restoreComposerSubmission(raw, getDraft);
      partition.sendStates.set(scopeKey, { state, raw });
      return state;
    } catch {
      return cached?.state;
    }
  };

  const setFrozenSubmission = (
    scopeKey: string,
    submission: FrozenComposerSubmission,
  ): FreezeSubmissionResult => {
    if (!readable() || storageConfig === "unavailable")
      return { ok: false, reason: "storage_write_failed" };
    let raw: string | null = null;
    if (storage) {
      const key = partition.submissionPrefix + scopeKey;
      if (!persistDraft(submission.conversationId)) {
        return { ok: false, reason: "storage_write_failed" };
      }
      try {
        raw = JSON.stringify(submission);
        storage.setItem(key, raw);
      } catch {
        return { ok: false, reason: "storage_write_failed" };
      }
    }
    partition.sendStates.set(scopeKey, {
      raw,
      state: { phase: "sending", requestId: submission.envelope.requestId, submission },
    });
    notify();
    return { ok: true };
  };

  const markFrozenSubmissionUnknown = (
    scopeKey: string,
    options?: { readonly retryBlockedReason: "storage_write_failed" },
  ):
    | FreezeSubmissionResult
    | { readonly ok: false; readonly reason: "missing_frozen_submission" } => {
    const current = getComposerSendState(scopeKey);
    if (
      (current?.phase !== "sending" && current?.phase !== "unknown") ||
      current.submission === undefined
    ) {
      return { ok: false, reason: "missing_frozen_submission" };
    }

    const raw = partition.sendStates.get(scopeKey)?.raw ?? null;
    let retryBlockedReason = options?.retryBlockedReason;
    if (retryBlockedReason === undefined && storage !== null && raw !== null) {
      try {
        // The saved record already restores as unknown. Keep its original draft snapshot intact.
        storage.setItem(partition.submissionPrefix + scopeKey, raw);
      } catch {
        retryBlockedReason = "storage_write_failed";
      }
    }
    partition.sendStates.set(scopeKey, {
      raw,
      state: {
        phase: "unknown",
        requestId: current.submission.envelope.requestId,
        submission: current.submission,
        ...(retryBlockedReason === undefined ? {} : { retryBlockedReason }),
      },
    });
    notify();
    return retryBlockedReason === undefined
      ? { ok: true }
      : { ok: false, reason: retryBlockedReason };
  };

  const setComposerSendState = (
    scopeKey: string,
    state: Exclude<ComposerSendState, { readonly phase: "sending" | "unknown" }>,
  ) => {
    if (!readable()) return;
    let raw = partition.sendStates.get(scopeKey)?.raw ?? null;
    if (storage && raw !== null) {
      try {
        storage.removeItem(partition.submissionPrefix + scopeKey);
        raw = null;
      } catch {
        // Preserve the current result and let a reload reconcile the saved submission.
      }
    }
    partition.sendStates.set(scopeKey, { state, raw });
    notify();
  };

  const forgetAttachmentUploads = (ids: readonly DraftAttachmentRef["id"][]) => {
    const next = new Map(partition.uploads);
    for (const id of ids) next.delete(id);
    partition.uploads = next;
  };

  const editDraft = (conversationId: ConversationId, edit: DraftEdit) => {
    if (!readable()) return;
    const id = decodeConversationId(conversationId);
    const { entry } = read(id);
    if (entry.stored.kind === "corrupt") return;
    const current = visibleDraft(entry);
    const baseline = current ?? (entry.stored.kind === "valid" ? entry.stored.draft : undefined);
    const { richDoc, roomRecipientSelectionInvalid, ...candidate } = {
      text: "",
      attachments: [],
      ...current,
      ...edit,
      version: 1,
      conversationId: id,
      updatedAtMs: Math.max(Date.now(), (baseline?.updatedAtMs ?? -1) + 1),
      revision: (baseline?.revision ?? 0) + 1,
    };
    const draft = decodeConversationDraft(
      structuredClone({
        ...candidate,
        ...(richDoc === undefined ? {} : { richDoc }),
        ...(edit.roomRecipientBotIds === undefined && roomRecipientSelectionInvalid === true
          ? { roomRecipientSelectionInvalid }
          : {}),
      }),
    );
    commitDraft(id, entry, isEmptyDraft(draft) ? undefined : freezeSnapshot(draft));
  };

  const onStorage = (event: StorageEvent) => {
    if (!readable() || event.storageArea !== storage) return;
    if (event.key === null) {
      for (const id of partition.entries.keys()) read(id);
    } else if (event.key.startsWith(partition.draftPrefix)) {
      const id = event.key.slice(partition.draftPrefix.length) as ConversationId;
      if (partition.entries.has(id)) read(id);
    } else if (event.key.startsWith(partition.submissionPrefix)) {
      getComposerSendState(event.key.slice(partition.submissionPrefix.length));
    } else {
      return;
    }
    notify();
  };

  return {
    getSession: () => session,
    setSession,
    canSend,
    getActiveTarget: () => partition.target,
    setExplicitTarget: (target: InteractionTarget | null, reason: ExplicitTargetReason) => {
      decodeExplicitTargetReason(reason);
      const next = target === null ? null : Object.freeze(decodeInteractionTarget(target));
      if (next?.conversationId === partition.target?.conversationId) return;
      partition.target = next;
      notify();
    },
    getDraft,
    getComposerSendState,
    setComposerSendState,
    setFrozenSubmission,
    markFrozenSubmissionUnknown,
    getDraftAttachmentUploads: () => partition.uploads,
    setDraftAttachmentUpload: (
      conversationId: ConversationId,
      attachmentId: DraftAttachmentRef["id"],
      upload: DraftAttachmentUpload,
    ) => {
      if (!getDraft(conversationId)?.attachments.some(({ id }) => id === attachmentId)) return;
      partition.uploads = new Map(partition.uploads).set(attachmentId, upload);
      notify();
    },
    setDraftText: (conversationId: ConversationId, text: string, richDoc?: unknown) => {
      editDraft(conversationId, { text, richDoc });
    },
    setDraftRoomRecipientBotIds: (
      conversationId: ConversationId,
      botIds: readonly BotId[],
      options?: { readonly text: string },
    ) => {
      editDraft(conversationId, {
        roomRecipientBotIds: botIds,
        ...(options === undefined ? {} : { text: options.text, richDoc: undefined }),
      });
    },
    addDraftAttachment: (conversationId: ConversationId, attachment: DraftAttachmentRef) => {
      const attachments = getDraft(conversationId)?.attachments ?? [];
      const index = attachments.findIndex((ref) => ref.id === attachment.id);
      editDraft(conversationId, {
        attachments: index < 0 ? [...attachments, attachment] : attachments.with(index, attachment),
      });
    },
    removeDraftAttachment: (conversationId: ConversationId, id: DraftAttachmentRef["id"]) => {
      const current = getDraft(conversationId);
      if (!current) return;
      const attachments = current.attachments.filter((ref) => ref.id !== id);
      if (attachments.length !== current.attachments.length) {
        forgetAttachmentUploads([id]);
        editDraft(conversationId, { attachments });
      }
    },
    setDraftSelection: (conversationId: ConversationId, selection: SelectionReference | null) => {
      editDraft(conversationId, { selection });
    },
    // Read storage before acting on a receipt, including before its storage event arrives.
    clearDraft: (conversationId: ConversationId, submittedDraft?: ConversationDraft) => {
      if (!readable()) return;
      const id = decodeConversationId(conversationId);
      const { entry, available } = read(id);
      if (!available) return;
      const current = visibleDraft(entry);
      if (submittedDraft !== undefined && current !== submittedDraft) return;
      try {
        storage?.removeItem(storageKey(id));
      } catch {
        return;
      }
      if (current?.attachments.length)
        forgetAttachmentUploads(current.attachments.map(({ id }) => id));
      partition.entries.delete(id);
      partition.pendingIds.delete(id);
      cancelTimer(id);
      notify();
    },
    flushPersistence,
    subscribe: (listener: () => void) => {
      if (observeBrowserStorage && listeners.size === 0) {
        window.addEventListener("storage", onStorage);
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (observeBrowserStorage && listeners.size === 0) {
          window.removeEventListener("storage", onStorage);
        }
      };
    },
  };
}

export const defaultInteractionTargetStore = createInteractionTargetStore();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", defaultInteractionTargetStore.flushPersistence);
}

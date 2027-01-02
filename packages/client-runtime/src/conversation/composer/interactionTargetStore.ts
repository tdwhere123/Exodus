import {
  ForkBringBackConclusionCommand,
  MainHeldQueueDisposition,
} from "@exodus/contracts/conversation";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  ConversationId,
  NonNegativeInt,
  type BotId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  decodeConversationDraft,
  decodeExplicitTargetReason,
  decodeInteractionTarget,
  draftOwnerKey,
  type AcceptedComposerHandoff,
  type ComposerSendState,
  type ConversationDraft,
  type DraftAttachmentRef,
  type DraftAttachmentUpload,
  type DraftSession,
  type ExplicitTargetReason,
  type FrozenComposerSubmission,
  type InteractionTarget,
  type KeyValueStoragePort,
  type SelectionReference,
} from "./interactionTargetTypes.ts";

const EMPTY_HANDOFFS: readonly AcceptedComposerHandoff[] = [];
const DRAFT_KEY_PREFIX = "exodus:interaction-draft:v1:";
const FORK_BRING_BACK_KEY_PREFIX = "exodus:fork-bring-back:v1:";
const decodeCommandEnvelope = Schema.decodeUnknownSync(CommandEnvelope);
type BringBackEnvelope = CommandEnvelope<typeof ForkBringBackConclusionCommand>;
export const COMPOSER_SUBMISSION_KEY_PREFIX = "exodus:interaction-send:v1:";
const decodeConversationId = Schema.decodeUnknownSync(ConversationId);

const decodeSubmission = Schema.decodeUnknownSync(
  Schema.Struct({
    envelope: CommandEnvelope,
    confirmedModelVersion: Schema.optionalKey(NonNegativeInt),
    conversationId: ConversationId,
    submittedDraft: Schema.optionalKey(Schema.Unknown),
    activeRunPresent: Schema.Boolean,
    pausedQueue: Schema.Struct({
      isPaused: Schema.Boolean,
      pauseVersion: NonNegativeInt,
      heldCount: NonNegativeInt,
    }),
    heldQueueDisposition: Schema.optionalKey(MainHeldQueueDisposition),
    steered: Schema.Boolean,
  }),
  { onExcessProperty: "error" },
);

function restoreComposerSubmission(
  raw: string,
  getDraft: (id: ConversationId) => ConversationDraft | undefined,
): ComposerSendState {
  const saved = decodeSubmission(JSON.parse(raw));
  const current = getDraft(saved.conversationId);
  const submittedDraft =
    saved.submittedDraft === undefined ? undefined : decodeConversationDraft(saved.submittedDraft);
  return {
    phase: "unknown",
    requestId: saved.envelope.requestId,
    submission: {
      ...saved,
      heldQueueDisposition: saved.heldQueueDisposition,
      submittedDraft:
        JSON.stringify(current) === JSON.stringify(submittedDraft) ? current : undefined,
    },
  };
}

function createDraftPartition(prefix: string) {
  return {
    draftPrefix: prefix + DRAFT_KEY_PREFIX,
    submissionPrefix: prefix + COMPOSER_SUBMISSION_KEY_PREFIX,
    bringBackPrefix: prefix + FORK_BRING_BACK_KEY_PREFIX,
    bringBacks: new Map<ConversationId, { raw: string; envelope: BringBackEnvelope }>(),
    target: null as InteractionTarget | null,
    entries: new Map<ConversationId, DraftEntry>(),
    sendStates: new Map<string, { state: ComposerSendState; raw: string | null }>(),
    acceptedHandoffs: new Map<string, readonly AcceptedComposerHandoff[]>(),
    pendingIds: new Set<ConversationId>(),
    uploads: new Map<DraftAttachmentRef["id"], DraftAttachmentUpload>(),
  };
}

export interface InteractionTargetStoreOptions {
  readonly storage?: KeyValueStoragePort | "unavailable" | null;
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
    draft.mainTarget?.matterId === undefined &&
    !draft.recordOnly &&
    draft.replyToMessageId == null &&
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
  readonly mainTarget: NonNullable<ConversationDraft["mainTarget"]>;
  readonly text: string;
  readonly richDoc: unknown;
  readonly attachments: readonly DraftAttachmentRef[];
  readonly selection: SelectionReference | null;
  readonly roomRecipientBotIds: readonly BotId[];
  readonly recordOnly: boolean;
  readonly replyToMessageId: ConversationDraft["replyToMessageId"];
  readonly replyBotId: ConversationDraft["replyBotId"];
}>;

type FreezeSubmissionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "storage_write_failed" };

export type InteractionTargetStore = ReturnType<typeof createInteractionTargetStore>;

export function createInteractionTargetStore(options?: InteractionTargetStoreOptions) {
  const storageConfig = options?.storage ?? null;
  const storage = storageConfig === "unavailable" ? null : storageConfig;
  const debounceMs = options?.persistDebounceMs ?? 150;

  const wildcardListeners = new Set<() => void>();
  const targetListeners = new Set<() => void>();
  const sessionListeners = new Set<() => void>();
  const draftListeners = new Map<ConversationId, Set<() => void>>();
  const sendStateListeners = new Map<string, Set<() => void>>();
  let activeListenerCount = 0;
  let unsubscribeExternalStorage: (() => void) | null = null;

  const partitions = new Map<string, ReturnType<typeof createDraftPartition>>();
  const timers = new Map<ConversationId, ReturnType<typeof setTimeout>>();
  // Standalone stores use their caller's isolated storage. Host apps pass an explicit session.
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

  const invoke = (set: ReadonlySet<() => void> | undefined) => {
    if (!set) return;
    for (const listener of set) listener();
  };

  const notifyAll = () => {
    invoke(sessionListeners);
    invoke(targetListeners);
    for (const set of draftListeners.values()) invoke(set);
    for (const set of sendStateListeners.values()) invoke(set);
    invoke(wildcardListeners);
  };

  const notifyTarget = () => {
    invoke(targetListeners);
    invoke(wildcardListeners);
  };

  const notifyDraft = (id: ConversationId) => {
    invoke(draftListeners.get(id));
    invoke(wildcardListeners);
  };

  const notifySendState = (scopeKey: string) => {
    invoke(sendStateListeners.get(scopeKey));
    invoke(wildcardListeners);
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
      if (visibleDraft(entry) !== before) notifyDraft(id);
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
          // @effect-diagnostics-next-line globalTimers:off -- synchronous external store debounce timer
          setTimeout(() => persistDraft(id), debounceMs),
        );
    }
    notifyDraft(id);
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
    notifyAll();
  };
  if (options?.session !== undefined) setSession(options.session);

  const getDraft = (id: ConversationId) => (readable() ? visibleDraft(read(id).entry) : undefined);

  const getForkBringBackSubmission = (id: ConversationId): BringBackEnvelope | undefined => {
    if (!readable() || storageConfig === "unavailable")
      throw new Error("Submission storage is unavailable.");
    const cached = partition.bringBacks.get(id);
    const raw = storage ? storage.getItem(partition.bringBackPrefix + id) : (cached?.raw ?? null);
    if (raw === null) {
      partition.bringBacks.delete(id);
      return undefined;
    }
    if (cached?.raw === raw) return cached.envelope;
    const envelope = decodeCommandEnvelope(JSON.parse(raw));
    if (
      envelope.command !== ForkBringBackConclusionCommand ||
      envelope.payload.forkConversationId !== id
    )
      throw new Error("Saved conclusion request is invalid.");
    freezeSnapshot(envelope);
    partition.bringBacks.set(id, { raw, envelope });
    return envelope;
  };

  const freezeForkBringBackSubmission = (envelope: BringBackEnvelope): BringBackEnvelope => {
    if (typeof session === "object" && !session.canSend)
      throw new Error("Command submission is unavailable.");
    const id = envelope.payload.forkConversationId;
    const pending = getForkBringBackSubmission(id);
    if (pending) return pending;
    const raw = JSON.stringify(envelope);
    storage?.setItem(partition.bringBackPrefix + id, raw);
    freezeSnapshot(envelope);
    partition.bringBacks.set(id, { raw, envelope });
    return envelope;
  };

  const clearForkBringBackSubmission = (
    id: ConversationId,
    requestId: BringBackEnvelope["requestId"],
  ) => {
    if (getForkBringBackSubmission(id)?.requestId !== requestId) return;
    storage?.removeItem(partition.bringBackPrefix + id);
    partition.bringBacks.delete(id);
  };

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
    notifySendState(scopeKey);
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
    notifySendState(scopeKey);
    return retryBlockedReason === undefined
      ? { ok: true }
      : { ok: false, reason: retryBlockedReason };
  };

  const getAcceptedHandoffs = (scopeKey: string): readonly AcceptedComposerHandoff[] =>
    readable() ? (partition.acceptedHandoffs.get(scopeKey) ?? EMPTY_HANDOFFS) : EMPTY_HANDOFFS;

  const reconcileAcceptedHandoffs = (scopeKey: string, messageIds: ReadonlySet<string>) => {
    const previous = getAcceptedHandoffs(scopeKey);
    const remaining = previous.filter((entry) => !messageIds.has(entry.messageId));
    if (remaining.length === previous.length) return;
    if (remaining.length) partition.acceptedHandoffs.set(scopeKey, remaining);
    else partition.acceptedHandoffs.delete(scopeKey);
    notifySendState(scopeKey);
  };

  const setComposerSendState = (
    scopeKey: string,
    state: Exclude<ComposerSendState, { readonly phase: "sending" | "unknown" }>,
    handoff?: AcceptedComposerHandoff,
  ) => {
    if (!readable()) return;
    const prior = partition.sendStates.get(scopeKey)?.state;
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
    if (
      handoff &&
      (((state.phase === "accepted_running" || state.phase === "accepted_queued") &&
        state.requestId === handoff.requestId) ||
        // A Room record-only publication is accepted without starting a run.
        (state.phase === "idle" &&
          handoff.roomId !== undefined &&
          (prior?.phase === "sending" || prior?.phase === "unknown") &&
          prior.requestId === handoff.requestId))
    ) {
      const previous = getAcceptedHandoffs(scopeKey);
      if (
        !previous.some(
          (entry) => entry.requestId === handoff.requestId || entry.messageId === handoff.messageId,
        )
      ) {
        partition.acceptedHandoffs.set(scopeKey, [...previous, handoff]);
      }
    }
    notifySendState(scopeKey);
  };

  const forgetAttachmentUploads = (ids: readonly DraftAttachmentRef["id"][]) => {
    const next = new Map(partition.uploads);
    for (const id of ids) next.delete(id);
    partition.uploads = next;
  };

  const editDraft = (
    conversationId: ConversationId,
    edit: DraftEdit,
    mainVersion?: number | null,
  ) => {
    if (!readable()) return;
    const id = decodeConversationId(conversationId);
    const { entry } = read(id);
    if (entry.stored.kind === "corrupt") return;
    const current = visibleDraft(entry);
    const baseline = current ?? (entry.stored.kind === "valid" ? entry.stored.draft : undefined);
    const { richDoc, roomRecipientSelectionInvalid, ...candidate } = {
      text: "",
      attachments: [],
      ...(current === undefined && mainVersion !== undefined
        ? { mainTarget: { expectedVersion: mainVersion } }
        : {}),
      ...current,
      ...edit,
      version: 1,
      conversationId: id,
      // @effect-diagnostics-next-line globalDate:off -- monotonic client draft timestamp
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

  const onExternalStorageChange = (key: string | null) => {
    if (!readable()) return;
    if (key === null) {
      for (const id of partition.entries.keys()) read(id);
      for (const scopeKey of partition.sendStates.keys()) getComposerSendState(scopeKey);
      for (const set of draftListeners.values()) invoke(set);
      for (const set of sendStateListeners.values()) invoke(set);
      invoke(wildcardListeners);
      return;
    }
    if (key.startsWith(partition.draftPrefix)) {
      const id = key.slice(partition.draftPrefix.length) as ConversationId;
      if (partition.entries.has(id) || draftListeners.has(id)) {
        read(id);
        notifyDraft(id);
      }
      return;
    }
    if (key.startsWith(partition.submissionPrefix)) {
      const scopeKey = key.slice(partition.submissionPrefix.length);
      getComposerSendState(scopeKey);
      notifySendState(scopeKey);
    }
  };

  const attachExternalListener = () => {
    activeListenerCount += 1;
    if (activeListenerCount === 1 && storage?.subscribe) {
      unsubscribeExternalStorage = storage.subscribe(onExternalStorageChange);
    }
  };

  const detachExternalListener = () => {
    activeListenerCount = Math.max(0, activeListenerCount - 1);
    if (activeListenerCount === 0 && unsubscribeExternalStorage !== null) {
      unsubscribeExternalStorage();
      unsubscribeExternalStorage = null;
    }
  };

  const registerListener = (set: Set<() => void>, listener: () => void, onEmpty?: () => void) => {
    const added = !set.has(listener);
    if (added) {
      set.add(listener);
      attachExternalListener();
    }
    return () => {
      if (!set.delete(listener)) return;
      if (set.size === 0) onEmpty?.();
      detachExternalListener();
    };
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
      notifyTarget();
    },
    getDraft,
    getForkBringBackSubmission,
    freezeForkBringBackSubmission,
    clearForkBringBackSubmission,
    getComposerSendState,
    getAcceptedHandoffs,
    reconcileAcceptedHandoffs,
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
      notifyDraft(conversationId);
    },
    setDraftText: (
      conversationId: ConversationId,
      text: string,
      richDoc?: unknown,
      mainVersion?: number | null,
    ) => {
      editDraft(conversationId, { text, richDoc }, mainVersion);
    },
    setMainDraftTarget: (
      conversationId: ConversationId,
      draft: ConversationDraft | undefined,
      mainTarget: NonNullable<ConversationDraft["mainTarget"]>,
    ) => {
      if (getDraft(conversationId) !== draft) return;
      editDraft(conversationId, { mainTarget });
      persistDraft(conversationId);
    },
    setDraftRoomRecordOnly: (conversationId: ConversationId, recordOnly: boolean) => {
      editDraft(conversationId, { recordOnly });
      persistDraft(conversationId);
    },
    keepRoomDraftTextOnly: (draft: ConversationDraft, text: string) => {
      if (!draft.recordOnly || getDraft(draft.conversationId) !== draft) return;
      forgetAttachmentUploads(draft.attachments.map(({ id }) => id));
      editDraft(draft.conversationId, {
        text,
        richDoc: undefined,
        selection: null,
        attachments: [],
        roomRecipientBotIds: [],
        replyBotId: null,
      });
    },
    setDraftRoomReply: (
      conversationId: ConversationId,
      reply: {
        readonly messageId: NonNullable<ConversationDraft["replyToMessageId"]>;
        readonly botId: BotId;
      } | null,
    ) => {
      editDraft(conversationId, {
        replyToMessageId: reply?.messageId ?? null,
        replyBotId: reply?.botId ?? null,
        roomRecipientBotIds: getDraft(conversationId)?.roomRecipientBotIds ?? [],
      });
    },
    setDraftRoomRecipientBotIds: (
      conversationId: ConversationId,
      botIds: readonly BotId[],
      options?: { readonly text?: string; readonly removeReplyRecipient?: boolean },
    ) => {
      editDraft(conversationId, {
        roomRecipientBotIds: botIds,
        ...(options?.removeReplyRecipient ? { replyBotId: null } : {}),
        ...(options?.text === undefined ? {} : { text: options.text, richDoc: undefined }),
      });
    },
    addDraftAttachment: (
      conversationId: ConversationId,
      attachment: DraftAttachmentRef,
      mainVersion?: number | null,
    ) => {
      const attachments = getDraft(conversationId)?.attachments ?? [];
      const index = attachments.findIndex((ref) => ref.id === attachment.id);
      editDraft(
        conversationId,
        {
          attachments:
            index < 0 ? [...attachments, attachment] : attachments.with(index, attachment),
        },
        mainVersion,
      );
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
      notifyDraft(id);
    },
    flushPersistence,
    subscribe: (listener: () => void) => registerListener(wildcardListeners, listener),
    subscribeTarget: (listener: () => void) => registerListener(targetListeners, listener),
    subscribeSession: (listener: () => void) => registerListener(sessionListeners, listener),
    subscribeDraft: (conversationId: ConversationId, listener: () => void) => {
      let set = draftListeners.get(conversationId);
      if (!set) {
        set = new Set();
        draftListeners.set(conversationId, set);
      }
      return registerListener(set, listener, () => draftListeners.delete(conversationId));
    },
    subscribeSendState: (scopeKey: string, listener: () => void) => {
      let set = sendStateListeners.get(scopeKey);
      if (!set) {
        set = new Set();
        sendStateListeners.set(scopeKey, set);
      }
      return registerListener(set, listener, () => sendStateListeners.delete(scopeKey));
    },
  };
}

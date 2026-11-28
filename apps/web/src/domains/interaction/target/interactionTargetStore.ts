import { ConversationId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";

import {
  decodeConversationDraft,
  decodeDraftCollection,
  decodeExplicitTargetReason,
  decodeInteractionTarget,
  type ConversationDraft,
  type DraftAttachmentRef,
  type ExplicitTargetReason,
  type InteractionTarget,
  type SelectionReference,
} from "./interactionTargetTypes";

const DRAFTS_STORAGE_KEY = "exodus:interaction-drafts:v1";
const decodeConversationId = Schema.decodeUnknownSync(ConversationId);

interface InteractionTargetStoreOptions {
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null;
  readonly persistDebounceMs?: number;
}

function resolveBrowserStorage() {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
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
  return draft.text.trim() === "" && draft.attachments.length === 0 && draft.selection == null;
}

function readDrafts(storage: InteractionTargetStoreOptions["storage"]) {
  const raw = storage?.getItem(DRAFTS_STORAGE_KEY);
  if (raw == null) return [];
  const collection = decodeDraftCollection(JSON.parse(raw));
  return collection.drafts.filter((draft) => !isEmptyDraft(draft)).map(freezeSnapshot);
}

type DraftEdit = Partial<{
  readonly text: string;
  readonly richDoc: unknown;
  readonly attachments: readonly DraftAttachmentRef[];
  readonly selection: SelectionReference | null;
}>;

export type InteractionTargetStore = ReturnType<typeof createInteractionTargetStore>;

export function createInteractionTargetStore(options?: InteractionTargetStoreOptions) {
  const storage = options?.storage === undefined ? resolveBrowserStorage() : options.storage;
  const debounceMs = options?.persistDebounceMs ?? 150;
  const listeners = new Set<() => void>();
  const drafts = new Map<ConversationId, ConversationDraft>();
  let activeTarget: InteractionTarget | null = null;
  let unreadableStorage = false;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    for (const draft of readDrafts(storage)) drafts.set(draft.conversationId, draft);
  } catch {
    unreadableStorage = true;
  }

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const flushPersistence = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!storage || !dirty) return;

    try {
      storage.setItem(
        DRAFTS_STORAGE_KEY,
        JSON.stringify({ version: 1, drafts: [...drafts.values()] }),
      );
      dirty = false;
      unreadableStorage = false;
    } catch {
      // Keep the in-memory drafts and allow a later edit or flush to retry.
    }
  };

  const commitDraft = (conversationId: ConversationId, draft: ConversationDraft | undefined) => {
    const changed = draft === undefined ? drafts.delete(conversationId) : true;
    if (draft !== undefined) drafts.set(conversationId, draft);

    if (storage && (changed || unreadableStorage)) {
      dirty = true;
      clearTimeout(timer);
      if (debounceMs <= 0) flushPersistence();
      else timer = setTimeout(flushPersistence, debounceMs);
    }
    if (changed) notify();
  };

  const editDraft = (conversationId: ConversationId, edit: DraftEdit) => {
    const current = drafts.get(conversationId);
    const { richDoc, ...candidate } = {
      text: "",
      attachments: [],
      ...current,
      ...edit,
      version: 1,
      conversationId,
      updatedAtMs: Date.now(),
    };
    const draft = decodeConversationDraft(
      structuredClone({ ...candidate, ...(richDoc === undefined ? {} : { richDoc }) }),
    );
    commitDraft(draft.conversationId, isEmptyDraft(draft) ? undefined : freezeSnapshot(draft));
  };

  return {
    getActiveTarget: () => activeTarget,
    setExplicitTarget: (target: InteractionTarget | null, reason: ExplicitTargetReason) => {
      decodeExplicitTargetReason(reason);
      const next = target === null ? null : Object.freeze(decodeInteractionTarget(target));
      if (next?.conversationId === activeTarget?.conversationId) return;
      activeTarget = next;
      notify();
    },
    getDraft: (conversationId: ConversationId) => drafts.get(conversationId),
    setDraftText: (conversationId: ConversationId, text: string, richDoc?: unknown) => {
      editDraft(conversationId, { text, richDoc });
    },
    addDraftAttachment: (conversationId: ConversationId, attachment: DraftAttachmentRef) => {
      const attachments = drafts.get(conversationId)?.attachments ?? [];
      const index = attachments.findIndex((ref) => ref.id === attachment.id);
      editDraft(conversationId, {
        attachments: index < 0 ? [...attachments, attachment] : attachments.with(index, attachment),
      });
    },
    removeDraftAttachment: (conversationId: ConversationId, id: DraftAttachmentRef["id"]) => {
      const current = drafts.get(conversationId);
      if (!current) return;
      const attachments = current.attachments.filter((ref) => ref.id !== id);
      if (attachments.length !== current.attachments.length)
        editDraft(conversationId, { attachments });
    },
    setDraftSelection: (conversationId: ConversationId, selection: SelectionReference | null) => {
      editDraft(conversationId, { selection });
    },
    // A send receipt can clear the snapshot it submitted while preserving newer edits.
    clearDraft: (conversationId: ConversationId, submittedDraft?: ConversationDraft) => {
      const id = decodeConversationId(conversationId);
      if (submittedDraft !== undefined && drafts.get(id) !== submittedDraft) return;
      commitDraft(id, undefined);
    },
    flushPersistence,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultInteractionTargetStore = createInteractionTargetStore();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", defaultInteractionTargetStore.flushPersistence);
}

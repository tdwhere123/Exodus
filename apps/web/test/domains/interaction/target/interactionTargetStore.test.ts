import {
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type {
  DraftAttachmentRef,
  SelectionReference,
} from "~/domains/interaction/target/interactionTargetTypes";

const storageKey = (id: ConversationId) => `exodus:interaction-draft:v1:${id}`;
const first = ConversationId.make("main-alex");
const second = ConversationId.make("room-research");
const attachment: DraftAttachmentRef = {
  id: "notes",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
};
const selection: SelectionReference = {
  resource: { kind: "file", projectId: ProjectId.make("research"), path: "notes.txt" },
  label: "Notes",
  excerpt: "selected line",
  range: { startLine: 4, endLine: 4 },
};

function memoryStorage(initial?: ReadonlyArray<readonly [string, string]>) {
  const values = new Map(initial);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
    removeItem: vi.fn((key: string) => values.delete(key)),
  };
}

describe("interaction target store", () => {
  it("switches targets explicitly and keeps each conversation's snapshot", () => {
    const store = createInteractionTargetStore({ storage: null });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setExplicitTarget({ conversationId: first }, "user-select");
    const target = store.getActiveTarget();
    store.setExplicitTarget({ conversationId: first }, "composer-focus");
    expect(store.getActiveTarget()).toBe(target);
    expect(listener).toHaveBeenCalledTimes(1);

    store.setDraftText(first, "First draft");
    const original = store.getDraft(first);
    store.setExplicitTarget({ conversationId: second }, "command");
    store.setDraftText(second, "Second draft");
    expect(store.getDraft(first)).toBe(original);
    store.setExplicitTarget({ conversationId: first }, "user-select");
    expect(store.getActiveTarget()).toEqual({ conversationId: first });
    expect(store.getDraft(first)?.text).toBe("First draft");
    expect(store.getDraft(second)?.text).toBe("Second draft");

    unsubscribe();
    listener.mockClear();
    store.setExplicitTarget(null, "command");
    expect(listener).not.toHaveBeenCalled();
  });

  it("debounces edits and reloads a detached, immutable rich document and references", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    try {
      const storage = memoryStorage();
      const store = createInteractionTargetStore({ storage, persistDebounceMs: 100 });
      const textNode = { type: "text", text: "Research", marks: [{ type: "bold" }] };
      const document = { type: "doc", content: [{ type: "paragraph", content: [textNode] }] };
      store.setDraftText(first, "Research", document);
      vi.advanceTimersByTime(70);
      store.addDraftAttachment(first, attachment);
      store.setDraftSelection(first, selection);
      const snapshot = store.getDraft(first);
      expect(snapshot?.revision).toBe(3);
      expect(snapshot?.updatedAtMs).toBe(71);
      expect(snapshot?.richDoc).toEqual(document);
      textNode.text = "outside mutation";
      expect(snapshot?.richDoc).not.toEqual(document);
      expect(Object.isFrozen(snapshot?.attachments[0])).toBe(true);

      vi.advanceTimersByTime(99);
      expect(storage.setItem).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(storage.setItem).toHaveBeenCalledTimes(1);
      expect(createInteractionTargetStore({ storage }).getDraft(first)).toEqual(snapshot);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prunes whitespace drafts after their last reference is removed", () => {
    const storage = memoryStorage();
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    store.setDraftText(first, " \n ");
    expect(store.getDraft(first)).toBeUndefined();
    store.addDraftAttachment(first, attachment);
    expect(store.getDraft(first)?.attachments).toEqual([attachment]);
    store.setDraftSelection(first, selection);
    store.removeDraftAttachment(first, attachment.id);
    expect(store.getDraft(first)?.selection).toEqual(selection);
    store.setDraftSelection(first, null);
    expect(store.getDraft(first)).toBeUndefined();
    expect(storage.getItem(storageKey(first))).toBeNull();
  });

  it("round-trips recipient-only and text drafts with ordered, unique Bot IDs", () => {
    const storage = memoryStorage();
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    const beta = BotId.make("bot-beta");
    const alpha = BotId.make("bot-alpha");
    store.setDraftRoomRecipientBotIds(second, [beta, alpha, beta]);
    expect(createInteractionTargetStore({ storage }).getDraft(second)).toMatchObject({
      text: "",
      roomRecipientBotIds: [beta, alpha],
    });

    store.setDraftText(second, "Read the notes");
    const reloaded = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    expect(reloaded.getDraft(second)).toMatchObject({
      text: "Read the notes",
      roomRecipientBotIds: [beta, alpha],
    });
    reloaded.setDraftText(second, " ");
    expect(reloaded.getDraft(second)?.roomRecipientBotIds).toEqual([beta, alpha]);
    reloaded.setDraftRoomRecipientBotIds(second, []);
    expect(reloaded.getDraft(second)).toBeUndefined();
    expect(storage.getItem(storageKey(second))).toBeNull();
  });

  it("retains valid stored recipients and marks a mixed selection invalid until reselection", () => {
    const beta = BotId.make("bot-beta");
    const raw = JSON.stringify({
      version: 1,
      conversationId: second,
      text: "Keep this draft",
      attachments: [],
      roomRecipientBotIds: [null, beta, 7, {}, "", beta],
      updatedAtMs: 1,
      revision: 1,
    });
    const storage = memoryStorage([[storageKey(second), raw]]);
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    expect(store.getDraft(second)).toMatchObject({
      text: "Keep this draft",
      roomRecipientBotIds: [beta],
      roomRecipientSelectionInvalid: true,
    });
    store.setDraftText(second, "Updated draft");
    expect(createInteractionTargetStore({ storage }).getDraft(second)).toMatchObject({
      text: "Updated draft",
      roomRecipientBotIds: [beta],
      roomRecipientSelectionInvalid: true,
    });
    store.setDraftRoomRecipientBotIds(second, [beta]);
    const reloaded = createInteractionTargetStore({ storage }).getDraft(second);
    expect(reloaded?.roomRecipientBotIds).toEqual([beta]);
    expect(reloaded).not.toHaveProperty("roomRecipientSelectionInvalid");
  });

  it("keeps an invalid recipient-only draft until the user clears the selection", () => {
    const storage = memoryStorage([
      [
        storageKey(second),
        JSON.stringify({
          version: 1,
          conversationId: second,
          text: "",
          attachments: [],
          roomRecipientBotIds: [null],
          updatedAtMs: 1,
          revision: 1,
        }),
      ],
    ]);
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    store.setDraftText(second, " ");
    expect(createInteractionTargetStore({ storage }).getDraft(second)).toMatchObject({
      roomRecipientSelectionInvalid: true,
    });
    store.setDraftRoomRecipientBotIds(second, []);
    expect(store.getDraft(second)).toBeUndefined();
    expect(storage.getItem(storageKey(second))).toBeNull();
  });

  it("keeps edits made while a submitted snapshot is awaiting its receipt", () => {
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(first, "Submit this");
    const submitted = store.getDraft(first)!;
    store.setDraftText(first, "Write another message");
    store.clearDraft(first, submitted);
    expect(store.getDraft(first)?.text).toBe("Write another message");
    store.clearDraft(first, store.getDraft(first)!);
    expect(store.getDraft(first)).toBeUndefined();
  });

  it.each(["model", "projectId", "cwd", "threadId", "queue", "dataBase64"])(
    "rejects extra %s fields in persisted drafts and attachments and during attachment edits",
    (field) => {
      const extra = { [field]: "unexpected" };
      const editable = createInteractionTargetStore({ storage: null });
      expect(() => editable.addDraftAttachment(first, { ...attachment, ...extra })).toThrow();
      const valid = {
        version: 1,
        conversationId: first,
        text: "Input",
        attachments: [],
        updatedAtMs: 1,
        revision: 1,
      };
      for (const draft of [
        { ...valid, ...extra },
        { ...valid, attachments: [{ ...attachment, ...extra }] },
      ]) {
        const raw = JSON.stringify(draft);
        const storage = memoryStorage([[storageKey(first), raw]]);
        const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
        expect(store.getDraft(first)).toBeUndefined();
        store.addDraftAttachment(first, { ...attachment, ...extra });
        store.flushPersistence();
        expect(storage.getItem(storageKey(first))).toBe(raw);
        expect(storage.setItem).not.toHaveBeenCalled();
      }
    },
  );

  it("rejects invalid targets, selections and rich document payloads before changing state", () => {
    const store = createInteractionTargetStore({ storage: null });
    const ambiguousTarget = { conversationId: first, threadId: "untrusted" };
    expect(() => store.setExplicitTarget(ambiguousTarget, "user-select")).toThrow();
    expect(store.getActiveTarget()).toBeNull();

    store.setDraftText(first, "Existing draft");
    const original = store.getDraft(first);
    const resource = { ...selection.resource, cwd: "/tmp" };
    expect(() => store.setDraftSelection(first, { ...selection, resource })).toThrow();
    expect(() =>
      store.setDraftSelection(first, { ...selection, range: { startLine: 9, endLine: 2 } }),
    ).toThrow();

    const cyclic: { type: "doc"; content: unknown[] } = { type: "doc", content: [] };
    cyclic.content.push(cyclic);
    for (const invalidDoc of [
      { type: "doc", projectId: "untrusted" },
      { type: "doc", content: [{ type: "paragraph", queue: [] }] },
      ...[
        { botId: "", label: "Bot" },
        { label: "Bot" },
        { botId: "assistant" },
        { botId: "assistant", label: "Bot", cwd: "/tmp" },
      ].map((attrs) => ({ type: "doc", content: [{ type: "composer-bot-mention", attrs }] })),
      { type: "doc", content: [{ type: "composer-model" }] },
      { type: "doc", content: [{ type: "image", attrs: { src: "data:image/png;base64,YQ==" } }] },
      { type: "doc", attrs: { file: new Uint8Array([1]) } },
      cyclic,
    ]) {
      expect(() => store.setDraftText(first, "Invalid", invalidDoc)).toThrow();
      expect(store.getDraft(first)).toBe(original);
    }
  });

  it("preserves a corrupt record and valid drafts across unrelated writes until explicitly reset", () => {
    const corrupt = ConversationId.make("corrupt-draft");
    const raw = "{not JSON";
    const storage = memoryStorage([[storageKey(corrupt), raw]]);
    const original = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    original.setDraftText(second, "Valid draft");
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    expect(store.getDraft(corrupt)).toBeUndefined();
    store.setDraftText(first, "Unrelated edit");
    store.setDraftText(corrupt, "Unconfirmed replacement");
    expect(store.getDraft(corrupt)).toBeUndefined();
    const reloaded = createInteractionTargetStore({ storage });
    expect(reloaded.getDraft(second)?.text).toBe("Valid draft");
    expect(reloaded.getDraft(first)?.text).toBe("Unrelated edit");
    expect(storage.getItem(storageKey(corrupt))).toBe(raw);

    store.clearDraft(corrupt);
    expect(storage.getItem(storageKey(corrupt))).toBeNull();
    store.setDraftText(corrupt, "Recovered draft");
    expect(reloaded.getDraft(corrupt)?.text).toBe("Recovered draft");
  });

  it("persists two independently debounced conversations without losing either snapshot", () => {
    const storage = memoryStorage();
    const one = createInteractionTargetStore({ storage });
    const two = createInteractionTargetStore({ storage });
    one.setDraftText(first, "First draft");
    two.setDraftText(second, "Second draft");
    one.flushPersistence();
    two.flushPersistence();
    const reloaded = createInteractionTargetStore({ storage });
    expect(reloaded.getDraft(first)?.text).toBe("First draft");
    expect(reloaded.getDraft(second)?.text).toBe("Second draft");
  });

  it.each([0, 150])(
    "preserves another tab's edit before its storage event (debounce %d)",
    (persistDebounceMs) => {
      const storage = memoryStorage();
      const sender = createInteractionTargetStore({ storage, persistDebounceMs });
      const otherTab = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
      sender.setDraftText(first, "Submitted draft");
      const submitted = sender.getDraft(first)!;
      otherTab.setDraftText(first, "Newer edit");

      sender.clearDraft(first, submitted);
      sender.flushPersistence();
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(createInteractionTargetStore({ storage }).getDraft(first)?.text).toBe("Newer edit");
      expect(sender.getDraft(first)?.text).toBe("Newer edit");
    },
  );

  it("keeps a draft available and retries persistence when storage is writable again", () => {
    const storage = memoryStorage();
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("Quota exceeded");
    });
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    store.setDraftText(first, "Recoverable text");
    expect(store.getDraft(first)?.text).toBe("Recoverable text");
    expect(storage.getItem(storageKey(first))).toBeNull();
    store.flushPersistence();
    expect(createInteractionTargetStore({ storage }).getDraft(first)?.text).toBe(
      "Recoverable text",
    );
  });
});

it("isolates pending edits, selections, attachments and reloads by host and confirmed subject", () => {
  const storage = memoryStorage([[storageKey(first), "unassigned"]]);
  const read = vi.spyOn(storage, "getItem");
  const store = createInteractionTargetStore({ storage, session: "unknown" });
  const owner = {
    environmentId: EnvironmentId.make("host"),
    localSubjectId: "owner",
    canSend: true,
  };
  store.setDraftText(first, "unverified");
  expect(store.getDraft(first)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  store.setSession(owner);
  expect(store.getDraft(first)).toBeUndefined();
  store.setExplicitTarget({ conversationId: first }, "user-select");
  store.setDraftText(first, "original");
  store.setDraftSelection(first, selection);
  store.addDraftAttachment(first, { ...attachment, previewLabel: "selection" });
  store.setDraftText(second, "another target");
  const original = store.getDraft(first);
  store.setSession("unknown");
  store.clearDraft(first);
  expect(store.getDraft(first)).toBeUndefined();
  expect(store.canSend(owner.environmentId)).toBe(false);
  store.setSession({ ...owner, localSubjectId: "other" });
  expect(store.getDraft(first)).toBeUndefined();
  expect(store.getActiveTarget()).toBeNull();
  store.setExplicitTarget({ conversationId: second }, "user-select");
  store.setDraftText(first, "different owner");
  store.setSession({ ...owner, environmentId: EnvironmentId.make("another-host") });
  expect(store.getDraft(first)).toBeUndefined();
  expect(store.canSend(owner.environmentId)).toBe(false);
  store.setSession("unauthenticated");
  expect(store.getDraft(first)).toBeUndefined();
  store.setSession(owner);
  expect(store.getActiveTarget()?.conversationId).toBe(first);
  expect(store.getDraft(first)).toBe(original);
  expect(store.getDraft(second)?.text).toBe("another target");
  const reopened = createInteractionTargetStore({ storage, session: owner });
  expect(reopened.getDraft(first)).toEqual(original);
  expect(storage.getItem(storageKey(first))).toBe("unassigned");
});

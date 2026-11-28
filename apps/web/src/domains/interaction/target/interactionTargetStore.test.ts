import { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "./interactionTargetStore";
import type { DraftAttachmentRef, SelectionReference } from "./interactionTargetTypes";

const storageKey = "exodus:interaction-drafts:v1";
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

function memoryStorage(initial?: string) {
  const values = new Map(initial === undefined ? [] : [[storageKey, initial]]);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => values.set(key, value)),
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
    expect(JSON.parse(storage.getItem(storageKey)!)).toEqual({ version: 1, drafts: [] });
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
      const valid = {
        version: 1,
        conversationId: first,
        text: "Input",
        attachments: [],
        updatedAtMs: 1,
      };
      for (const draft of [
        { ...valid, ...extra },
        { ...valid, attachments: [{ ...attachment, ...extra }] },
      ]) {
        const raw = JSON.stringify({ version: 1, drafts: [draft] });
        const storage = memoryStorage(raw);
        const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
        expect(store.getDraft(first)).toBeUndefined();
        expect(() => store.addDraftAttachment(first, { ...attachment, ...extra })).toThrow();
        store.flushPersistence();
        expect(storage.getItem(storageKey)).toBe(raw);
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
      { type: "doc", content: [{ type: "botMention", attrs: { model: "untrusted" } }] },
      { type: "doc", content: [{ type: "composer-model" }] },
      { type: "doc", content: [{ type: "image", attrs: { src: "data:image/png;base64,YQ==" } }] },
      { type: "doc", attrs: { file: new Uint8Array([1]) } },
      cyclic,
    ]) {
      expect(() => store.setDraftText(first, "Invalid", invalidDoc)).toThrow();
      expect(store.getDraft(first)).toBe(original);
    }
  });

  it.each(["edit", "clear"] as const)(
    "preserves unreadable storage until an explicit %s",
    (action) => {
      const raw = "{not JSON";
      const storage = memoryStorage(raw);
      const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
      expect(store.getDraft(first)).toBeUndefined();
      store.setExplicitTarget({ conversationId: first }, "composer-focus");
      store.flushPersistence();
      expect(storage.getItem(storageKey)).toBe(raw);
      expect(storage.setItem).not.toHaveBeenCalled();

      if (action === "edit") store.setDraftText(first, "Start over");
      else store.clearDraft(first);
      expect(storage.setItem).toHaveBeenCalledTimes(1);
      expect(createInteractionTargetStore({ storage }).getDraft(first)).toEqual(
        store.getDraft(first),
      );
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
    expect(storage.getItem(storageKey)).toBeNull();
    store.flushPersistence();
    expect(createInteractionTargetStore({ storage }).getDraft(first)?.text).toBe(
      "Recoverable text",
    );
  });
});

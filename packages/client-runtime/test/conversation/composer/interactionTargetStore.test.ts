import { makeMainSendEnvelope } from "@exodus/client-runtime/conversation";
import {
  createInteractionTargetStore,
  executeComposerSubmission,
  getComposerSendScope,
  retryComposerSend,
  type KeyValueStoragePort,
} from "@exodus/client-runtime/conversation/composer";
import type { CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BotId,
  ConversationId,
  EnvironmentId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it, vi } from "vite-plus/test";

function createTestStoragePort() {
  const map = new Map<string, string>();
  const subscribers = new Set<(key: string | null) => void>();
  const port: KeyValueStoragePort = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    subscribe: (listener) => {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
  };
  return {
    port,
    map,
    emitExternalWrite: (key: string, value: string | null) => {
      if (value === null) map.delete(key);
      else map.set(key, value);
      for (const subscriber of subscribers) subscriber(key);
    },
    subscriberCount: () => subscribers.size,
  };
}

const envId = EnvironmentId.make("env-1");
const convA = ConversationId.make("conv-a");
const convB = ConversationId.make("conv-b");
const botId = BotId.make("bot-1");

function makeEnvelope(requestId: RequestId, text: string) {
  return makeMainSendEnvelope({
    requestId,
    botId,
    text,
  });
}

describe("client-runtime InteractionTargetStore & composerSubmission", () => {
  it("retains the original Main pointer and explicit null across edits and reloads", () => {
    const { port } = createTestStoragePort();
    const store = createInteractionTargetStore({ storage: port });
    store.setDraftText(convA, "A", undefined, 5);
    const old = store.getDraft(convA);
    store.setDraftText(convA, "A revised", undefined, 6);
    store.setMainDraftTarget(convA, old, { expectedVersion: 6, matterId: "B" });
    expect(store.getDraft(convA)?.mainTarget).toEqual({ expectedVersion: 5 });
    store.setMainDraftTarget(convA, store.getDraft(convA), { expectedVersion: 6, matterId: null });
    const reopened = createInteractionTargetStore({ storage: port });
    expect(reopened.getDraft(convA)).toMatchObject({
      text: "A revised",
      mainTarget: { expectedVersion: 6, matterId: null },
    });
    reopened.setMainDraftTarget(convB, undefined, { expectedVersion: null, matterId: "B" });
    reopened.setDraftText(convB, "First message", undefined, 7);
    expect(reopened.getDraft(convB)?.mainTarget).toEqual({ expectedVersion: null, matterId: "B" });
  });

  it("isolates target, session, draft, and send-state listener channels without cross-talk", () => {
    const store = createInteractionTargetStore({ storage: null });
    const onAny = vi.fn();
    const onTarget = vi.fn();
    const onSession = vi.fn();
    const onDraftA = vi.fn();
    const onDraftB = vi.fn();
    const scopeA = getComposerSendScope(envId, convA);
    const onSendA = vi.fn();

    const unsubs = [
      store.subscribe(onAny),
      store.subscribeTarget(onTarget),
      store.subscribeSession(onSession),
      store.subscribeDraft(convA, onDraftA),
      store.subscribeDraft(convB, onDraftB),
      store.subscribeSendState(scopeA, onSendA),
    ];

    try {
      store.setExplicitTarget({ conversationId: convA }, "user-select");
      expect(onTarget).toHaveBeenCalledTimes(1);
      expect(onAny).toHaveBeenCalledTimes(1);
      expect(onSession).not.toHaveBeenCalled();
      expect(onDraftA).not.toHaveBeenCalled();
      expect(onDraftB).not.toHaveBeenCalled();
      expect(onSendA).not.toHaveBeenCalled();

      store.setDraftText(convA, "hello A");
      expect(onDraftA).toHaveBeenCalledTimes(1);
      expect(onDraftB).not.toHaveBeenCalled();
      expect(onTarget).toHaveBeenCalledTimes(1);
      expect(onSession).not.toHaveBeenCalled();
      expect(onSendA).not.toHaveBeenCalled();

      store.setDraftText(convB, "hello B");
      expect(onDraftB).toHaveBeenCalledTimes(1);
      expect(onDraftA).toHaveBeenCalledTimes(1);

      store.setComposerSendState(scopeA, {
        phase: "error",
        requestId: RequestId.make("req-err"),
        reason: "denied",
      });
      expect(onSendA).toHaveBeenCalledTimes(1);
      expect(onDraftA).toHaveBeenCalledTimes(1);
      expect(onTarget).toHaveBeenCalledTimes(1);

      store.setSession({ environmentId: envId, localSubjectId: "user-1", canSend: true });
      expect(onSession).toHaveBeenCalledTimes(1);
      expect(onTarget).toHaveBeenCalledTimes(2);
      expect(onDraftA).toHaveBeenCalledTimes(2);
      expect(onDraftB).toHaveBeenCalledTimes(2);
      expect(onSendA).toHaveBeenCalledTimes(2);
    } finally {
      for (const unsub of unsubs) unsub();
    }
  });

  it("propagates external KeyValueStoragePort updates and unsubscribes when last listener leaves", () => {
    const { port, emitExternalWrite, subscriberCount } = createTestStoragePort();
    const store = createInteractionTargetStore({ storage: port, persistDebounceMs: 0 });
    expect(subscriberCount()).toBe(0);

    const onDraftA = vi.fn();
    const unsub = store.subscribeDraft(convA, onDraftA);
    expect(subscriberCount()).toBe(1);

    const raw = JSON.stringify({
      version: 1,
      conversationId: convA,
      text: "synced from another tab",
      attachments: [],
      updatedAtMs: 100,
      revision: 1,
    });
    emitExternalWrite(`exodus:interaction-draft:v1:${convA}`, raw);
    expect(onDraftA).toHaveBeenCalledTimes(1);
    expect(store.getDraft(convA)?.text).toBe("synced from another tab");

    unsub();
    expect(subscriberCount()).toBe(0);
  });

  it("freezes submission, recovers unknown_outcome with same requestId, and clears draft only on receipt acceptance", async () => {
    const { port } = createTestStoragePort();
    const session = { environmentId: envId, localSubjectId: "user-1", canSend: true } as const;
    const store = createInteractionTargetStore({ storage: port, session, persistDebounceMs: 0 });
    store.setDraftText(convA, "persist me");

    const requestId = RequestId.make("req-1");
    const envelope = makeEnvelope(requestId, "persist me");
    const scope = getComposerSendScope(envId, convA);

    const result = await executeComposerSubmission({
      store,
      environmentId: envId,
      conversationId: convA,
      requestId,
      activeRunPresent: false,
      pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
      steered: false,
      buildEnvelope: () => ({
        kind: "ready",
        envelope,
        heldQueueDisposition: undefined,
        scopeKey: scope,
      }),
      dispatchEnvelope: async () => {
        throw new Error("network dropped");
      },
    });

    expect(result).toEqual({
      status: "dispatched",
      classification: { kind: "unknown", accepted: false, requestId },
    });
    expect(store.getComposerSendState(scope)?.phase).toBe("unknown");
    expect(store.getDraft(convA)?.text).toBe("persist me");

    // Rehydrate a fresh store over the same KeyValueStoragePort (simulating reload)
    const reloaded = createInteractionTargetStore({ storage: port, session, persistDebounceMs: 0 });
    const restored = reloaded.getComposerSendState(scope);
    expect(restored?.phase).toBe("unknown");
    if (restored?.phase !== "unknown") throw new Error("expected unknown phase");
    expect(restored.requestId).toBe(requestId);

    const acceptedReceipt: CommandReceipt = {
      receiptId: "rcpt-1" as CommandReceipt["receiptId"],
      requestId,
      command: "main.send",
      outcome: {
        kind: "success",
        value: {
          messageId: "msg-1",
          steeredTargetRunId: null,
        } as never,
      },
      createdAt: "2026-01-01T00:00:00.000Z" as CommandReceipt["createdAt"],
    };

    const unrelated = await retryComposerSend(reloaded, scope, async () => ({
      ...acceptedReceipt,
      requestId: RequestId.make("other-request"),
    }));
    expect(unrelated?.kind).toBe("unknown");
    expect(reloaded.getDraft(convA)?.text).toBe("persist me");
    const retried = await retryComposerSend(reloaded, scope, async (dispatched) => {
      expect(dispatched.requestId).toBe(requestId);
      return acceptedReceipt;
    });
    expect(retried).toEqual({ kind: "accepted_running", accepted: true, messageId: "msg-1" });
    expect(reloaded.getAcceptedHandoffs(scope)).toEqual([
      { requestId, messageId: "msg-1", text: "persist me", attachments: [] },
    ]);
    const secondRequest = RequestId.make("req-2");
    reloaded.setDraftText(convA, "persist me");
    const second = await executeComposerSubmission({
      store: reloaded,
      environmentId: envId,
      conversationId: convA,
      requestId: secondRequest,
      activeRunPresent: false,
      pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
      steered: false,
      buildEnvelope: () => ({
        kind: "ready",
        envelope: makeEnvelope(secondRequest, "persist me"),
        heldQueueDisposition: undefined,
        scopeKey: scope,
      }),
      dispatchEnvelope: async () => ({
        ...acceptedReceipt,
        requestId: secondRequest,
        outcome: {
          kind: "success",
          value: { messageId: "msg-2", steeredTargetRunId: null } as never,
        },
      }),
    });
    expect(second.status).toBe("dispatched");
    expect(reloaded.getAcceptedHandoffs(scope).map(({ messageId }) => messageId)).toEqual([
      "msg-1",
      "msg-2",
    ]);
    expect(reloaded.getAcceptedHandoffs(getComposerSendScope(envId, convB))).toEqual([]);
    reloaded.reconcileAcceptedHandoffs(scope, new Set(["unrelated"]));
    expect(reloaded.getAcceptedHandoffs(scope)).toHaveLength(2);
    reloaded.reconcileAcceptedHandoffs(scope, new Set(["msg-1"]));
    expect(reloaded.getAcceptedHandoffs(scope).map(({ messageId }) => messageId)).toEqual([
      "msg-2",
    ]);
    reloaded.reconcileAcceptedHandoffs(scope, new Set(["msg-2"]));
    expect(reloaded.getAcceptedHandoffs(scope)).toEqual([]);

    expect(reloaded.getComposerSendState(scope)).toEqual({
      phase: "accepted_running",
      requestId: secondRequest,
    });
    expect(reloaded.getDraft(convA)).toBeUndefined();
  });
});

it("persists Room recording intent even before typing and refuses a delivery fallback", async () => {
  const { port } = createTestStoragePort();
  const store = createInteractionTargetStore({ storage: port });
  store.setDraftRoomRecordOnly(convA, true);
  const restored = createInteractionTargetStore({ storage: port });
  expect(restored.getDraft(convA)?.recordOnly).toBe(true);
  expect(restored.getDraft(convB)).toBeUndefined();
  restored.setDraftText(convA, "private note");
  const requestId = RequestId.make("room-note");
  const dispatchEnvelope = vi.fn();
  const result = await executeComposerSubmission({
    store: restored,
    conversationId: convA,
    requestId,
    dispatchEnvelope,
    activeRunPresent: false,
    steered: false,
    pausedQueue: { isPaused: false, pauseVersion: 1, heldCount: 0 },
    buildEnvelope: () => ({
      kind: "ready",
      scopeKey: "room",
      heldQueueDisposition: undefined,
      envelope: makeEnvelope(requestId, "private note"),
    }),
  });
  expect(result.status).toBe("blocked");
  expect(dispatchEnvelope).not.toHaveBeenCalled();
  expect(restored.getDraft(convA)?.recordOnly).toBe(true);
  restored.setDraftText(convA, "");
  restored.setDraftRoomRecordOnly(convA, false);
  expect(restored.getDraft(convA)).toBeUndefined();
});

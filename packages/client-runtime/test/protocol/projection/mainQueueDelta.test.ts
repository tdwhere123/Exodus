import { describe, expect, it } from "vite-plus/test";
import { ThreadId } from "@exodus/contracts/protocol/identity";
import {
  applyDomainProjectionStreamItem,
  currentBindingKey,
  emptyDomainProjectionState,
  foldDomainProjectionStream,
} from "../../../src/protocol/projection/projectionReducer.ts";
import { selectThreadQueueRuns } from "../../../src/protocol/projection/projection.ts";
import {
  binding,
  bot,
  conversation,
  currentBinding,
  cursor,
  decodeBinding,
  decodeItem,
  timestamp,
} from "./projectionStream.testkit.ts";

const at = "2025-03-04T00:00:01.000Z";
const first = binding(1);
const second = decodeBinding({
  ...binding(1),
  bindingId: "binding-2",
  threadId: "thread-2",
  generation: 2,
});
const peer = decodeBinding({
  ...binding(1),
  bindingId: "binding-peer",
  threadId: "thread-peer",
  conversationId: "conversation-peer",
  botId: "bot-peer",
});
const peerConversation = {
  ...conversation(1),
  conversationId: "conversation-peer",
  botId: "bot-peer",
};
const peerPointer = {
  ...currentBinding(1),
  bindingId: peer.bindingId,
  scope: { kind: "conversation", conversationId: "conversation-peer" },
};
const run = (id: string, version: number, status = "queued") => ({
  version,
  run: {
    id: `run:${id}`,
    threadId: id,
    ordinal: 1,
    providerThreadId: null,
    userMessageId: `message:${id}`,
    activeAttemptId: null,
    status,
    requestedAt: timestamp,
    startedAt: null,
    outputSchema: true,
  },
});

const initial = (
  bindings = [first, second, peer],
  currentBindings: readonly unknown[] = [currentBinding(1), peerPointer],
) =>
  decodeItem({
    kind: "snapshot",
    page: 0,
    last: true,
    snapshot: {
      cursor: cursor(4),
      bots: [bot(1), bot(1, "bot-peer")],
      conversations: [conversation(1), peerConversation],
      grants: [],
      bindings,
      currentBindings,
      executionRuns: [run("thread-1", 4), run("thread-peer", 4)],
    },
  });

const swap = (
  options: { version?: number; runs?: ReturnType<typeof run>[]; target?: unknown } = {},
) =>
  decodeItem({
    kind: "main_queue_delta",
    binding: options.target ?? second,
    executionRuns: options.runs ?? [run("thread-2", 5)],
    delta: {
      cursor: cursor(5),
      event: {
        eventId: "main-swap",
        requestId: null,
        occurredAt: at,
        change: {
          kind: "upsert",
          entity: {
            entity: "current_binding",
            value: {
              ...currentBinding(options.version ?? 2, second.bindingId),
              updatedAt: at,
            },
          },
        },
      },
    },
  });

describe("Main queue replacement", () => {
  it("replaces the previous/target queues and pointer together while preserving unrelated tables and history", () => {
    const previous = foldDomainProjectionStream([initial()]);
    const item = swap();
    const next = applyDomainProjectionStreamItem(previous, item);
    expect(next.cursor).toEqual(cursor(5));
    expect(next.resync).toBeNull();
    expect(next.currentBindings[currentBindingKey(currentBinding(1).scope)]?.bindingId).toBe(
      second.bindingId,
    );
    expect(next.bindings[first.bindingId]).toEqual({ ...first, updatedAt: at });
    expect(next.bindings[peer.bindingId]).toBe(previous.bindings[peer.bindingId]);
    expect(next.workItems).toBe(previous.workItems);
    expect(next.roomMessages).toBe(previous.roomMessages);
    expect(selectThreadQueueRuns(next, ThreadId.make("thread-1"))).toBeNull();
    expect(selectThreadQueueRuns(next, second.threadId)?.map((entry) => entry.id)).toEqual([
      "run:thread-2",
    ]);
    expect(selectThreadQueueRuns(next, peer.threadId)?.map((entry) => entry.id)).toEqual([
      "run:thread-peer",
    ]);
    expect(applyDomainProjectionStreamItem(next, item)).toBe(next);
    expect(next.executionRuns["run:thread-1"]).toBeUndefined();
    const fresh = decodeItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: cursor(5),
        bots: [bot(1), bot(1, "bot-peer")],
        conversations: [conversation(1), peerConversation],
        grants: [],
        bindings: [{ ...first, updatedAt: at }, second, peer],
        currentBindings: [{ ...currentBinding(2, second.bindingId), updatedAt: at }, peerPointer],
        executionRuns: [run("thread-2", 5), run("thread-peer", 5)],
      },
    });
    const refreshed = applyDomainProjectionStreamItem(emptyDomainProjectionState, fresh);
    expect(next.bindings).toEqual(refreshed.bindings);
    expect(next.currentBindings).toEqual(refreshed.currentBindings);
    for (const thread of [first.threadId, second.threadId, peer.threadId]) {
      expect(selectThreadQueueRuns(next, thread)).toEqual(selectThreadQueueRuns(refreshed, thread));
    }
  });

  it("rejects incomplete identities, stale/non-contiguous pointer versions and invalid queue facts without accepting the cursor", () => {
    const valid = foldDomainProjectionStream([initial()]);
    const unavailable = foldDomainProjectionStream([initial([first, peer])]);
    const revoked = foldDomainProjectionStream([
      initial([
        { ...first, status: "invalidated", invalidationReason: "grant_revoked" },
        second,
        peer,
      ]),
    ]);
    for (const [state, item] of [
      [unavailable, swap()],
      [revoked, swap()],
      [valid, swap({ version: 4 })],
      [valid, swap({ runs: [run("thread-peer", 5)] })],
      [valid, swap({ runs: [run("thread-2", 4)] })],
      [valid, swap({ runs: [run("thread-2", 5, "completed")] })],
      [valid, swap({ runs: [run("thread-2", 5), run("thread-2", 5)] })],
      [valid, swap({ target: { ...second, version: 2 } })],
    ] as const) {
      const refused = applyDomainProjectionStreamItem(state, item);
      expect(refused.resync).toEqual({ reason: "gap" });
      expect(refused.cursor).toEqual(cursor(4));
      expect(refused.currentBindings).toBe(state.currentBindings);
      expect(refused.executionRuns).toEqual({});
    }
  });
});

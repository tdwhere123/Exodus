import {
  BindingId,
  BotId,
  ConversationId,
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  RunId,
  RuntimeRequestId,
  TurnItemId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { v2Now, v2Projection, v2ThreadId } from "../../../testkit/orchestrationV2TestFixtures.ts";
import { applyOrchestrationV2ProjectionEvent } from "../../../../src/execution/engine/projection/orchestrationV2Projection.ts";
import type { ThreadStructureVisibleTurnItem } from "../../../../src/execution/engine/projection/models.ts";
import {
  createEnvironmentThreadDetailAtoms,
  deriveWorkspaceMutationId,
  sameThreadStructure,
} from "../../../../src/execution/engine/runtime/threadDetail.ts";
import { mergeOlderHistoryIntoProjection } from "../../../../src/execution/engine/projection/thread/threadHistoryMerge.ts";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "../../../../src/execution/engine/projection/threadState.ts";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "../../../../src/protocol/projection/projectionReducer.ts";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";

const emptyDomainAtom = Atom.make(AsyncResult.success(emptyDomainProjectionState));

const later = DateTime.makeUnsafe("2026-06-20T00:00:01.000Z");

const assistant: OrchestrationV2TurnItem = {
  id: TurnItemId.make("item-assistant"),
  threadId: v2ThreadId,
  runId: RunId.make("run-1"),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running",
  title: null,
  startedAt: v2Now,
  completedAt: null,
  updatedAt: v2Now,
  type: "assistant_message",
  messageId: MessageId.make("message-assistant"),
  text: "Hel",
  streaming: true,
};

const assistantMessage: OrchestrationV2ConversationMessage = {
  createdBy: "agent",
  creationSource: "provider",
  id: MessageId.make("message-assistant"),
  threadId: v2ThreadId,
  runId: RunId.make("run-1"),
  nodeId: null,
  role: "assistant",
  text: "Hel",
  attachments: [],
  streaming: true,
  createdAt: v2Now,
  updatedAt: v2Now,
};

function withItem(
  item: OrchestrationV2TurnItem,
  updatedAt = v2Now,
  message: OrchestrationV2ConversationMessage = assistantMessage,
) {
  return {
    ...v2Projection,
    messages: [message],
    turnItems: [item],
    visibleTurnItems: [
      {
        position: 0,
        visibility: "local" as const,
        sourceThreadId: v2ThreadId,
        sourceItemId: item.id,
        item,
      },
    ],
    updatedAt,
  };
}

describe("sameThreadStructure", () => {
  const before = withItem(assistant);

  it("holds through streamed text", () => {
    const next = withItem({ ...assistant, text: "Hello", updatedAt: later }, later, {
      ...assistantMessage,
      text: "Hello",
      updatedAt: later,
    });
    expect(sameThreadStructure(before, next)).toBe(true);
  });

  it("sees the item finish streaming", () => {
    const next = withItem({ ...assistant, text: "Hello", streaming: false, status: "completed" });
    expect(sameThreadStructure(before, next)).toBe(false);
    const message = { ...assistantMessage, text: "Hello", streaming: false };
    expect(sameThreadStructure(before, withItem(assistant, v2Now, message))).toBe(false);
  });

  it("sees a new item", () => {
    const next = { ...before, turnItems: [assistant, { ...assistant, id: TurnItemId.make("b") }] };
    expect(sameThreadStructure(before, next)).toBe(false);
  });

  it("sees other fields change on a streaming item", () => {
    const next = withItem({ ...assistant, text: "Hello", title: "Answer" });
    expect(sameThreadStructure(before, next)).toBe(false);
  });

  it("holds through a visit mark", () => {
    const thread = { ...before.thread, lastVisitedAt: later, updatedAt: later };
    expect(sameThreadStructure(before, { ...before, thread })).toBe(true);
  });

  it("sees other thread changes", () => {
    const thread = { ...before.thread, title: "Renamed" };
    expect(sameThreadStructure(before, { ...before, thread })).toBe(false);
  });

  it("sees changes outside the turn items", () => {
    expect(sameThreadStructure(before, { ...before, runs: [] })).toBe(false);
  });
});

it("only exposes approvals from live detail and clears them after replayed resolution", () => {
  const request = {
    id: RuntimeRequestId.make("approval"),
    nodeId: NodeId.make("node"),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: { type: "not_resumable", reason: "disconnected" },
    createdAt: v2Now,
    resolvedAt: null,
  } as const;
  const projection: OrchestrationV2ThreadProjection = {
    ...v2Projection,
    runtimeRequests: [request],
  };
  const state = Atom.make(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(projection),
    }),
  );
  const details = createEnvironmentThreadDetailAtoms(
    () => state,
    () => emptyDomainAtom,
  );
  const pending = details.pendingRequestsAtom({
    environmentId: EnvironmentId.make("env"),
    threadId: v2ThreadId,
  });
  const registry = AtomRegistry.make();
  registry.mount(pending);
  const publish = (status: "cached" | "live" | "synchronizing", data = projection) =>
    registry.set(
      state,
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, status, data: Option.some(data) }),
    );
  publish("cached");
  expect(registry.get(pending)).toBeNull();
  publish("live");
  expect(registry.get(pending)?.approvals[0]?.requestId).toBe(request.id);
  publish("synchronizing");
  expect(registry.get(pending)).toBeNull();
  publish("live", {
    ...projection,
    runtimeRequests: [{ ...request, status: "resolved", resolvedAt: later }],
  });
  expect(registry.get(pending)?.approvals).toEqual([]);
  registry.dispose();
});

describe("lastVisitedAtAtom", () => {
  it("follows a visit mark the quiet thread holds through", () => {
    const projection = withItem(assistant);
    const state = Atom.make(
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.some(projection) }),
    );
    const details = createEnvironmentThreadDetailAtoms(
      () => state,
      () => emptyDomainAtom,
    );
    const ref = { environmentId: EnvironmentId.make("env"), threadId: v2ThreadId };
    const registry = AtomRegistry.make();
    const unmountQuiet = registry.mount(details.quietThreadAtom(ref));
    const unmountVisit = registry.mount(details.lastVisitedAtAtom(ref));
    const quietBefore = registry.get(details.quietThreadAtom(ref));

    const visited = { ...projection, thread: { ...projection.thread, lastVisitedAt: later } };
    registry.set(
      state,
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.some(visited) }),
    );

    expect(registry.get(details.quietThreadAtom(ref))).toBe(quietBefore);
    expect(registry.get(details.lastVisitedAtAtom(ref))).toBe(later);
    unmountQuiet();
    unmountVisit();
    registry.dispose();
  });
});

describe("quietThreadAtom", () => {
  const ref = { environmentId: EnvironmentId.make("environment-1"), threadId: v2ThreadId };

  function setup(initial: OrchestrationV2ThreadProjection) {
    const stateAtom = Atom.make(
      AsyncResult.success({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.some(initial) }),
    );
    const quietAtom = createEnvironmentThreadDetailAtoms(
      () => stateAtom,
      () => emptyDomainAtom,
    ).quietThreadAtom(ref);
    const registry = AtomRegistry.make();
    registry.mount(quietAtom);
    return {
      read: () => registry.get(quietAtom),
      [Symbol.dispose]: () => registry.dispose(),
      push: (projection: OrchestrationV2ThreadProjection | null) =>
        registry.set(
          stateAtom,
          AsyncResult.success({
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            data: Option.fromNullishOr(projection),
          }),
        ),
    };
  }

  it("keeps the same value through streamed text", () => {
    const thread = setup(withItem(assistant));
    const first = thread.read();
    thread.push(withItem({ ...assistant, text: "Hello", updatedAt: later }, later));
    thread.push(withItem({ ...assistant, text: "Hello there", updatedAt: later }, later));
    expect(thread.read()).toBe(first);
  });

  it("passes a structure change on", () => {
    const thread = setup(withItem(assistant));
    const first = thread.read();
    thread.push(withItem({ ...assistant, text: "Hello", updatedAt: later }, later));
    thread.push(withItem({ ...assistant, text: "Hello", status: "completed", streaming: false }));
    const next = thread.read();
    expect(next).not.toBe(first);
    expect(next?.projection.turnItems[0]).toMatchObject({ status: "completed", streaming: false });
  });

  it("discards structure held before the thread resets", () => {
    const initial = withItem(assistant);
    using thread = setup(initial);
    const first = thread.read();
    thread.push(replaceItem(initial, { ...assistant, text: "Hello" }));
    expect(thread.read()).toBe(first);
    thread.push(null);
    expect(thread.read()).toBeNull();
    const reset = withItem({ ...assistant, title: "Restored", text: "New snapshot" });
    thread.push(reset);
    expect(thread.read()).not.toBe(first);
    expect(thread.read()?.projection.turnItems[0]).toMatchObject({ title: "Restored" });
    thread.push(replaceItem(reset, { ...assistant, title: "Restored", text: "More text" }));
    expect(thread.read()?.projection.turnItems[0]).toMatchObject({ title: "Restored" });
  });

  it("leaves out the fields that streaming moves", () => {
    const thread = setup(withItem(assistant));
    const projection = thread.read()?.projection;
    expect(projection).not.toHaveProperty("updatedAt");
    expect(projection?.thread).not.toHaveProperty("updatedAt");
    expect(projection?.thread).not.toHaveProperty("lastVisitedAt");
    expect(projection?.turnItems[0]).not.toHaveProperty("text");
    expect(projection?.turnItems[0]).not.toHaveProperty("updatedAt");
    expect(projection?.visibleTurnItems[0]?.item).not.toHaveProperty("text");
    expect(projection?.visibleTurnItems[0]?.item).toMatchObject({
      messageId: assistant.messageId,
      streaming: true,
    });
  });
});

describe("timelineVisibleTurnItemsAtom", () => {
  const ref = { environmentId: EnvironmentId.make("environment-1"), threadId: v2ThreadId };

  it("holds through streamed assistant text while the message reads its own text", () => {
    const stateAtom = Atom.make(
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some<OrchestrationV2ThreadProjection>(withItem(assistant)),
      }),
    );
    const details = createEnvironmentThreadDetailAtoms(
      () => stateAtom,
      () => emptyDomainAtom,
    );
    const timelineAtom = details.timelineVisibleTurnItemsAtom(ref);
    const textAtom = details.assistantMessageTextAtom(ref, assistant.id);
    const registry = AtomRegistry.make();
    registry.mount(timelineAtom);
    registry.mount(textAtom);
    const push = (item: OrchestrationV2TurnItem) =>
      registry.set(
        stateAtom,
        AsyncResult.success({
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          data: Option.some(withItem(item, later)),
        }),
      );
    const first = registry.get(timelineAtom);

    push({ ...assistant, text: "Hello", updatedAt: later });
    expect(registry.get(timelineAtom)).toBe(first);
    expect(registry.get(textAtom)).toBe("Hello");

    push({ ...assistant, text: "Hello", streaming: false, status: "completed" });
    expect(registry.get(timelineAtom)[0]?.item).toMatchObject({ text: "Hello", streaming: false });
    registry.dispose();
  });
});

it("only compares replaced entries in a streamed reducer delta", () => {
  const size = 100;
  let slotReads = 0;
  const countReads = <T>(items: ReadonlyArray<T>): ReadonlyArray<T> =>
    new Proxy(items, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) slotReads++;
        return Reflect.get(target, key, receiver);
      },
    });
  const items = Array.from({ length: size }, (_, index) => ({
    ...assistant,
    id: TurnItemId.make(`item-${index}`),
    ordinal: index,
  }));
  const before = {
    ...v2Projection,
    turnItems: countReads(items),
    visibleTurnItems: countReads(
      items.map((item, position) => ({
        item,
        position,
        visibility: "local" as const,
        sourceThreadId: v2ThreadId,
        sourceItemId: item.id,
      })),
    ),
  };
  const next = applyOrchestrationV2ProjectionEvent(before, {
    id: EventId.make("text-delta"),
    type: "turn-item.updated",
    threadId: v2ThreadId,
    occurredAt: later,
    payload: { ...items.at(-1)!, text: "Hello", updatedAt: later },
  });
  slotReads = 0;

  expect(sameThreadStructure(before, next!)).toBe(true);
  expect(slotReads).toBeLessThanOrEqual(2);
});

describe("derived thread state through a streamed message", () => {
  const ref = { environmentId: EnvironmentId.make("environment-1"), threadId: v2ThreadId };
  const runId = RunId.make("run-1");
  const streamed: OrchestrationV2ConversationMessage = {
    id: MessageId.make("message-assistant"),
    threadId: v2ThreadId,
    runId,
    nodeId: null,
    role: "assistant",
    text: "Hel",
    attachments: [],
    streaming: true,
    createdBy: "agent",
    creationSource: "provider",
    createdAt: v2Now,
    updatedAt: v2Now,
  };
  const queuedMessage: OrchestrationV2ConversationMessage = {
    ...streamed,
    id: MessageId.make("message-queued"),
    runId: RunId.make("run-2"),
    role: "user",
    text: "Then run the tests",
    streaming: false,
    createdBy: "user",
    creationSource: "mobile",
  };
  const queuedRun = {
    id: RunId.make("run-2"),
    threadId: v2ThreadId,
    ordinal: 2,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: queuedMessage.id,
    rootNodeId: null,
    activeAttemptId: null,
    status: "queued",
    requestedAt: v2Now,
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  } satisfies OrchestrationV2Run;
  const checkpoint = (ordinal: number): OrchestrationV2Checkpoint => ({
    id: CheckpointId.make(`checkpoint-${ordinal}`),
    threadId: v2ThreadId,
    scopeId: CheckpointScopeId.make("scope"),
    runId,
    nodeId: NodeId.make("node"),
    parentCheckpointId: null,
    ordinalWithinScope: ordinal,
    appRunOrdinal: ordinal,
    ref: CheckpointRef.make(`refs/t3/checkpoint-${ordinal}`),
    status: "ready",
    files: [],
    capturedAt: v2Now,
  });
  const initial: OrchestrationV2ThreadProjection = {
    ...v2Projection,
    runs: [queuedRun],
    messages: [streamed, queuedMessage],
    checkpoints: [checkpoint(1)],
  };

  function setup() {
    const stateAtom = Atom.make(
      AsyncResult.success({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        status: "live" as const,
        data: Option.some(initial),
      }),
    );
    const bindingId = BindingId.make("queue-binding");
    const conversationId = ConversationId.make("queue-conversation");
    const domain: DomainProjectionState = {
      ...emptyDomainProjectionState,
      cursor: ProjectionCursor.make({ streamId: "queue-stream", sequence: 1 }),
      bindings: {
        [bindingId]: {
          bindingId,
          conversationId,
          botId: BotId.make("queue-bot"),
          kind: "bot_main" as const,
          generation: 1,
          projectId: null,
          threadId: v2ThreadId,
          status: "valid" as const,
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: "2026-06-20T00:00:00.000Z",
          updatedAt: "2026-06-20T00:00:00.000Z",
        },
      },
      currentBindings: {
        current: {
          bindingId,
          scope: { kind: "conversation" as const, conversationId },
          version: EntityVersion.make(1),
          updatedAt: "2026-06-20T00:00:00.000Z",
        },
      },
      executionRuns: { [queuedRun.id]: { run: queuedRun, version: 1 } },
    };
    const domainAtom = Atom.make<AsyncResult.AsyncResult<DomainProjectionState>>(
      AsyncResult.success(domain),
    );
    const details = createEnvironmentThreadDetailAtoms(
      () => stateAtom,
      () => domainAtom,
    );
    const queue = details.queueWorkflowAtom(ref);
    const checkpoints = details.checkpointSummariesAtom(ref);
    const registry = AtomRegistry.make();
    registry.mount(queue);
    registry.mount(checkpoints);
    let projection = initial;
    return {
      queue: () => registry.get(queue),
      count: () => registry.get(details.queuedCountAtom(ref)),
      setPrivateBinding: (kind: "room_member" | "ephemeral_worker") =>
        registry.set(
          domainAtom,
          AsyncResult.success({
            ...domain,
            bindings: { [bindingId]: { ...domain.bindings[bindingId]!, kind } },
            currentBindings: {},
            executionRuns: {},
          }),
        ),
      checkpoints: () => registry.get(checkpoints),
      setReplaying: (replaying: boolean) =>
        registry.set(domainAtom, AsyncResult.success({ ...domain, replaying })),
      removeDomainRuns: () =>
        registry.set(domainAtom, AsyncResult.success({ ...domain, executionRuns: {} })),
      revokeBinding: () =>
        registry.set(
          domainAtom,
          AsyncResult.success({ ...domain, bindings: {}, currentBindings: {} }),
        ),
      resetIdentity: () => registry.set(domainAtom, AsyncResult.initial(true)),
      mismatchConversationPointer: () =>
        registry.set(
          domainAtom,
          AsyncResult.success({
            ...domain,
            currentBindings: {
              current: {
                ...domain.currentBindings.current!,
                scope: {
                  kind: "conversation",
                  conversationId: ConversationId.make("another-conversation"),
                },
              },
            },
          }),
        ),
      apply: (event: Parameters<typeof applyOrchestrationV2ProjectionEvent>[1]) => {
        projection = applyOrchestrationV2ProjectionEvent(projection, event)!;
        registry.set(
          stateAtom,
          AsyncResult.success({
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            status: "live" as const,
            data: Option.some(projection),
          }),
        );
      },
      [Symbol.dispose]: () => registry.dispose(),
    };
  }

  const messageUpdated = (message: OrchestrationV2ConversationMessage) => ({
    id: EventId.make(`event-${message.id}-${message.text.length}`),
    type: "message.updated" as const,
    threadId: v2ThreadId,
    occurredAt: later,
    payload: message,
  });

  it("keeps the queue workflow through streamed text and follows a queued message edit", () => {
    using thread = setup();
    const first = thread.queue();
    thread.apply(messageUpdated({ ...streamed, text: "Hello", updatedAt: later }));
    thread.apply(messageUpdated({ ...streamed, text: "Hello there", updatedAt: later }));
    expect(thread.queue()).toBe(first);

    thread.apply(messageUpdated({ ...queuedMessage, text: "Then run lint", updatedAt: later }));
    expect(thread.queue()?.queuedRuns.map((queued) => queued.text)).toEqual(["Then run lint"]);
  });

  it("uses domain run removals while the old thread still contains its queued run", () => {
    using thread = setup();
    expect(thread.queue()?.queuedRuns).toHaveLength(1);
    expect(thread.count()).toBe(1);
    thread.setReplaying(true);
    expect(thread.count()).toBeNull();
    expect(thread.queue()).toBeNull();
    thread.setReplaying(false);
    expect(thread.count()).toBe(1);
    expect(thread.queue()?.queuedRuns).toHaveLength(1);
    thread.removeDomainRuns();
    expect(thread.count()).toBe(0);
    expect(thread.queue()?.queuedRuns).toHaveLength(0);
  });

  it("removes automatic deliveries from the queue badge and list together", () => {
    using thread = setup();
    expect(thread.count()).toBe(1);
    thread.apply(
      messageUpdated({
        ...queuedMessage,
        notification: { source: { kind: "monitor" }, outcome: "updated", summary: "Updated" },
        updatedAt: later,
      }),
    );
    expect(thread.count()).toBe(0);
    expect(thread.queue()?.queuedRuns).toEqual([]);
  });

  it("withholds unbound Room runs while keeping the Worker queue private to its thread", () => {
    using thread = setup();
    thread.setPrivateBinding("room_member");
    expect(thread.queue()).toBeNull();
    expect(thread.count()).toBeNull();
    thread.setPrivateBinding("ephemeral_worker");
    expect(thread.queue()?.queuedRuns).toHaveLength(1);
    expect(thread.count()).toBe(1);
  });

  it("keeps an unverified identity or revoked binding distinct from an empty queue", () => {
    using revoked = setup();
    revoked.revokeBinding();
    expect(revoked.queue()).toBeNull();
    using switched = setup();
    switched.resetIdentity();
    expect(switched.queue()).toBeNull();
  });

  it("withholds the thread queue when its current pointer belongs to another conversation", () => {
    using thread = setup();
    expect(thread.queue()?.queuedRuns).toHaveLength(1);
    thread.mismatchConversationPointer();
    expect(thread.queue()).toBeNull();
    expect(thread.count()).toBeNull();
  });

  it("keeps checkpoint summaries through streamed text and follows new assistant messages and checkpoints", () => {
    using thread = setup();
    const first = thread.checkpoints();
    thread.apply(messageUpdated({ ...streamed, text: "Hello", updatedAt: later }));
    thread.apply(messageUpdated({ ...streamed, text: "Hello there", updatedAt: later }));
    expect(thread.checkpoints()).toBe(first);

    const followUp = { ...streamed, id: MessageId.make("message-follow-up"), text: "Done" };
    thread.apply(messageUpdated(followUp));
    expect(thread.checkpoints().map((summary) => summary.assistantMessageId)).toEqual([
      followUp.id,
    ]);

    thread.apply({
      id: EventId.make("checkpoint-2"),
      type: "checkpoint.captured",
      threadId: v2ThreadId,
      occurredAt: later,
      payload: checkpoint(2),
    });
    expect(thread.checkpoints().map((summary) => summary.checkpointTurnCount)).toEqual([1, 2]);
  });
});

function replaceItem(projection: OrchestrationV2ThreadProjection, item: OrchestrationV2TurnItem) {
  return applyOrchestrationV2ProjectionEvent(projection, {
    id: EventId.make(`event-${item.id}`),
    type: "turn-item.updated",
    threadId: v2ThreadId,
    occurredAt: item.updatedAt,
    payload: item,
  })!;
}

it("matches full structure comparisons across streamed, batched, and reordered updates", () => {
  const message = { ...assistant, ordinal: 2 };
  const reasoning = {
    ...assistant,
    id: TurnItemId.make("reasoning"),
    type: "reasoning" as const,
    ordinal: 1,
  };
  const initial = mergeOlderHistoryIntoProjection(withItem(message), [
    withItem(reasoning).visibleTurnItems[0]!,
  ]);
  const updates = [
    { ...message, text: "Hello", updatedAt: later },
    { ...reasoning, text: "Thinking", updatedAt: later },
    { ...reasoning, text: "Done", status: "completed" as const, streaming: false },
    { ...message, text: "Hello there", updatedAt: later },
    { ...message, text: "Hello there", ordinal: 0 },
    { ...message, text: "More text", ordinal: 0 },
    { ...message, text: "More text", ordinal: 2 },
    { ...message, text: "More text", runId: RunId.make("another-run") },
  ];
  const projections = [initial];
  const withoutHints = (projection: OrchestrationV2ThreadProjection) => ({
    ...projection,
    turnItems: projection.turnItems.slice(),
    visibleTurnItems: projection.visibleTurnItems.slice(),
  });
  const consecutive: boolean[] = [];
  for (const item of updates) {
    const previous = projections.at(-1)!;
    const next = replaceItem(previous, item);
    consecutive.push(sameThreadStructure(previous, next));
    // All earlier snapshots include readers that skip one or several updates in a batch.
    for (const before of projections) {
      expect(sameThreadStructure(before, next)).toBe(
        sameThreadStructure(withoutHints(before), withoutHints(next)),
      );
    }
    projections.push(next);
  }

  // A resumed snapshot can reuse item ids while changing a different row.
  const snapshot = withoutHints(projections[1]!);
  const resumed = replaceItem(snapshot, { ...reasoning, title: "Restored reasoning" });
  const sibling = replaceItem(initial, { ...message, text: "Another stream" });
  const reconnected = replaceItem(resumed, { ...message, text: "Resumed stream" });
  for (const before of [initial, sibling, projections[1]!, resumed]) {
    expect(sameThreadStructure(before, reconnected)).toBe(
      sameThreadStructure(withoutHints(before), withoutHints(reconnected)),
    );
  }
  expect(sameThreadStructure(sibling, reconnected)).toBe(false);
  expect(sameThreadStructure(resumed, reconnected)).toBe(true);

  expect(consecutive).toEqual([true, true, false, true, false, true, false, false]);
  expect(sameThreadStructure(initial, projections[4]!)).toBe(false);
  expect(projections[5]!.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
    [assistant.id, 0],
    [reasoning.id, 1],
  ]);
  expect(projections[7]!.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
    [reasoning.id, 0],
    [assistant.id, 1],
  ]);
});

describe("deriveWorkspaceMutationId", () => {
  const item = (id: string, type: string, status: string) =>
    ({
      item: { id: TurnItemId.make(id), type, status },
    }) as unknown as ThreadStructureVisibleTurnItem;

  it("keys on the latest finished command or file change and the latest checkpoint", () => {
    expect(
      deriveWorkspaceMutationId(
        [
          item("edit", "file_change", "completed"),
          item("reply", "assistant_message", "completed"),
          item("command", "command_execution", "running"),
        ],
        "2026-01-01T00:00:00.000Z",
      ),
    ).toBe(JSON.stringify(["edit", "2026-01-01T00:00:00.000Z"]));
    expect(
      deriveWorkspaceMutationId(
        [item("edit", "file_change", "completed"), item("mcp", "dynamic_tool", "completed")],
        null,
      ),
    ).toBe(JSON.stringify(["mcp", null]));
  });

  it("is null before anything could have touched the workspace", () => {
    expect(deriveWorkspaceMutationId([item("reply", "assistant_message", "completed")], null)).toBe(
      null,
    );
  });
});

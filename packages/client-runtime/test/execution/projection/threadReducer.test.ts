import { describe, expect, it } from "vite-plus/test";
import type { ThreadPullRequestLink } from "@exodus/contracts/workspace";
import type {
  ExecutionDomainEvent,
  ExecutionRun,
  ExecutionProviderThread,
  ExecutionThreadProjection,
  ExecutionTurnItem,
} from "@exodus/contracts/execution";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";

import { applyExecutionProjectionEvent } from "../../../src/execution/projection/threadReducer.ts";

const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
const threadId = ThreadId.make("thread-reducer");
const runId = RunId.make("run-reducer");
const run = {
  id: runId,
  threadId,
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make("message-reducer"),
  rootNodeId: null,
  activeAttemptId: null,
  status: "completed",
  requestedAt: now,
  startedAt: now,
  completedAt: now,
  checkpointId: null,
  contextHandoffId: null,
} satisfies ExecutionRun;

function commandItem(id: string, output = "done", ordinal = 1): ExecutionTurnItem {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "command_execution",
    input: "pwd",
    output,
    exitCode: 0,
  };
}
const emptyProjection = {
  thread: {
    id: threadId,
    projectId: ProjectId.make("project-reducer"),
    title: "Reducer",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
  runs: [],
  attempts: [],
  nodes: [],
  subagents: [],
  providerSessions: [],
  providerThreads: [],
  providerTurns: [],
  runtimeRequests: [],
  messages: [],
  turnItems: [],
  checkpointScopes: [],
  checkpoints: [],
  contextHandoffs: [],
  contextTransfers: [],
  visibleTurnItems: [],
  updatedAt: now,
} as ExecutionThreadProjection;

describe("applyExecutionProjectionEvent", () => {
  it("applies a compact PR sync without replacing other links or thread metadata", () => {
    const link = (number: number): ThreadPullRequestLink => ({
      host: "github.com",
      repository: "pingdotgg/t3code",
      number,
      url: `https://github.com/pingdotgg/t3code/pull/${number}`,
      source: "manual",
      linkedAt: DateTime.formatIso(now),
      snapshot: null,
      stack: null,
    });
    const links = [link(1), link(2)];
    const projection = {
      ...emptyProjection,
      thread: { ...emptyProjection.thread, pullRequests: links },
    };
    const updated = { ...links[1]!, source: "agent" as const };
    const next = applyExecutionProjectionEvent(projection, {
      id: "compact-sync" as ExecutionDomainEvent["id"],
      type: "thread.pull-request-link-updated",
      threadId,
      occurredAt: now,
      payload: updated,
    });
    expect(next?.thread).toEqual({ ...projection.thread, pullRequests: [links[0], updated] });
    expect(next?.thread.pullRequests?.[0]).toBe(links[0]);
  });

  it("keeps live token usage when the terminal provider turn omits it", () => {
    const providerTurnId = ProviderTurnId.make("provider-turn-reducer");
    const running = {
      id: providerTurnId,
      providerThreadId: ProviderThreadId.make("provider-thread-reducer"),
      nodeId: NodeId.make("provider-node-reducer"),
      runAttemptId: null,
      nativeTurnRef: null,
      ordinal: 1,
      status: "running" as const,
      startedAt: now,
      completedAt: null,
      tokenUsage: {
        usedTokens: 50_000,
        maxTokens: 200_000,
        updatedAt: "2026-08-29T00:00:00.000Z",
      },
    };
    const projection = { ...emptyProjection, providerTurns: [running] };
    const event = {
      id: "event-provider-turn-terminal",
      type: "provider-turn.updated",
      threadId,
      driver: "codex",
      occurredAt: now,
      payload: {
        ...running,
        status: "completed",
        completedAt: now,
        tokenUsage: undefined,
      },
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(projection, event);

    expect(next?.providerTurns[0]?.status).toBe("completed");
    expect(next?.providerTurns[0]?.tokenUsage).toEqual(running.tokenUsage);
  });

  it("applies thread lifecycle payloads instead of leaving stale metadata", () => {
    const archivedAt = DateTime.makeUnsafe("2026-06-20T01:00:00.000Z");
    const event = {
      id: "event-archive",
      type: "thread.archived",
      threadId,
      occurredAt: archivedAt,
      payload: { ...emptyProjection.thread, archivedAt, updatedAt: archivedAt },
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(emptyProjection, event);
    expect(next?.thread.archivedAt).toEqual(archivedAt);
    expect(next?.updatedAt).toEqual(archivedAt);
  });

  it("preserves visible row identity when run updates do not change membership", () => {
    const item = commandItem("item-stable");
    const visibleTurnItems = [
      {
        position: 0,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      },
    ];
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [item],
      visibleTurnItems,
    };
    const event = {
      id: "event-run-update",
      type: "run.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: { ...run, status: "completed" },
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(projection, event);
    expect(next?.visibleTurnItems).toBe(visibleTurnItems);
    expect(next?.visibleTurnItems[0]).toBe(visibleTurnItems[0]);
  });

  it("replaces only the updated visible item and retains its deferred work cursor", () => {
    const deferredWork = { cursor: "remaining-work", itemCount: 100, lastOrdinal: 101 };
    const first = { ...commandItem("item-first", "first"), deferredWork };
    const second = commandItem("item-second", "second");
    const firstRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: first.id,
      item: first,
    };
    const secondRow = {
      position: 1,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: second.id,
      item: second,
    };
    const updated = commandItem("item-first", "streamed output");
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [first, second],
      visibleTurnItems: [firstRow, secondRow],
    };
    const event = {
      id: "event-item-update",
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: updated,
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(projection, event);
    expect(next?.visibleTurnItems[0]?.item.deferredWork).toEqual(deferredWork);
    expect(next?.visibleTurnItems).not.toBe(projection.visibleTurnItems);
    expect(next?.visibleTurnItems[0]).not.toBe(firstRow);
    expect(next?.visibleTurnItems[0]?.item).toEqual({ ...updated, deferredWork });
    expect(next?.visibleTurnItems[1]).toBe(secondRow);
  });

  it("inserts live turn items by authoritative ordinal", () => {
    const queuedFuture = commandItem("item-queued-future", "queued", 300);
    const activeAssistant = commandItem("item-active-assistant", "done", 201);
    const queuedRow = {
      position: 0,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: queuedFuture.id,
      item: queuedFuture,
    };
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [queuedFuture],
      visibleTurnItems: [queuedRow],
    };
    const event = {
      id: "event-active-assistant",
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: activeAssistant,
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(projection, event);
    expect(next?.visibleTurnItems.map((row) => row.item.id)).toEqual([
      activeAssistant.id,
      queuedFuture.id,
    ]);
    expect(next?.visibleTurnItems.map((row) => row.position)).toEqual([0, 1]);
  });

  it("moves an updated item to its new ordinal and renumbers the rows it passes", () => {
    const inherited = {
      ...commandItem("item-inherited", "parent", 0),
      threadId: ThreadId.make("parent"),
    };
    const items = [
      commandItem("item-a", "a", 1),
      commandItem("item-b", "b", 2),
      commandItem("item-c", "c", 2),
    ];
    const rows = [
      {
        position: 0,
        visibility: "inherited" as const,
        sourceThreadId: inherited.threadId,
        sourceItemId: inherited.id,
        item: inherited,
      },
      ...items.map((item, index) => ({
        position: index + 1,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      })),
    ];
    const moved = commandItem("item-a", "moved", 2);
    const next = applyExecutionProjectionEvent(
      { ...emptyProjection, runs: [run], turnItems: items, visibleTurnItems: rows },
      {
        id: "event-move",
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: moved,
      } as ExecutionDomainEvent,
    );

    // Equal ordinals order by id, so item-a stays ahead of item-b.
    expect(next?.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
      ["item-inherited", 0],
      ["item-a", 1],
      ["item-b", 2],
      ["item-c", 3],
    ]);
    expect(next?.visibleTurnItems[0]).toBe(rows[0]);
    expect(next?.visibleTurnItems[1]?.item).toBe(moved);
    expect(next?.turnItems.map((item) => item.id)).toEqual(["item-a", "item-b", "item-c"]);

    const later = commandItem("item-a", "later", 3);
    const last = applyExecutionProjectionEvent(next, {
      id: "event-move-later",
      type: "turn-item.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: later,
    } as ExecutionDomainEvent);
    expect(last?.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
      ["item-inherited", 0],
      ["item-b", 1],
      ["item-c", 2],
      ["item-a", 3],
    ]);
    expect(last?.turnItems.at(0)).toBe(later);
  });

  describe("partial timeline", () => {
    const queuedRunId = RunId.make("run-queued");
    const steerRunId = RunId.make("run-steer");
    const queuedRun = { ...run, id: queuedRunId, ordinal: 2, status: "queued" } as const;
    const steerRun = { ...run, id: steerRunId, ordinal: 3, status: "completed" } as const;
    const runItem = (id: string, itemRunId: RunId, ordinal: number) => ({
      ...commandItem(id, id, ordinal),
      runId: itemRunId,
    });
    const windowOf = (
      runs: ReadonlyArray<ExecutionRun>,
      items: ReadonlyArray<ExecutionTurnItem>,
    ): ExecutionThreadProjection => ({
      ...emptyProjection,
      runs,
      turnItems: items,
      visibleTurnItems: items.map((item, position) => ({
        position,
        visibility: "local" as const,
        sourceThreadId: threadId,
        sourceItemId: item.id,
        item,
      })),
    });
    const itemEvent = (payload: ExecutionTurnItem) =>
      ({
        id: `event-${payload.id}`,
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload,
      }) as ExecutionDomainEvent;
    const runEvent = (payload: ExecutionRun) =>
      ({
        id: `event-${payload.id}-${payload.status}`,
        type: "run.updated",
        threadId,
        occurredAt: now,
        payload,
      }) as ExecutionDomainEvent;

    it("shows a queued run that starts after a newer steer raised the watermark", () => {
      const steerItems = [
        runItem("item-steer-user", steerRunId, 3_000_001),
        runItem("item-steer-reply", steerRunId, 3_000_002),
      ];
      let projection: ExecutionThreadProjection | null = windowOf(
        [run, queuedRun, steerRun],
        steerItems,
      );
      let latestLocalTurnOrdinal = 3_000_002;
      const queuedUser = runItem("item-queued-user", queuedRunId, 2_000_001);
      const queuedReply = runItem("item-queued-reply", queuedRunId, 2_000_002);
      for (const event of [
        itemEvent(queuedUser),
        runEvent({ ...queuedRun, status: "running" }),
        itemEvent(queuedReply),
        runEvent({ ...queuedRun, status: "completed" }),
      ]) {
        projection = applyExecutionProjectionEvent(projection, event, {
          partialTimeline: true,
          latestLocalTurnOrdinal,
        });
        if (event.type === "turn-item.updated") {
          latestLocalTurnOrdinal = Math.max(latestLocalTurnOrdinal, event.payload.ordinal);
        }
      }

      expect(projection?.visibleTurnItems.map((row) => row.item.id)).toEqual([
        queuedUser.id,
        queuedReply.id,
        ...steerItems.map((item) => item.id),
      ]);
      expect(projection?.turnItems.map((item) => item.id)).toContain(queuedReply.id);
    });

    it("keeps a running run's item when the window starts after its earlier items", () => {
      const runningRun = { ...queuedRun, status: "running" } as const;
      const steerItems = [
        runItem("item-steer-user", steerRunId, 3_000_001),
        runItem("item-steer-reply", steerRunId, 3_000_002),
      ];
      const projection = windowOf([run, runningRun, steerRun], steerItems);
      const reply = runItem("item-running-reply", queuedRunId, 2_000_003);

      const next = applyExecutionProjectionEvent(projection, itemEvent(reply), {
        partialTimeline: true,
        latestLocalTurnOrdinal: 3_000_002,
      });

      expect(next?.visibleTurnItems.map((row) => row.item.id)).toEqual([
        reply.id,
        ...steerItems.map((item) => item.id),
      ]);
    });

    it.each([
      { name: "keeps an item of a run already in the window", itemRunId: steerRunId, kept: true },
      { name: "drops an item of a finished run outside the window", itemRunId: runId, kept: false },
    ])("$name that arrives below the watermark", ({ itemRunId, kept }) => {
      const first = runItem("item-first", steerRunId, 3_000_001);
      const later = runItem("item-later", steerRunId, 3_000_003);
      const late = runItem("item-late", itemRunId, 3_000_002);
      const projection = windowOf([run, steerRun], [first, later]);

      const next = applyExecutionProjectionEvent(projection, itemEvent(late), {
        partialTimeline: true,
        latestLocalTurnOrdinal: later.ordinal,
      });
      if (kept) {
        expect(next?.visibleTurnItems.map((row) => row.item.id)).toEqual([
          first.id,
          late.id,
          later.id,
        ]);
      } else {
        expect(next).toBe(projection);
      }
    });
  });

  it("hides a steer that fell back to the queue until its run starts", () => {
    const queuedRunId = RunId.make("run-requeued-steer");
    const queuedRun = { ...run, id: queuedRunId, ordinal: 2, status: "queued" } as const;
    const reply = commandItem("item-reply", "reply", 102);
    const steer: ExecutionTurnItem = {
      id: TurnItemId.make("item-steer"),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 101,
      status: "completed",
      title: null,
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      type: "user_message",
      messageId: MessageId.make("message-steer"),
      inputIntent: "steer",
      text: "steer",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    };
    const event = (type: "run.updated" | "turn-item.updated", payload: unknown) =>
      ({
        id: `event-${type}`,
        type,
        threadId,
        occurredAt: now,
        payload,
      }) as ExecutionDomainEvent;
    const apply = (
      projection: ExecutionThreadProjection | null,
      events: ReadonlyArray<ExecutionDomainEvent>,
      options?: Parameters<typeof applyExecutionProjectionEvent>[2],
    ) =>
      events.reduce((next, item) => applyExecutionProjectionEvent(next, item, options), projection);
    const visibleIds = (projection: ExecutionThreadProjection | null) =>
      projection?.visibleTurnItems.map((row) => row.item.id);

    const accepted = apply(emptyProjection, [
      event("run.updated", { ...run, status: "running" }),
      event("turn-item.updated", steer),
      event("turn-item.updated", reply),
    ]);
    expect(visibleIds(accepted)).toEqual([steer.id, reply.id]);

    const queuedSteer = event("turn-item.updated", {
      ...steer,
      runId: queuedRunId,
      inputIntent: "queued_turn",
      status: "pending",
      startedAt: null,
      completedAt: null,
    });
    const requeued = apply(accepted, [event("run.updated", queuedRun), queuedSteer]);
    expect(visibleIds(requeued)).toEqual([reply.id]);

    // Servers publish the start's user item and run update in either order.
    const starting = event("run.updated", { ...queuedRun, status: "starting" });
    const dispatchedSteer = event("turn-item.updated", {
      ...steer,
      runId: queuedRunId,
      inputIntent: "queued_turn",
    });
    expect(visibleIds(apply(requeued, [dispatchedSteer, starting]))).toEqual([steer.id, reply.id]);
    expect(visibleIds(apply(requeued, [starting, dispatchedSteer]))).toEqual([steer.id, reply.id]);
    const cancelled = event("run.updated", { ...queuedRun, status: "cancelled" });
    expect(visibleIds(apply(requeued, [cancelled]))).toEqual([reply.id]);

    // A bounded snapshot taken while queued omits the hidden item, and the
    // newer reply puts it below the watermark.
    const bounded = {
      ...requeued!,
      turnItems: requeued!.turnItems.filter((item) => item.id !== steer.id),
    };
    const partial = { partialTimeline: true, latestLocalTurnOrdinal: reply.ordinal };
    const failed = event("run.updated", { ...queuedRun, status: "failed" });
    const failedSteer = event("turn-item.updated", {
      ...steer,
      runId: queuedRunId,
      inputIntent: "queued_turn",
      status: "failed",
      startedAt: null,
    });
    const retained = apply(bounded, [failedSteer], partial);
    expect(visibleIds(retained)).toEqual([reply.id]);
    expect(visibleIds(apply(retained, [failed], partial))).toEqual([steer.id, reply.id]);
    // Leaving the queue never invents an item the client did not receive.
    expect(visibleIds(apply(bounded, [failed], partial))).toEqual([reply.id]);
  });

  it("removes only hidden local items while preserving inherited rows", () => {
    const inherited = commandItem("item-inherited");
    const local = commandItem("item-local");
    const inheritedRow = {
      position: 0,
      visibility: "inherited" as const,
      sourceThreadId: ThreadId.make("thread-source"),
      sourceItemId: inherited.id,
      item: inherited,
    };
    const localRow = {
      position: 1,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: local.id,
      item: local,
    };
    const projection = {
      ...emptyProjection,
      runs: [run],
      turnItems: [local],
      visibleTurnItems: [inheritedRow, localRow],
    };
    const event = {
      id: "event-run-rollback",
      type: "run.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: { ...run, status: "rolled_back" },
    } as ExecutionDomainEvent;

    const next = applyExecutionProjectionEvent(projection, event);
    expect(next?.visibleTurnItems).toEqual([inheritedRow]);
    expect(next?.visibleTurnItems[0]).toBe(inheritedRow);
  });
});

it("does not scan every row against every run for a streaming item update", () => {
  let runReads = 0;
  const runs = Array.from({ length: 100 }, (_, index) => ({
    ...run,
    get id() {
      runReads++;
      return RunId.make(`run-${index}`);
    },
  }));
  const items = Array.from({ length: 1000 }, (_, index) =>
    commandItem(`item-${index}`, "before", index),
  );
  const projection = {
    ...emptyProjection,
    runs,
    turnItems: items,
    visibleTurnItems: items.map((item, position) => ({
      item,
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
    })),
  };
  const payload = commandItem("item-999", "after", 999);
  const next = applyExecutionProjectionEvent(projection, {
    id: "stream-update",
    type: "turn-item.updated",
    threadId,
    occurredAt: now,
    payload,
  } as ExecutionDomainEvent);
  expect(next?.visibleTurnItems.at(-1)?.item).toBe(payload);
  expect(next?.visibleTurnItems[0]).toBe(projection.visibleTurnItems[0]);
  expect(runReads).toBeLessThanOrEqual(100);
});

it("does not scan ordering or positions for a streamed replacement", () => {
  const size = 100;
  let ordinalReads = 0;
  let positionReads = 0;
  const items = Array.from({ length: size }, (_, index) => ({
    ...commandItem(`item-${index}`, "before", index),
    get ordinal() {
      ordinalReads++;
      return index;
    },
  }));
  const rows = items.map((item, index) => ({
    item,
    get position() {
      positionReads++;
      return index;
    },
    visibility: "local" as const,
    sourceThreadId: threadId,
    sourceItemId: item.id,
  }));
  const payload = commandItem(`item-${size - 1}`, "after", size - 1);
  const next = applyExecutionProjectionEvent(
    { ...emptyProjection, runs: [run], turnItems: items, visibleTurnItems: rows },
    {
      id: "stable-replacement",
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload,
    } as ExecutionDomainEvent,
  );

  expect(ordinalReads).toBeLessThanOrEqual(2);
  expect(positionReads).toBeLessThanOrEqual(2);
  expect(next?.visibleTurnItems.at(-1)).toMatchObject({ item: payload, position: size - 1 });
  expect(next?.visibleTurnItems[0]).toBe(rows[0]);
  expect(items.at(-1)).toMatchObject({ output: "before" });
  expect(rows.at(-1)?.item).toBe(items.at(-1));
});

it("rechecks visibility when an existing item changes runs without changing ordinal", () => {
  const first = commandItem("item-first", "first", 1);
  const second = commandItem("item-second", "second", 2);
  const rolledBackRun = { ...run, id: RunId.make("rolled-back"), status: "rolled_back" as const };
  const projection = {
    ...emptyProjection,
    runs: [run, rolledBackRun],
    turnItems: [first, second],
    visibleTurnItems: [first, second].map((item, position) => ({
      item,
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
    })),
  };
  const update = (payload: ExecutionTurnItem) =>
    ({
      id: "visibility-update",
      type: "turn-item.updated",
      threadId,
      occurredAt: now,
      payload,
    }) as ExecutionDomainEvent;
  const hidden = applyExecutionProjectionEvent(
    projection,
    update({
      ...first,
      runId: rolledBackRun.id,
    }),
  );
  expect(hidden?.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
    [second.id, 0],
  ]);
  const restored = applyExecutionProjectionEvent(hidden, update(first));
  expect(restored?.visibleTurnItems.map((row) => [row.item.id, row.position])).toEqual([
    [first.id, 0],
    [second.id, 1],
  ]);
  expect(projection.visibleTurnItems[0]?.item).toBe(first);
});

it("restores deduped bodies from the records it already holds, also in a partial timeline", () => {
  const messageId = MessageId.make("message-deduped");
  const subagentId = NodeId.make("node-deduped");
  const reply = {
    ...commandItem("item-reply", "", 400),
    type: "assistant_message",
    messageId,
    text: "the full reply",
    streaming: false,
  } as unknown as ExecutionTurnItem;
  const subagent = {
    id: subagentId,
    threadId,
    runId,
    parentNodeId: NodeId.make("node-root"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: null,
    prompt: "the task brief",
    title: null,
    model: null,
    status: "running",
    result: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  } as ExecutionThreadProjection["subagents"][number];
  const projection = {
    ...emptyProjection,
    runs: [run],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId: null,
        role: "assistant",
        text: "the full reply",
        attachments: [],
        streaming: false,
        createdBy: "agent",
        creationSource: "provider",
        createdAt: now,
        updatedAt: now,
      },
    ],
    subagents: [subagent],
  } as ExecutionThreadProjection;
  const event = (type: string, payload: unknown) =>
    ({
      id: `event-${type}`,
      type,
      threadId,
      runId,
      occurredAt: now,
      payload,
    }) as ExecutionDomainEvent;

  for (const options of [undefined, { partialTimeline: true, latestLocalTurnOrdinal: 300 }]) {
    const withReply = applyExecutionProjectionEvent(
      projection,
      event("turn-item.updated", { ...reply, text: "", textOmitted: true }),
      options,
    );
    expect(withReply?.turnItems).toEqual([reply]);
    expect(withReply?.visibleTurnItems.map((row) => row.item)).toEqual([reply]);
  }
  const progressed = applyExecutionProjectionEvent(
    projection,
    event("subagent.updated", { ...subagent, prompt: "", promptOmitted: true, progress: "step 2" }),
  );
  expect(progressed?.subagents).toEqual([{ ...subagent, progress: "step 2" }]);
  const taskItem = {
    id: TurnItemId.make("item-task"),
    threadId,
    runId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 401,
    title: null,
    startedAt: now,
    updatedAt: now,
    type: "subagent",
    nodeId: subagentId,
    subagentId,
    status: subagent.status,
    completedAt: null,
    origin: subagent.origin,
    driver: subagent.driver,
    providerInstanceId: subagent.providerInstanceId,
    childThreadId: null,
    prompt: subagent.prompt,
    result: null,
  } satisfies ExecutionTurnItem;
  const started = applyExecutionProjectionEvent(projection, event("turn-item.updated", taskItem))!;
  const completedAt = DateTime.makeUnsafe("2026-06-20T00:01:00.000Z");
  const marker = "\n… output truncated for transport";
  const prefix = "a".repeat(32_768 - new TextEncoder().encode(marker).length - 1);
  const report = prefix + "😀" + "全文".repeat(100);
  const done = {
    ...subagent,
    status: "completed",
    completedAt,
    updatedAt: completedAt,
    result: report,
    prompt: "",
    promptOmitted: true,
  };
  const finish = event("subagent.updated", done);
  const finished = applyExecutionProjectionEvent(started, finish)!;
  expect(finished.subagents[0]?.result).toBe(report);
  expect(finished.turnItems[0]).toMatchObject({
    status: "completed",
    completedAt,
    prompt: subagent.prompt,
    result: prefix + marker,
  });
  expect(finished.visibleTurnItems[0]?.item).toBe(finished.turnItems[0]);
  const acknowledged = applyExecutionProjectionEvent(
    finished,
    event("subagent.updated", {
      ...done,
      updatedAt: DateTime.makeUnsafe("2026-06-20T00:02:00.000Z"),
      completionDelivery: { state: "acknowledged", observedByRunId: runId },
      result: null,
      resultOmitted: true,
    }),
  );
  expect(acknowledged?.turnItems).toBe(finished.turnItems);
  expect(acknowledged?.visibleTurnItems).toBe(finished.visibleTurnItems);
  const outside = applyExecutionProjectionEvent(projection, finish, {
    partialTimeline: true,
    latestLocalTurnOrdinal: 500,
  });
  expect(outside?.turnItems).toEqual([]);
  expect(outside?.visibleTurnItems).toEqual([]);
});

describe("provider-thread.updated", () => {
  const providerThread = (
    id: string,
    overrides: Partial<ExecutionProviderThread> = {},
  ): ExecutionProviderThread =>
    ({
      id: ProviderThreadId.make(id),
      driver: "codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerSessionId: null,
      appThreadId: threadId,
      ownerNodeId: null,
      nativeThreadRef: null,
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    }) as ExecutionProviderThread;
  const apply = (payload: unknown) =>
    applyExecutionProjectionEvent(emptyProjection, {
      id: "event-provider-thread",
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload,
    } as ExecutionDomainEvent);

  it("moves the thread's active provider thread to the new one", () => {
    // The shell already knows the old thread, as it would after a provider switch.
    const projection = applyExecutionProjectionEvent(emptyProjection, {
      id: "event-previous-thread",
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: providerThread("provider-thread-previous"),
    } as ExecutionDomainEvent);
    expect(projection?.thread.activeProviderThreadId).toBe(
      ProviderThreadId.make("provider-thread-previous"),
    );

    const next = applyExecutionProjectionEvent(projection, {
      id: "event-next-thread",
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: providerThread("provider-thread-next"),
    } as ExecutionDomainEvent);
    expect(next?.thread.activeProviderThreadId).toBe(ProviderThreadId.make("provider-thread-next"));
  });

  it("keeps the active provider thread for queued placeholders and other threads", () => {
    const queued = apply(
      providerThread("provider-thread-queued", {
        status: "not_loaded",
        firstRunOrdinal: null,
        providerSessionId: null,
      }),
    );
    expect(queued?.thread.activeProviderThreadId).toBeNull();

    const foreign = apply(
      providerThread("provider-thread-foreign", { appThreadId: ThreadId.make("other-thread") }),
    );
    expect(foreign?.thread.activeProviderThreadId).toBeNull();
    expect(foreign?.providerThreads.map((thread) => thread.id)).toEqual([
      ProviderThreadId.make("provider-thread-foreign"),
    ]);
  });
});

describe("table-driven threadReducer fail-closed guard", () => {
  it("fails closed on unknown execution domain event type instead of silently ignoring it", () => {
    const projection = emptyProjection;
    expect(() =>
      applyExecutionProjectionEvent(projection, {
        type: "thread.unknown-future-event",
        threadId: projection.thread.id,
        occurredAt: now,
        payload: {},
      } as never),
    ).toThrow(/Unhandled execution domain event type: thread\.unknown-future-event/);
  });
});

describe("run projection field preservation across live incremental and replay", () => {
  it("preserves, replaces, and clears output, delegatedCompletion, and restartCancelledBackgroundWork consistently across incremental and replay", () => {
    const later = DateTime.makeUnsafe("2026-06-20T00:01:00.000Z");
    const evenLater = DateTime.makeUnsafe("2026-06-20T00:02:00.000Z");
    const baseRun: ExecutionRun = {
      ...run,
      status: "running",
      completedAt: null,
      checkpointId: null,
    };
    const initialOutput = {
      value: { verdict: "merge", score: 1 },
      submittedAt: "2026-06-20T00:00:10.000Z",
    };
    const updatedOutput = {
      value: { verdict: "merge", score: 2 },
      submittedAt: "2026-06-20T00:02:10.000Z",
    };
    const initialCohort = {
      disposition: "open" as const,
      nextGeneration: 2 as ExecutionRun["ordinal"],
      delivery: {
        generation: 1 as ExecutionRun["ordinal"],
        messageId: MessageId.make("wake-1"),
        taskIds: [NodeId.make("task-1")],
      },
    };
    const clearedDeliveryCohort = {
      disposition: "disposed" as const,
      nextGeneration: 2 as ExecutionRun["ordinal"],
      delivery: null,
    };
    const cancelledWork = [{ kind: "shell" as const, label: "npm test", awaited: true as const }];

    const events: ReadonlyArray<ExecutionDomainEvent> = [
      {
        id: EventId.make("ev-1"),
        type: "run.created",
        threadId,
        runId,
        occurredAt: now,
        payload: baseRun,
      },
      {
        id: EventId.make("ev-2"),
        type: "run.output-submitted",
        threadId,
        runId,
        occurredAt: now,
        payload: { runId, output: initialOutput },
      },
      {
        id: EventId.make("ev-3"),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: { ...baseRun, delegatedCompletion: initialCohort },
      },
      {
        id: EventId.make("ev-4"),
        type: "run.background-work-cancelled",
        threadId,
        runId,
        occurredAt: now,
        payload: { runId, restartCancelledBackgroundWork: cancelledWork },
      },
      // Checkpoint / terminal lifecycle update omits delegatedCompletion, restartCancelledBackgroundWork,
      // and may carry an older or omitted output.
      {
        id: EventId.make("ev-5"),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: later,
        payload: {
          ...baseRun,
          status: "completed",
          completedAt: later,
          output: { value: { verdict: "stale" }, submittedAt: "2026-06-20T00:00:01.000Z" },
        },
      },
      // Explicit replacement of delegatedCompletion (clearing delivery) and explicit clear of background work.
      {
        id: EventId.make("ev-6"),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: evenLater,
        payload: {
          ...baseRun,
          status: "completed",
          completedAt: evenLater,
          delegatedCompletion: clearedDeliveryCohort,
        },
      },
      {
        id: EventId.make("ev-7"),
        type: "run.background-work-cancelled",
        threadId,
        runId,
        occurredAt: evenLater,
        payload: { runId, restartCancelledBackgroundWork: [] },
      },
      // Another lifecycle update omitting all three fields must preserve cleared [] and disposed cohort.
      {
        id: EventId.make("ev-8"),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: evenLater,
        payload: {
          ...baseRun,
          status: "completed",
          completedAt: evenLater,
        },
      },
      // Explicit output replacement via run.output-submitted.
      {
        id: EventId.make("ev-9"),
        type: "run.output-submitted",
        threadId,
        runId,
        occurredAt: evenLater,
        payload: { runId, output: updatedOutput },
      },
    ];

    // Path 1: Full replay from empty projection
    let replayed = emptyProjection;
    for (const ev of events) {
      replayed = applyExecutionProjectionEvent(replayed, ev)!;
    }

    // After ev-5 (mid-sequence), all three fields must be preserved
    let mid = emptyProjection;
    for (const ev of events.slice(0, 5)) {
      mid = applyExecutionProjectionEvent(mid, ev)!;
    }
    expect(mid.runs[0]?.output).toEqual(initialOutput);
    expect(mid.runs[0]?.delegatedCompletion).toEqual(initialCohort);
    expect(mid.runs[0]?.restartCancelledBackgroundWork).toEqual(cancelledWork);

    // Path 2: Live incremental starting from hydrated snapshot after ev-4
    let hydratedSnapshot = emptyProjection;
    for (const ev of events.slice(0, 4)) {
      hydratedSnapshot = applyExecutionProjectionEvent(hydratedSnapshot, ev)!;
    }
    let live = structuredClone(hydratedSnapshot);
    for (const ev of events.slice(4)) {
      live = applyExecutionProjectionEvent(live, ev)!;
    }

    expect(live.runs).toEqual(replayed.runs);
    expect(replayed.runs[0]?.output).toEqual(updatedOutput);
    expect(replayed.runs[0]?.delegatedCompletion).toEqual(clearedDeliveryCohort);
    expect(replayed.runs[0]?.restartCancelledBackgroundWork).toEqual([]);
  });
});

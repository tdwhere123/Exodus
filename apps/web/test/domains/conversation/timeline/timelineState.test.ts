import { HandoffId, TimelineWindowCursor } from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  CheckpointId,
  CheckpointScopeId,
  ContextHandoffId,
  ConversationId,
  EntityVersion,
  MessageId,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  firstBinding,
  secondBinding,
  timelineItem,
  timelineWindow,
  turnItemBase,
} from "./timeline.test-fixtures";
import {
  buildTimelineRows,
  displayRowContainsItem,
  mergeTimelineItems,
  mergeTimelinePage,
  openTimelineWindow,
  refreshTimelineTail,
  timelineItemKey,
  withTimelineViewport,
} from "~/domains/conversation/timeline/timelineState";

it("marks each actual segment change including returns without adding chapters", () => {
  const items = [firstBinding, secondBinding, secondBinding, firstBinding, secondBinding].map(
    (binding, index) => timelineItem(String(index), index, binding),
  );
  const state = openTimelineWindow(timelineWindow(items), "live");
  const markers = buildTimelineRows(state, () => "Same folder").filter(
    (row) => row.kind === "handoff",
  );
  expect(markers.map((row) => row.handoff)).toEqual(
    Array.from({ length: 3 }, () => ({ kind: "segment-switch", transition: true })),
  );
  expect(new Set(markers.map((row) => row.key)).size).toBe(3);
});

it("only replaces host-marked Main user messages and keeps their source and jump target", () => {
  const row = timelineItem("dispatch", 1, secondBinding, { type: "user_message" });
  if (row.item.type !== "user_message") throw new Error("Expected user fixture");
  const item = row.item;
  const anchor = {
    anchorId: AnchorId.make("switch"),
    conversationId: row.conversationId,
    bindingId: row.bindingId,
    threadId: row.threadId,
    turnItemId: row.turnItemId,
    kind: "project_switch" as const,
    title: "Switch",
    projectId: null,
    displayOrder: row.displayOrder,
    anchoredAt: row.createdAt,
    metadata: { handoffId: HandoffId.make("transfer"), summaryPreview: "Prior work" },
    deletedAt: null,
    version: EntityVersion.make(1),
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  };
  function project(entry: typeof row, main: boolean, anchorsInWindow: (typeof anchor)[] = []) {
    const state = openTimelineWindow(timelineWindow([entry], { anchorsInWindow }), "anchored");
    return buildTimelineRows(state, () => undefined, main);
  }
  const messageId = MessageId.make("ctx-resume-911da41b-fb72-4113-bc25-ec8bf02d50d8");
  const ordinary = { ...row, messageId, item: { ...item, messageId } };
  const transfer = { ...row, contextTransferFrom: firstBinding };
  expect(project(ordinary, true)).toMatchObject([{ kind: "item" }]);
  expect(project(transfer, false)).toMatchObject([{ kind: "item" }]);
  const reply = { ...timelineItem("reply", 1, secondBinding), contextTransferFrom: firstBinding };
  expect(project(reply, true)).toMatchObject([{ kind: "item" }]);
  expect(project(transfer, true, [anchor])).toMatchObject([
    {
      kind: "handoff",
      key: timelineItemKey(row),
      item: { contextTransferFrom: firstBinding },
      handoff: { kind: "matter-resume", summary: "Prior work" },
      projectHandoffAnchorId: anchor.anchorId,
    },
  ]);
});

it("orders by display order, binding generation, creation time, and item ID", () => {
  const recent = timelineItem("recent", 5);
  const otherGeneration = timelineItem("other-generation", 2, secondBinding);
  const laterInGeneration = { ...timelineItem("later", 2), createdAt: "2026-01-01T11:00:00.000Z" };
  const alphabeticallyLast = timelineItem("b", 2);
  const alphabeticallyFirst = timelineItem("a", 2);
  const window = openTimelineWindow(
    timelineWindow([
      recent,
      laterInGeneration,
      otherGeneration,
      alphabeticallyLast,
      alphabeticallyFirst,
    ]),
    "live",
  );
  expect(window.items.map((row) => row.turnItemId)).toEqual([
    "a",
    "b",
    "later",
    "other-generation",
    "recent",
  ]);
});

it("updates a late result in its older segment without replacing the newer segment's item", () => {
  const older = timelineItem("reply", 2, firstBinding, { streaming: true, status: "running" });
  const newer = timelineItem("reply", 8, secondBinding);
  const complete = timelineItem("reply", 2, firstBinding, { text: "Older segment completed" });
  if (complete.item.type !== "assistant_message") throw new Error("Expected assistant fixture");
  const update = {
    ...complete,
    item: { ...complete.item, updatedAt: DateTime.makeUnsafe("2026-01-01T12:00:00.000Z") },
  };
  const merged = mergeTimelineItems([older, newer], [update]);
  expect(merged).toStrictEqual([update, newer]);
  expect(merged.map(timelineItemKey)).toEqual([timelineItemKey(older), timelineItemKey(newer)]);
  expect(mergeTimelineItems(merged, [older])).toEqual(merged);
});

it("preserves independent page edges and the explicit anchor while paging in either direction", () => {
  const olderCursor = TimelineWindowCursor.make("older");
  const newerCursor = TimelineWindowCursor.make("newer");
  const anchor = timelineItem("target", 4);
  const window = openTimelineWindow(
    timelineWindow([anchor], {
      targetDisplayOrder: 4,
      olderCursor,
      newerCursor,
      hasOlder: true,
      hasNewer: true,
    }),
    "anchored",
  );
  const earlier = timelineItem("earlier", 3);
  const later = timelineItem("later", 6, secondBinding);
  const withEarlier = mergeTimelinePage(
    window,
    timelineWindow([earlier], { newerCursor, hasNewer: true }),
    "older",
  );
  const full = mergeTimelinePage(
    withEarlier,
    timelineWindow([later], { olderCursor, hasOlder: true }),
    "newer",
  );
  expect(full.items).toEqual([earlier, anchor, later]);
  expect(full).toMatchObject({
    mode: "anchored",
    olderCursor: null,
    newerCursor: null,
    hasOlder: false,
    hasNewer: false,
    anchoredTargetDisplayOrder: 4,
    isViewingHistory: true,
  });
  expect(withTimelineViewport(full, true).isViewingHistory).toBe(true);
});

it("keeps loaded older pages when the live tail refreshes after scrolling back", () => {
  const older = timelineItem("older", 1);
  const previousTail = timelineItem("middle", 2, secondBinding);
  const newTail = timelineItem("latest", 3, secondBinding);
  const live = withTimelineViewport(
    openTimelineWindow(timelineWindow([older, previousTail]), "live"),
    false,
  );
  const refreshed = refreshTimelineTail(
    live,
    timelineWindow([previousTail, newTail], {
      hasOlder: true,
      olderCursor: TimelineWindowCursor.make("before-middle"),
      snapshotVersion: 2,
    }),
  );
  expect(refreshed.items).toEqual([older, previousTail, newTail]);
  expect(refreshed.hasOlder).toBe(false);
  expect(refreshed.isViewingHistory).toBe(true);
  expect(withTimelineViewport(refreshed, true).isViewingHistory).toBe(false);
});

it("derives segment, model handoff, compaction, and a turn change summary from history", () => {
  const previousThread = ProviderThreadId.make("previous-session");
  const first = timelineItem("previous", 0, firstBinding, { providerThreadId: previousThread });
  const handoff = timelineItem("handoff", 1, secondBinding);
  const compaction = timelineItem("compaction", 2, secondBinding);
  const edit = timelineItem("edit", 3, secondBinding);
  const reply = timelineItem("reply", 4, secondBinding);
  const state = openTimelineWindow(
    timelineWindow([
      first,
      {
        ...handoff,
        item: {
          ...turnItemBase("handoff", 1, secondBinding),
          type: "handoff",
          contextHandoffId: ContextHandoffId.make("handoff"),
          fromProviderThreadIds: [previousThread],
          toProviderThreadId: ProviderThreadId.make("next-session"),
          fromProviderInstanceIds: [],
          toProviderInstanceId: ProviderInstanceId.make("provider"),
          toModel: "next-model",
          strategy: "manual_context",
          summary: "Carried context",
        },
      },
      {
        ...compaction,
        item: {
          ...turnItemBase("compaction", 2, secondBinding),
          type: "compaction",
          driver: null,
          beforeTokenCount: 1500,
          afterTokenCount: 0,
          summary: "Compacted context",
        },
      },
      {
        ...edit,
        item: {
          ...turnItemBase("edit", 3, secondBinding),
          type: "file_change",
          fileName: "sort.ts",
          additions: 5,
          deletions: 2,
        },
      },
      reply,
    ]),
    "live",
  );
  const rows = buildTimelineRows(state, () => undefined);
  expect(rows.filter((row) => row.kind === "handoff")).toMatchObject([
    { handoff: { kind: "segment-switch" } },
    {
      handoff: { kind: "model-switch", modelLabel: "next-model", summary: "Carried context" },
      source: { target: { bindingId: firstBinding, turnItemId: first.turnItemId } },
    },
    {
      handoff: {
        kind: "compaction",
        status: "completed",
        beforeTokenCount: 1500,
        afterTokenCount: 0,
        summary: "Compacted context",
      },
    },
  ]);
  expect(rows.slice(-2)).toMatchObject([
    { kind: "item", item: reply },
    {
      kind: "changes",
      changes: { fileCount: 1, additions: 5, deletions: 2, files: [{ path: "sort.ts" }] },
    },
  ]);
});

it("joins a stop request to its matching receipt without losing either history target", () => {
  const signal = (
    id: string,
    order: number,
    type: "run_interrupt_request" | "run_interrupt_result",
    message = "Stopped by user",
    binding = firstBinding,
  ) => ({
    ...timelineItem(id, order, binding),
    textPreview: message,
    messageId: null,
    item: {
      ...turnItemBase(id, order, binding, {
        status: type === "run_interrupt_request" ? "completed" : "interrupted",
      }),
      type,
      message,
    },
  });
  const request = signal("request", 1, "run_interrupt_request");
  const receipt = signal("result", 3, "run_interrupt_result");
  const pending = openTimelineWindow(timelineWindow([request]), "live");
  expect(buildTimelineRows(pending, () => undefined)).toMatchObject([{ item: request }]);
  const other = signal("another", 2, "run_interrupt_request", "Stopped by user", secondBinding);
  const state = mergeTimelinePage(pending, timelineWindow([other, receipt]), "newer");
  const rows = buildTimelineRows(state, () => undefined);
  expect(rows).toMatchObject([
    { kind: "handoff", handoff: { kind: "segment-switch" } },
    { item: other },
    { item: receipt },
  ]);
  expect(state.items).toHaveLength(3);
  expect(displayRowContainsItem(rows[2]!, timelineItemKey(request))).toBe(true);
  expect(displayRowContainsItem(rows[2]!, timelineItemKey(receipt))).toBe(true);
  expect(displayRowContainsItem(rows[2]!, timelineItemKey(other))).toBe(false);
  const distinct = signal(
    "result",
    3,
    "run_interrupt_result",
    "Run interrupted before provider start",
  );
  expect(
    buildTimelineRows({ ...pending, items: [request, distinct] }, () => undefined),
  ).toMatchObject([{ item: request }, { item: distinct }]);
});

it("keeps routine checkpoints out of chat while retaining real file changes and failures", () => {
  const reply = timelineItem("reply", 1);
  const checkpoint = (
    id: string,
    order: number,
    status: "running" | "completed" | "failed",
    hasChanges = false,
  ) => ({
    ...timelineItem(id, order),
    messageId: null,
    item: {
      ...turnItemBase(id, order, firstBinding, { status }),
      type: "checkpoint" as const,
      checkpointId: CheckpointId.make(id),
      scopeId: CheckpointScopeId.make("workspace"),
      files: hasChanges
        ? [{ path: "notes.md", kind: "modified" as const, additions: 2, deletions: 1 }]
        : [],
    },
  });

  for (const status of ["running", "completed"] as const) {
    const snapshot = checkpoint("snapshot", 2, status);
    const state = openTimelineWindow(timelineWindow([reply, snapshot]), "live");
    expect(state.items).toContainEqual(snapshot);
    expect(buildTimelineRows(state, () => undefined)).toEqual([
      { kind: "item", key: timelineItemKey(reply), item: reply },
    ]);
  }

  const saved = checkpoint("saved", 2, "completed", true);
  const failure = checkpoint("failure", 3, "failed");
  const state = openTimelineWindow(timelineWindow([reply, saved, failure]), "live");
  expect(buildTimelineRows(state, () => undefined)).toMatchObject([
    { kind: "item", item: reply },
    { kind: "changes", changes: { item: saved, fileCount: 1, additions: 2, deletions: 1 } },
    { kind: "trace", items: [failure] },
  ]);
});

it("propagates directional fromModelLabel and active compacting status into handoff rows", () => {
  const handoff = timelineItem("handoff-dir", 1, firstBinding);
  const runningCompaction = timelineItem("compaction-live", 2, firstBinding);
  const switchedMessage = timelineItem("user-switch", 3, secondBinding, { type: "user_message" });
  if (switchedMessage.item.type !== "user_message") throw new Error("Expected user_message");
  const provider = ProviderInstanceId.make("provider");

  const state = openTimelineWindow(
    timelineWindow([
      {
        ...handoff,
        item: {
          ...turnItemBase("handoff-dir", 1, firstBinding),
          type: "handoff",
          contextHandoffId: ContextHandoffId.make("handoff-dir"),
          fromProviderThreadIds: [],
          toProviderThreadId: ProviderThreadId.make("next-session"),
          fromProviderInstanceIds: [provider],
          fromModelSelections: [{ instanceId: provider, model: "claude-opus-4-6" }],
          toProviderInstanceId: provider,
          toModel: "claude-sonnet-4-5",
          strategy: "manual_context",
        },
      },
      {
        ...runningCompaction,
        item: {
          ...turnItemBase("compaction-live", 2, firstBinding),
          status: "running",
          type: "compaction",
          driver: null,
        },
      },
      {
        ...switchedMessage,
        item: {
          ...switchedMessage.item,
          modelSwitch: {
            from: { instanceId: provider, model: "claude-sonnet-4-5" },
            to: { instanceId: provider, model: "gpt-5.4" },
          },
        },
      },
    ]),
    "live",
  );

  const handoffRows = buildTimelineRows(state, () => undefined).filter(
    (row) => row.kind === "handoff",
  );
  expect(handoffRows).toMatchObject([
    {
      handoff: {
        kind: "model-switch",
        fromModelLabel: "claude-opus-4-6",
        modelLabel: "claude-sonnet-4-5",
      },
    },
    {
      handoff: {
        kind: "compaction",
        status: "running",
      },
    },
    { handoff: { kind: "segment-switch" } },
    {
      handoff: {
        kind: "model-switch",
        fromModelLabel: "claude-sonnet-4-5",
        modelLabel: "gpt-5.4",
      },
    },
  ]);
});

it("folds consecutive tool items of one run into a single trace row keyed by its first item", () => {
  const question = timelineItem("question", 1, firstBinding, { type: "user_message" });
  const tool = (id: string, displayOrder: number) => ({
    ...timelineItem(id, displayOrder),
    item: {
      ...turnItemBase(id, displayOrder),
      type: "command_execution" as const,
      input: `run ${id}`,
      output: "",
    },
  });
  const read = tool("read", 2);
  const build = tool("build", 3);
  const reply = timelineItem("reply", 4);
  const followUp = tool("follow-up", 5);
  const rows = buildTimelineRows(
    openTimelineWindow(timelineWindow([question, read, build, reply, followUp]), "live"),
    () => undefined,
  );
  expect(rows.map((row) => row.kind)).toEqual(["item", "trace", "item", "trace"]);
  const trace = rows[1]!;
  expect(trace).toMatchObject({ kind: "trace", key: `trace:${timelineItemKey(read)}` });
  expect(trace.kind === "trace" ? trace.items : []).toEqual([read, build]);
  expect(displayRowContainsItem(trace, timelineItemKey(build))).toBe(true);
  expect(displayRowContainsItem(trace, timelineItemKey(reply))).toBe(false);
});

it("emits inline fork-anchor rows and groups parallel worker_dispatch anchors by binding", () => {
  const reply = timelineItem("reply", 1, firstBinding);
  const state = openTimelineWindow(
    timelineWindow([reply], {
      anchorsInWindow: [
        {
          anchorId: AnchorId.make("anchor-fork"),
          conversationId: reply.conversationId,
          bindingId: firstBinding,
          threadId: reply.threadId,
          projectId: null,
          turnItemId: reply.turnItemId,
          displayOrder: reply.displayOrder,
          kind: "fork_cut_point",
          title: "Explore alternate architecture",
          anchoredAt: reply.createdAt,
          forkConversationId: ConversationId.make("conv-fork-1"),
          forkBindingId: BindingId.make("binding-fork-1"),
          forkThreadId: ThreadId.make("thread-fork-1"),
          botId: BotId.make("bot-alpha"),
          forkProjectId: null,
          originCutRunId: reply.runId,
          mode: "native_fork",
          status: "active",
        },
        {
          anchorId: AnchorId.make("anchor-worker-1"),
          conversationId: reply.conversationId,
          bindingId: firstBinding,
          threadId: reply.threadId,
          projectId: null,
          turnItemId: reply.turnItemId,
          displayOrder: reply.displayOrder,
          kind: "worker_dispatch",
          title: "Audit tests",
          anchoredAt: reply.createdAt,
          workItemId: WorkItemId.make("work-1"),
          responsibleBotId: BotId.make("bot-alpha"),
          workStatus: "running",
          waitingReason: null,
        },
        {
          anchorId: AnchorId.make("anchor-worker-2"),
          conversationId: reply.conversationId,
          bindingId: firstBinding,
          threadId: reply.threadId,
          projectId: null,
          turnItemId: reply.turnItemId,
          displayOrder: reply.displayOrder,
          kind: "worker_dispatch",
          title: "Check lint",
          anchoredAt: reply.createdAt,
          workItemId: WorkItemId.make("work-2"),
          responsibleBotId: BotId.make("bot-alpha"),
          workStatus: "completed",
          waitingReason: null,
        },
      ],
    }),
    "live",
  );
  const rows = buildTimelineRows(state, () => undefined);
  expect(rows.map((row) => row.kind)).toEqual(["item", "fork-anchor", "worker-group"]);
  const workerRow = rows[2]!;
  expect(workerRow.kind).toBe("worker-group");
  if (workerRow.kind === "worker-group") {
    expect(workerRow.bindingId).toBe(firstBinding);
    expect(workerRow.anchors).toHaveLength(2);
  }
});

it("does not announce partial file writes or synthesize zero counts for missing line totals", () => {
  const file = (id: string, index: number, complete: boolean, additions?: number) => ({
    ...timelineItem(id, index),
    item: {
      ...turnItemBase(id, index, firstBinding, complete ? {} : { completedAt: null }),
      type: "file_change" as const,
      fileName: "src/test.ts",
      ...(additions === undefined ? {} : { additions }),
      deletions: 2,
    },
  });
  const partial = file("pending", 0, false, 6);
  const changes = (rows: readonly ReturnType<typeof file>[]) =>
    buildTimelineRows(openTimelineWindow(timelineWindow(rows), "live"), () => undefined).filter(
      (row) => row.kind === "changes",
    );
  expect(changes([partial])).toEqual([]);
  const known = file("known", 1, true, 3);
  const missing = file("missing", 2, true);
  expect(changes([partial, known, missing])).toMatchObject([
    {
      changes: {
        fileCount: 1,
        additions: null,
        deletions: 4,
        files: [{ source: missing, additions: null, deletions: 4 }],
      },
    },
  ]);
});

import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  ThreadId,
  TurnItemId,
  AnchorId,
  BindingId,
  ConversationId,
  EntityVersion,
} from "@exodus/contracts/protocol/identity";
import {
  ChapterAnchor,
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  CompactionId,
  ForkAnchorL1,
  TimelineWindowCursor,
  WorkerDispatchAnchorL1,
  type TimelineRulerResponse,
  type TimelineWindowAroundResponse,
} from "@exodus/contracts/conversation";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  createTimelineQueryInvoker,
  makeChapterCreateMarkEnvelope,
  makeChapterDeleteMarkEnvelope,
  makeChapterRenameMarkEnvelope,
  makeTimelineRulerRequest,
  makeTimelineSearchRequest,
  makeTimelineWindowAroundAnchorRequest,
  makeTimelineWindowAroundTurnItemRequest,
  makeTimelineWindowPageRequest,
  type TimelineQueryRpcFailure,
} from "../../../src/conversation/timeline/envelopes.ts";
import { foldDomainProjectionStream } from "../../../src/protocol/projection/projectionReducer.ts";
import {
  isChapterAnchorDeletable,
  isChapterAnchorRenamable,
  selectActiveChapterAnchorForDisplayOrder,
  selectAnchorsForWindow,
  selectChapterAnchorsForConversation,
  selectChapterHeadingsOnly,
  selectForkCutPointAnchors,
  selectRulerBucketAtOffset,
  selectWorkerDispatchAnchors,
} from "../../../src/conversation/timeline/selectors.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeAnchor = Schema.decodeUnknownSync(ChapterAnchor);
const decodeForkAnchor = Schema.decodeSync(ForkAnchorL1);
const decodeWorkerAnchor = Schema.decodeSync(WorkerDispatchAnchorL1);

const CONV_1 = ConversationId.make("conv-1");
const CONV_2 = ConversationId.make("conv-2");
const BIND_1 = BindingId.make("bind-1");
const THREAD_1 = ThreadId.make("thread-1");

describe("Exodus client-runtime timeline", () => {
  it.effect("builds chapter command envelopes and timeline query requests cleanly", () =>
    Effect.gen(function* () {
      const dispatch = createExodusDispatchCommand(
        Atom.runtime(
          Layer.effect(
            EnvironmentRegistry.EnvironmentRegistry,
            Effect.die("Only validates chapter dispatch metadata"),
          ),
        ),
      );
      const createEnv = makeChapterCreateMarkEnvelope({
        requestId: "req-c",
        conversationId: CONV_1,
        bindingId: BIND_1,
        turnItemId: TurnItemId.make("item-4"),
        title: "Refactor boundary",
      });
      expect(dispatch.requiredScopes(createEnv)).toEqual([AuthOrchestrationOperateScope]);
      expect(createEnv.command).toBe(ChapterCreateMarkCommand);
      expect("expectedVersion" in createEnv).toBe(false);

      const renameEnv = makeChapterRenameMarkEnvelope({
        requestId: "req-r",
        anchorId: AnchorId.make("anchor-1"),
        title: "Renamed mark",
        expectedVersion: EntityVersion.make(2),
      });
      expect(renameEnv.command).toBe(ChapterRenameMarkCommand);
      expect("expectedVersion" in renameEnv).toBe(false);
      expect(renameEnv.payload.expectedVersion).toBe(2);

      const deleteEnv = makeChapterDeleteMarkEnvelope({
        requestId: "req-d",
        anchorId: AnchorId.make("anchor-1"),
        expectedVersion: EntityVersion.make(3),
      });
      expect(deleteEnv.command).toBe(ChapterDeleteMarkCommand);

      const cursor = TimelineWindowCursor.make("opaque-cursor-1");

      const recordedCalls: Array<{ method: string; payload: unknown }> = [];
      const invoker = createTimelineQueryInvoker<TimelineQueryRpcFailure>((method, payload) => {
        recordedCalls.push({ method, payload });
        return Effect.succeed({ ok: true } as never);
      });
      yield* invoker.ruler(makeTimelineRulerRequest({ conversationId: CONV_1, bucketCount: 32 }));
      yield* invoker.windowAround(
        makeTimelineWindowAroundAnchorRequest({
          conversationId: CONV_1,
          anchorId: AnchorId.make("anchor-1"),
          beforeCount: 5,
          afterCount: 5,
        }),
      );
      yield* invoker.windowAround(
        makeTimelineWindowAroundTurnItemRequest({
          conversationId: CONV_1,
          bindingId: BIND_1,
          turnItemId: TurnItemId.make("item-12"),
        }),
      );
      yield* invoker.windowAround(
        makeTimelineWindowPageRequest({
          conversationId: CONV_1,
          cursor,
          direction: "older",
          limit: 20,
        }),
      );
      yield* invoker.search(
        makeTimelineSearchRequest({
          conversationId: CONV_1,
          query: "obsidian",
          from: IsoDateTime.make("2026-11-01T00:00:00.000Z"),
          to: IsoDateTime.make(timestamp),
          bindingId: BIND_1,
          order: "chronological",
        }),
      );

      expect(recordedCalls.at(-1)?.payload).toEqual({
        conversationId: CONV_1,
        query: "obsidian",
        from: "2026-11-01T00:00:00.000Z",
        to: timestamp,
        bindingId: BIND_1,
        order: "chronological",
      });

      expect(recordedCalls.map((call) => call.method)).toEqual([
        EXODUS_TIMELINE_QUERY_METHODS.ruler,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.windowAround,
        EXODUS_TIMELINE_QUERY_METHODS.search,
      ]);
    }),
  );

  it("selects ordered anchors, filters headings vs compaction hints, and resolves ruler offsets", () => {
    const anchorUser = decodeAnchor({
      anchorId: "anchor-user",
      conversationId: CONV_1,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-2",
      kind: "user_mark",
      title: "Initial design",
      projectId: null,
      displayOrder: 2,
      anchoredAt: timestamp,
      metadata: {},
      deletedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const anchorSwitch = decodeAnchor({
      anchorId: "anchor-switch",
      conversationId: CONV_1,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-10",
      kind: "project_switch",
      title: "Project Alpha",
      projectId: ProjectId.make("proj-alpha"),
      displayOrder: 10,
      anchoredAt: timestamp,
      metadata: {},
      deletedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const anchorHint = decodeAnchor({
      anchorId: "anchor-hint",
      conversationId: CONV_1,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-15",
      kind: "compaction_hint",
      title: "Context compacted",
      projectId: ProjectId.make("proj-alpha"),
      displayOrder: 15,
      anchoredAt: timestamp,
      metadata: { compactionId: CompactionId.make("compact-1") },
      deletedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const anchorOtherConv = decodeAnchor({
      anchorId: "anchor-other",
      conversationId: CONV_2,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-1",
      kind: "user_mark",
      title: "Other conversation",
      projectId: null,
      displayOrder: 1,
      anchoredAt: timestamp,
      metadata: {},
      deletedAt: null,
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    const state = foldDomainProjectionStream([
      decodeStreamItem({
        kind: "snapshot",
        page: 0,
        last: true,
        snapshot: {
          cursor: decodeCursor({ streamId: "s-1", sequence: 1 }),
          bots: [],
          grants: [],
          conversations: [],
          bindings: [],
          currentBindings: [],
          chapterAnchors: [anchorHint, anchorSwitch, anchorUser, anchorOtherConv],
        },
      }),
    ]);

    const anchors = selectChapterAnchorsForConversation(state, CONV_1);
    expect(anchors.map((a) => a.anchorId)).toEqual(["anchor-user", "anchor-switch", "anchor-hint"]);
    expect(selectChapterHeadingsOnly(state, CONV_1).map((a) => a.anchorId)).toEqual([
      "anchor-user",
      "anchor-switch",
    ]);
    expect(selectActiveChapterAnchorForDisplayOrder(anchors, 12)?.anchorId).toBe("anchor-switch");
    expect(selectActiveChapterAnchorForDisplayOrder(anchors, 0)).toBeNull();

    expect(isChapterAnchorRenamable(anchorUser)).toBe(true);
    expect(isChapterAnchorDeletable(anchorUser)).toBe(true);
    expect(isChapterAnchorRenamable(anchorSwitch)).toBe(true);
    expect(isChapterAnchorDeletable(anchorSwitch)).toBe(false);
    expect(isChapterAnchorRenamable(anchorHint)).toBe(false);
    expect(isChapterAnchorDeletable(anchorHint)).toBe(false);

    const ruler: TimelineRulerResponse = {
      conversationId: CONV_1,
      snapshotVersion: 4,
      totalVisibleTurns: 20,
      anchors,
      buckets: [
        {
          bucketIndex: 0,
          startOffset: 0,
          endOffset: 0.5,
          startDisplayOrder: 0,
          endDisplayOrder: 9,
          turnCount: PositiveInt.make(10),
          representativeAnchorId: AnchorId.make("anchor-user"),
          representativeBindingId: BIND_1,
          representativeThreadId: THREAD_1,
          representativeTurnItemId: TurnItemId.make("item-2"),
          projectIds: [],
        },
        {
          bucketIndex: 1,
          startOffset: 0.5,
          endOffset: 1,
          startDisplayOrder: 10,
          endDisplayOrder: 19,
          turnCount: PositiveInt.make(10),
          representativeAnchorId: AnchorId.make("anchor-switch"),
          representativeBindingId: BIND_1,
          representativeThreadId: THREAD_1,
          representativeTurnItemId: TurnItemId.make("item-10"),
          projectIds: [ProjectId.make("proj-alpha")],
        },
      ],
    };
    expect(selectRulerBucketAtOffset(ruler, 0.25)?.bucketIndex).toBe(0);
    expect(selectRulerBucketAtOffset(ruler, 0.75)?.bucketIndex).toBe(1);
    expect(selectRulerBucketAtOffset(ruler, 2)?.bucketIndex).toBe(1);

    const forkAnchor = decodeForkAnchor({
      anchorId: "fork-cut:conv-fork-1",
      conversationId: CONV_1,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-5",
      kind: "fork_cut_point",
      title: "Branch exploration",
      projectId: null,
      displayOrder: 5,
      anchoredAt: timestamp,
      forkConversationId: "conv-fork-1",
      forkBindingId: "bind-fork-1",
      forkThreadId: "thread-fork-1",
      botId: "bot-1",
      forkProjectId: null,
      originCutRunId: "run-5",
      mode: "native_fork",
      status: "active",
    });
    const workerAnchor = decodeWorkerAnchor({
      anchorId: "worker-dispatch:work-1",
      conversationId: CONV_1,
      bindingId: BIND_1,
      threadId: THREAD_1,
      turnItemId: "item-8",
      kind: "worker_dispatch",
      title: "Background audit",
      projectId: "proj-alpha",
      displayOrder: 8,
      anchoredAt: timestamp,
      workItemId: "work-1",
      responsibleBotId: "bot-1",
      workStatus: "running",
      waitingReason: null,
    });
    const windowResponse: TimelineWindowAroundResponse = {
      conversationId: CONV_1,
      snapshotVersion: 4,
      totalVisibleTurns: 20,
      anchor: forkAnchor,
      targetDisplayOrder: 5,
      items: [],
      anchorsInWindow: [...anchors, forkAnchor, workerAnchor],
      olderCursor: null,
      newerCursor: null,
      hasOlder: false,
      hasNewer: false,
    };
    const windowAnchors = selectAnchorsForWindow(windowResponse);
    expect(selectForkCutPointAnchors(windowAnchors).map((a) => a.forkConversationId)).toEqual([
      "conv-fork-1",
    ]);
    expect(selectWorkerDispatchAnchors(windowAnchors).map((a) => a.workItemId)).toEqual(["work-1"]);
    expect(selectActiveChapterAnchorForDisplayOrder(windowAnchors, 12)?.anchorId).toBe(
      "anchor-switch",
    );
  });
});

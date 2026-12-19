import { encodeRunPayload } from "../../../../../src/execution/kernel/executionRecords.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  ModelSelection,
  OrchestrationV2AppThread,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Tracer from "effect/Tracer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../../../../src/platform/sqlite/Sqlite.ts";
import {
  encodeRunAttemptPayload,
  encodeThreadPayload,
  encodeTurnItemPayload,
} from "../../../../../src/execution/engine/projection/codecs.ts";
import {
  isProjectionStoreReadError,
  ProjectionStoreThreadNotFoundError,
  type ProjectionStoreV2Error,
} from "../../../../../src/execution/engine/projection/errors.ts";
import { makeLocalTimeline } from "../../../../../src/execution/engine/projection/timeline/localTimeline.ts";
import {
  makeTimelineIndex,
  TIMELINE_INDEX_CACHE_LIMIT,
} from "../../../../../src/execution/engine/projection/timeline/timelineIndex.ts";
import { inheritedRunFork } from "../../../../../src/execution/engine/projection/timeline/timelineVisibility.ts";

const now = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");
const nowIso = DateTime.formatIso(now);
const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const providerInstanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection: ModelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
};

const traceSqlStatements = () => {
  const spans: Array<string> = [];
  const tracer = Tracer.make({
    span(options) {
      spans.push(options.name);
      return new Tracer.NativeSpan(options);
    },
  });
  return { spans, tracer };
};

interface SeedThreadRecord {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
}

const seedTables = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  records: ReadonlyArray<SeedThreadRecord>,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  events: ReadonlyArray<{ readonly threadId: ThreadId; readonly sequence: number }> = [],
) {
  for (const record of records) {
    const t = record.thread;
    const threadJson = yield* encodeThreadPayload(t);
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id,
        runtime_mode, interaction_mode, active_provider_thread_id,
        created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (
        ${t.id}, ${t.projectId}, ${t.title}, ${t.providerInstanceId}, ${t.providerInstanceId},
        ${t.runtimeMode}, ${t.interactionMode}, ${t.activeProviderThreadId},
        ${DateTime.formatIso(t.createdAt)}, ${DateTime.formatIso(t.updatedAt)}, NULL,
        ${t.deletedAt === null ? null : DateTime.formatIso(t.deletedAt)}, ${threadJson}
      )
    `;
    for (const run of record.runs) {
      const runJson = yield* encodeRunPayload(run);
      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, provider_instance_id, provider_thread_id,
          status, requested_at, completed_at, payload_json
        ) VALUES (
          ${run.id}, ${run.threadId}, ${run.ordinal}, ${run.providerInstanceId},
          ${run.providerInstanceId}, ${run.providerThreadId}, ${run.status},
          ${DateTime.formatIso(run.requestedAt)},
          ${run.completedAt === null ? null : DateTime.formatIso(run.completedAt)}, ${runJson}
        )
      `;
    }
    for (const attempt of record.attempts) {
      const attemptJson = yield* encodeRunAttemptPayload(attempt);
      yield* sql`
        INSERT INTO orchestration_v2_projection_run_attempts (
          attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider,
          provider_instance_id, provider_thread_id, provider_turn_id, status, payload_json
        ) VALUES (
          ${attempt.id}, ${t.id}, ${attempt.runId}, ${attempt.attemptOrdinal},
          ${attempt.rootNodeId}, ${driver}, ${attempt.providerInstanceId},
          ${attempt.providerThreadId}, ${attempt.providerTurnId}, ${attempt.status},
          ${attemptJson}
        )
      `;
    }
  }
  for (const item of items) {
    const itemJson = yield* encodeTurnItemPayload(item);
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items (
        turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
        parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output
      ) VALUES (
        ${item.id}, ${item.threadId}, ${item.runId}, ${item.nodeId}, ${item.providerThreadId},
        ${item.providerTurnId}, ${item.parentItemId}, ${item.ordinal}, ${item.type}, ${item.status},
        ${DateTime.formatIso(item.updatedAt)}, ${itemJson}, 0
      )
    `;
  }
  for (const event of events) {
    yield* sql`
      INSERT INTO exodus_domain_events (
        event_id, sequence, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`event:${event.threadId}:${event.sequence}`}, ${event.sequence}, 'thread',
        ${event.threadId}, ${event.sequence}, 'turn-item.updated', ${nowIso}, 'user', '{}', '{}', 2
      )
    `;
  }
});

function createHarness(
  sql: SqlClient.SqlClient,
  recordsById: ReadonlyMap<ThreadId, SeedThreadRecord>,
) {
  const readThreadRecords = <K extends "runs" | "attempts">(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
  ): Effect.Effect<Pick<OrchestrationV2ThreadProjection, "thread" | K>, ProjectionStoreV2Error> => {
    const record = recordsById.get(threadId);
    if (record === undefined) {
      return Effect.fail(new ProjectionStoreThreadNotFoundError({ threadId }));
    }
    return Effect.succeed({
      thread: record.thread,
      ...(fields.includes("runs" as K) ? { runs: [...record.runs] } : {}),
      ...(fields.includes("attempts" as K) ? { attempts: [...record.attempts] } : {}),
    } as Pick<OrchestrationV2ThreadProjection, "thread" | K>);
  };

  const findThreadLineage = (threadId: ThreadId) => {
    const record = recordsById.get(threadId);
    if (record === undefined || record.thread.deletedAt !== null) {
      return Effect.succeed(null);
    }
    const fork = inheritedRunFork(record.thread);
    return Effect.succeed({
      id: record.thread.id,
      projectId: record.thread.projectId,
      createdAt: record.thread.createdAt,
      parentThreadId: record.thread.lineage.parentThreadId,
      fork: fork === null ? null : { threadId: fork.threadId, runId: fork.runId },
    });
  };

  const timelineIndex = makeTimelineIndex({
    sql,
    readThreadRecords,
    findThreadLineage,
  });
  const localTimeline = makeLocalTimeline({
    sql,
    timelineIndex,
    readThreadRecords,
  });
  return { timelineIndex, localTimeline };
}

function makeThread(
  id: string,
  projectId = projectA,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: id,
    providerInstanceId,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeRun(
  threadId: ThreadId,
  id: string,
  ordinal: number,
  status: OrchestrationV2Run["status"] = "completed",
): OrchestrationV2Run {
  return {
    id: RunId.make(id),
    threadId,
    ordinal,
    providerInstanceId,
    modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make(`msg:${id}`),
    rootNodeId: NodeId.make(`node:${id}`),
    activeAttemptId: null,
    status,
    requestedAt: now,
    startedAt: now,
    completedAt: status === "queued" ? null : now,
    checkpointId: null,
    contextHandoffId: null,
  };
}

function makeMessageItem(
  threadId: ThreadId,
  id: string,
  runId: RunId | null,
  ordinal: number,
  inputIntent: "turn_start" | "queued_turn" = "turn_start",
): Extract<OrchestrationV2TurnItem, { type: "user_message" }> {
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: runId === null ? null : NodeId.make(`node:${runId}`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed",
    title: id,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: MessageId.make(`msg:${id}`),
    inputIntent,
    text: id,
    attachments: [],
  };
}

describe("localTimeline and timelineIndex", () => {
  it.effect("maintains LRU eviction at TIMELINE_INDEX_CACHE_LIMIT and invalidates fork trees", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const totalThreads = TIMELINE_INDEX_CACHE_LIMIT + 1;
      const records = new Map<ThreadId, SeedThreadRecord>();
      const items: Array<OrchestrationV2TurnItem> = [];
      const events: Array<{ readonly threadId: ThreadId; readonly sequence: number }> = [];

      const threadIds: Array<ThreadId> = [];
      for (let i = 0; i < totalThreads; i++) {
        const thread = makeThread(`thread:lru:${i}`);
        threadIds.push(thread.id);
        const run = makeRun(thread.id, `run:lru:${i}`, 1);
        records.set(thread.id, { thread, runs: [run], attempts: [] });
        items.push(makeMessageItem(thread.id, `item:lru:${i}`, run.id, 0));
        events.push({ threadId: thread.id, sequence: i + 1 });
      }
      const rootId = threadIds[0]!;
      const forkChild = makeThread("thread:lru:fork-child", projectA, {
        lineage: {
          parentThreadId: rootId,
          relationshipToParent: "fork",
          rootThreadId: rootId,
        },
        forkedFrom: { type: "run", threadId: rootId, runId: RunId.make("run:lru:0") },
      });
      records.set(forkChild.id, { thread: forkChild, runs: [], attempts: [] });
      events.push({ threadId: forkChild.id, sequence: totalThreads + 1 });

      yield* seedTables(sql, [...records.values()], items, events);
      const { timelineIndex } = createHarness(sql, records);

      // Populate cache slots 0..TIMELINE_INDEX_CACHE_LIMIT - 1.
      for (let i = 0; i < TIMELINE_INDEX_CACHE_LIMIT; i++) {
        yield* timelineIndex.readSnapshotTimelineIndex(threadIds[i]!, false);
      }

      // Refresh slot 0 so slot 1 becomes the LRU victim.
      const refreshTrace = traceSqlStatements();
      yield* timelineIndex
        .readSnapshotTimelineIndex(threadIds[0]!, false)
        .pipe(Effect.withTracer(refreshTrace.tracer));
      assert.isFalse(refreshTrace.spans.includes("ProjectionStore.readTimelineIndex"));

      // Reading thread index `TIMELINE_INDEX_CACHE_LIMIT` evicts slot 1.
      yield* timelineIndex.readSnapshotTimelineIndex(threadIds[TIMELINE_INDEX_CACHE_LIMIT]!, false);

      const slot0Trace = traceSqlStatements();
      yield* timelineIndex
        .readSnapshotTimelineIndex(threadIds[0]!, false)
        .pipe(Effect.withTracer(slot0Trace.tracer));
      assert.isFalse(slot0Trace.spans.includes("ProjectionStore.readTimelineIndex"));

      const slot1Trace = traceSqlStatements();
      yield* timelineIndex
        .readSnapshotTimelineIndex(threadIds[1]!, false)
        .pipe(Effect.withTracer(slot1Trace.tracer));
      assert.isTrue(slot1Trace.spans.includes("ProjectionStore.readTimelineIndex"));

      // Cache forkChild and invalidate rootId: forkChild's cached index must also drop.
      yield* timelineIndex.readSnapshotTimelineIndex(forkChild.id, false);
      timelineIndex.invalidateThread(rootId);
      const forkAfterInvalidate = traceSqlStatements();
      yield* timelineIndex
        .readSnapshotTimelineIndex(forkChild.id, false)
        .pipe(Effect.withTracer(forkAfterInvalidate.tracer));
      assert.isTrue(forkAfterInvalidate.spans.includes("ProjectionStore.readTimelineIndex"));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "opens windowed local timeline excluding hidden items and enforces sourceProjects boundaries",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rootThread = makeThread("thread:auth:root", projectA);
        const rootRun = makeRun(rootThread.id, "run:auth:root:1", 1);
        const queuedRun = makeRun(rootThread.id, "run:auth:root:queued", 2, "queued");
        const rolledBackRun = makeRun(rootThread.id, "run:auth:root:rewound", 3, "rolled_back");

        // Intermediate fork lives in projectB (denied for a projectA-only read),
        // while leaf fork returns to projectA.
        const midThread = makeThread("thread:auth:mid", projectB, {
          lineage: {
            parentThreadId: rootThread.id,
            relationshipToParent: "fork",
            rootThreadId: rootThread.id,
          },
          forkedFrom: { type: "run", threadId: rootThread.id, runId: rootRun.id },
        });
        const midRun = makeRun(midThread.id, "run:auth:mid:1", 1);
        const leafThread = makeThread("thread:auth:leaf", projectA, {
          lineage: {
            parentThreadId: midThread.id,
            relationshipToParent: "fork",
            rootThreadId: rootThread.id,
          },
          forkedFrom: { type: "run", threadId: midThread.id, runId: midRun.id },
        });

        const records = new Map<ThreadId, SeedThreadRecord>([
          [
            rootThread.id,
            { thread: rootThread, runs: [rootRun, queuedRun, rolledBackRun], attempts: [] },
          ],
          [midThread.id, { thread: midThread, runs: [midRun], attempts: [] }],
          [leafThread.id, { thread: leafThread, runs: [], attempts: [] }],
        ]);
        const rootItem1 = makeMessageItem(rootThread.id, "item:root:1", rootRun.id, 0);
        const rootQueued = makeMessageItem(
          rootThread.id,
          "item:root:queued",
          queuedRun.id,
          1,
          "queued_turn",
        );
        const rootRewound = makeMessageItem(
          rootThread.id,
          "item:root:rewound",
          rolledBackRun.id,
          2,
        );
        const rootItem2 = makeMessageItem(rootThread.id, "item:root:2", rootRun.id, 3);
        const midItem = makeMessageItem(midThread.id, "item:mid:1", midRun.id, 0);
        const leafItem = makeMessageItem(leafThread.id, "item:leaf:1", null, 0);

        yield* seedTables(
          sql,
          [...records.values()],
          [rootItem1, rootQueued, rootRewound, rootItem2, midItem, leafItem],
          [
            { threadId: rootThread.id, sequence: 1 },
            { threadId: midThread.id, sequence: 2 },
            { threadId: leafThread.id, sequence: 3 },
          ],
        );
        const { localTimeline } = createHarness(sql, records);

        // Local windowed read on rootThread handles hidden items & user turns without full index.
        const local = yield* localTimeline.openLocalTimeline(rootThread.id);
        assert.isNotNull(local);
        assert.isTrue(yield* localTimeline.olderUserTurn(local!, 3));
        const page = yield* localTimeline.getTimelinePage(rootThread.id, {
          view: "messages",
          limit: 10,
        });
        assert.deepEqual(
          page.items.map((row) => [row.position, row.sourceItemId]),
          [
            [0, rootItem1.id],
            [1, rootItem2.id],
          ],
        );

        // Forked thread returns null from openLocalTimeline.
        assert.isNull(yield* localTimeline.openLocalTimeline(leafThread.id));

        // Project mismatch on target fails with ProjectionStoreReadError.
        const deniedTarget = yield* Effect.result(
          localTimeline.getTimelinePage(rootThread.id, {
            limit: 10,
            sourceProjects: new Map([[rootThread.id, projectB]]),
          }),
        );
        assert.isTrue(Result.isFailure(deniedTarget));
        if (Result.isFailure(deniedTarget)) {
          assert.isTrue(isProjectionStoreReadError(deniedTarget.failure));
          if (isProjectionStoreReadError(deniedTarget.failure)) {
            assert.strictEqual(deniedTarget.failure.threadId, rootThread.id);
          }
        }

        // Denied intermediate fork (midThread moved to projectA in client map) is skipped,
        // while authorized rootThread + leafThread remain visible.
        const scopedPage = yield* localTimeline.getTimelinePage(leafThread.id, {
          view: "activity",
          limit: 20,
          sourceProjects: new Map([
            [leafThread.id, projectA],
            [midThread.id, projectA],
            [rootThread.id, projectA],
          ]),
        });
        assert.deepEqual(
          scopedPage.items.map((row) => [row.sourceThreadId, row.sourceItemId]),
          [
            [rootThread.id, rootItem1.id],
            [rootThread.id, rootItem2.id],
            [leafThread.id, leafItem.id],
          ],
        );
      }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

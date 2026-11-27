import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { readOnly } from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";

import { layerReaderDatabase } from "../../../../testkit/sqlite/SqliteRouting.ts";
import { encodeThreadHistoryCursor } from "../../../../../src/execution/engine/history/threadHistoryPaging.ts";
import { encodeThreadPayload, encodeTurnItemPayload } from "../../../../../src/execution/engine/projection/codecs.ts";
import { ProjectionStoreReadError } from "../../../../../src/execution/engine/projection/errors.ts";
import { makeHistoryWindow } from "../../../../../src/execution/engine/projection/timeline/historyWindow.ts";
import { makeLocalTimeline } from "../../../../../src/execution/engine/projection/timeline/localTimeline.ts";
import { makeTimelineIndex } from "../../../../../src/execution/engine/projection/timeline/timelineIndex.ts";

it.effect("reads history payloads from the same SQLite snapshot as the event sequence", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("history-thread");
    const projectId = ProjectId.make("history-project");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const now = DateTime.makeUnsafe("2026-11-01T00:00:00.000Z");
    const nowIso = DateTime.formatIso(now);
    const thread: OrchestrationV2AppThread = {
      id: threadId,
      projectId,
      title: "History",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId,
      modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
        interaction_mode, created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, ${thread.title}, ${providerInstanceId}, ${providerInstanceId},
        ${thread.runtimeMode}, ${thread.interactionMode}, ${nowIso}, ${nowIso},
        ${yield* encodeThreadPayload(thread)}
      )
    `;
    const firstId = TurnItemId.make("older-row");
    const cursorId = TurnItemId.make("cursor-row");
    for (const [id, ordinal, text] of [
      [firstId, 0, "Before the commit"],
      [cursorId, 1, "Cursor"],
    ] as const) {
      const item: OrchestrationV2TurnItem = {
        id,
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        type: "user_message",
        status: "completed",
        title: text,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make(`message:${id}`),
        inputIntent: "turn_start",
        text,
        attachments: [],
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          ${id}, ${threadId}, ${ordinal}, ${item.type}, ${item.status}, ${nowIso},
          ${yield* encodeTurnItemPayload(item)}
        )
      `;
    }
    const appendEvent = (sequence: number) => sql`
      INSERT INTO orchestration_events (
        event_id, sequence, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json, application_event_version
      ) VALUES (
        ${`event:${sequence}`}, ${sequence}, 'thread', ${threadId}, ${sequence},
        'turn-item.updated', ${nowIso}, 'user', '{}', '{}', 2
      )
    `;
    yield* appendEvent(1);

    const records: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "attempts"> = {
      thread,
      runs: [],
      attempts: [],
    };
    const readThreadRecords = <K extends "runs" | "attempts">(
      _threadId: ThreadId,
      _fields: ReadonlyArray<K>,
    ) => Effect.succeed<Pick<OrchestrationV2ThreadProjection, "thread" | K>>(records);
    const timelineIndex = makeTimelineIndex({
      sql,
      readThreadRecords,
      findThreadLineage: () => Effect.succeed(null),
    });
    const { getThreadHistoryPage } = makeHistoryWindow({
      sql,
      localTimeline: makeLocalTimeline({ sql, timelineIndex, readThreadRecords }),
      readSnapshotTimelineIndex: timelineIndex.readSnapshotTimelineIndex,
      controlReadError: (threadId) => (cause) => new ProjectionStoreReadError({ threadId, cause }),
    });
    const cursor = encodeThreadHistoryCursor({
      snapshotSequence: 1,
      sourceThreadId: threadId,
      sourceItemId: cursorId,
      position: 1,
    });
    const readPage = getThreadHistoryPage(threadId, cursor).pipe(readOnly);
    const allowCommit = yield* Deferred.make<void>();
    const writer = yield* Deferred.await(allowCommit).pipe(
      Effect.andThen(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* sql`
              UPDATE orchestration_v2_projection_turn_items
              SET payload_json = json_set(payload_json, '$.text', 'After the commit')
              WHERE turn_item_id = ${firstId}
            `;
            yield* appendEvent(2);
          }),
        ),
      ),
      Effect.forkChild,
    );
    let committed = false;
    const during = yield* readPage.pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        const [query] = statement.compile();
        if (
          committed ||
          !query.includes("SELECT item.thread_id, item.turn_item_id, item.payload_json")
        )
          return Effect.succeed(statement);
        committed = true;
        return Deferred.succeed(allowCommit, undefined).pipe(
          Effect.andThen(Fiber.join(writer).pipe(Effect.orDie)),
          Effect.as(statement),
        );
      }),
    );
    assert.isTrue(committed);
    const after = yield* readPage;
    assert.deepEqual(
      [during, after].map((page) => [
        page.snapshotSequence,
        page.items.map(({ item }) => (item.type === "user_message" ? item.text : item.type)),
      ]),
      [
        [1, ["Before the commit"]],
        [2, ["After the commit"]],
      ],
    );
  }).pipe(Effect.provide(layerReaderDatabase)),
);

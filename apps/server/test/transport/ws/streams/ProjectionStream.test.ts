import { assert, expect, it } from "@effect/vitest";
import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import {
  AutomationReportId,
  ConversationId,
  EventId,
  BindingId,
  ExecutionBindingProjection,
  EnvironmentId,
  ProjectId,
  ThreadId,
  WorkItemId,
  WorkAttemptId,
  DeliveryId,
  ObservationDeliveryId,
  ObservationRuleId,
  PositiveInt,
  ProviderInstanceId,
  BotId,
  EntityVersion,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  RpcScopeAuthorization,
  WsRpcGroup,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_EXTERNAL_MCP_METHODS,
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_PERSONAL_READ_FOLDER_METHODS,
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
} from "@exodus/contracts/protocol/rpc";
import type { ServerProvider } from "@exodus/contracts/host";
import { MainSendCommand } from "@exodus/contracts/conversation";
import { ProjectionCursor } from "@exodus/contracts/protocol/projection";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../../../../src/execution/provider/registry/ProviderRegistry.ts";

import { PolicyEngine } from "../../../../src/access/policy/PolicyEngine.ts";
import * as EventRetention from "../../../../src/platform/sqlite/EventRetention.ts";
import { OrchestrationEventStore } from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { layerReaderDatabase, traceSqlRouting } from "../../../testkit/sqlite/SqliteRouting.ts";
import {
  admissionLayer,
  admitFixture,
  botId,
  envelope,
} from "../../../execution/binding/Admission.testkit.ts";
import { operatorPrincipal } from "../../../access/session/Authorization.testkit.ts";
import {
  CommandHandlers,
  makeCommandDispatch,
} from "../../../../src/composition/runtime/CommandDispatch.ts";
import { makeEvidenceQuery } from "../../../../src/protocol/command/EvidenceQuery.ts";
import {
  createWorkItemWithInitialAttemptInTx,
  markDeliveryUserViewedInTx,
} from "../../../../src/work/item/workStore.ts";
import {
  readWorkAttemptInTx,
  readWorkItemInTx,
  readWorkAttemptProjectionPageInTx,
  readWorkItemPageInTx,
} from "../../../../src/work/item/workReads.ts";
import {
  buildGlobalSnapshotRecipientDeliveriesQuery,
  buildGlobalSnapshotRoomMessagesQuery,
} from "../../../../src/protocol/projection/ProjectionSnapshot.ts";
import { makeProjectionSubscription } from "../../../../src/transport/ws/streams/ProjectionStream.ts";

const testLayer = Layer.merge(admissionLayer, EventRetention.layer).pipe(
  Layer.provideMerge(layerReaderDatabase),
);
const decodeBindingProjection = Schema.decodeUnknownSync(ExecutionBindingProjection);

it.effect(
  "sends a SQLite projection snapshot, streams live deltas, and replays from its cursor",
  () =>
    Effect.gen(function* () {
      const subscribe = yield* makeProjectionSubscription();
      const firstSeen = yield* Deferred.make<void>();
      yield* admitFixture(undefined, { enqueue: false });
      const subscriber = yield* subscribe({ after: null }).pipe(
        Stream.tap((item) =>
          item.kind === "snapshot" ? Deferred.succeed(firstSeen, undefined) : Effect.void,
        ),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* Deferred.await(firstSeen);
      const second = RequestId.make("request:update-bot");
      yield* admitFixture({ ...envelope, requestId: second }, { enqueue: false });
      const [initial, synchronized, next] = yield* Fiber.join(subscriber);
      if (initial?.kind !== "snapshot" || next?.kind !== "delta") {
        return yield* Effect.die("Expected the snapshot and next delta");
      }
      assert.equal(initial.snapshot.bots[0]?.version, 1);
      assert.deepEqual(synchronized, { kind: "synchronized", cursor: initial.snapshot.cursor });
      assert.equal(next.delta.event.requestId, second);
      assert.equal(next.delta.event.change.kind, "upsert");
      const change = next.delta.event.change;
      assert.equal(
        change.kind === "upsert" && change.entity.entity === "bot" && change.entity.value.version,
        EntityVersion.make(2),
      );
      const replay = yield* subscribe({ after: initial.snapshot.cursor }).pipe(
        Stream.take(2),
        Stream.runCollect,
      );
      assert.deepEqual(replay, [next, { kind: "synchronized", cursor: next.delta.cursor }]);
    }).pipe(Effect.provide(testLayer)),
);

it.live("drains a full page of hidden reports before waiting for another live commit", () =>
  Effect.gen(function* () {
    const events = yield* OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const subscribe = yield* makeProjectionSubscription();
    const reportId = AutomationReportId.make("removed-private-report");
    const ruleId = ObservationRuleId.make("private-rule");
    const occurredAt = "2026-11-26T00:00:00.000Z";
    const { eventId, change } = {
      eventId: EventId.make("visible-report-removal"),
      change: {
        kind: "remove",
        key: { entity: "automation_report", reportId },
        version: PositiveInt.make(130),
      },
    } as const;
    const appendBatch = sql.withTransaction(
      events.appendExodusEvents([
        // The deleted private report remains in history and has no visible report row.
        ...Array.from({ length: 129 }, (_, index) => ({
          eventId: EventId.make(`hidden-private-report:${index}`),
          requestId: null,
          occurredAt,
          change: {
            kind: "upsert" as const,
            entity: {
              entity: "automation_report" as const,
              value: {
                kind: "automation_report" as const,
                reportId,
                ruleId,
                deliveryId: ObservationDeliveryId.make("private-delivery"),
                workItemId: null,
                targetConversationId: ConversationId.make("private-main"),
                responsibleBotId: botId,
                author: { kind: "automation" as const, ruleId, label: "Private automation" },
                source: {
                  sourceId: SourceId.make("private-report-source"),
                  revision: Revision.make(1),
                },
                deliveryStatus: "delivered" as const,
                title: "Private report",
                summary: "Private summary",
                evidenceRefs: [],
                withheldReason: null,
                version: EntityVersion.make(index + 1),
                createdAt: occurredAt,
                updatedAt: occurredAt,
              },
            },
          },
        })),
        { eventId, requestId: null, occurredAt, change },
      ]),
    );
    const trace = traceSqlRouting();
    const [delta] = yield* trace.trace(
      subscribe({ after: null }).pipe(
        // Commit before the first live poll. No wakeup is needed to discover this batch.
        Stream.tap((item) => (item.kind === "synchronized" ? appendBatch : Effect.void)),
        Stream.filter((item) => item.kind === "delta"),
        Stream.take(1),
        Stream.runCollect,
        Effect.timeout("5 seconds"),
      ),
    );
    expect(delta).toMatchObject({ kind: "delta", delta: { event: { eventId, change } } });
    const visibilityReads = trace.queries.filter(({ query }) =>
      /^\s*SELECT\s+(?:1|r\.report_id\s+AS\s+reportId)\s+FROM\s+exodus_automation_reports\s+AS\s+r/.test(
        query,
      ),
    );
    expect(visibilityReads).toHaveLength(2);
  }).pipe(Effect.provide(testLayer)),
);

it.live("requires a snapshot when maintenance prunes an earlier cursor or the stream changes", () =>
  Effect.gen(function* () {
    const subscribe = yield* makeProjectionSubscription();
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const maintenance = yield* EventRetention.EventRetention;
    const [empty] = yield* subscribe({ after: null }).pipe(Stream.take(1), Stream.runCollect);
    if (empty?.kind !== "snapshot") return yield* Effect.die("Expected baseline snapshot");
    const { cursor } = empty.snapshot;
    yield* admitFixture(undefined, { enqueue: false });
    yield* admitFixture(
      { ...envelope, requestId: RequestId.make("request:second") },
      { enqueue: false },
    );
    const latest = yield* events.latestExodusSequence;
    yield* sql`
      UPDATE exodus_event_progress SET prune_mark = ${latest}, projected_through = ${latest}, marked_at = '2000-01-01T00:00:00.000Z' WHERE singleton = 1
    `;
    const maintenanceResult = yield* maintenance.pruneEventStore();
    assert.equal(maintenanceResult.deletedEventCount, 1);
    assert.deepEqual(yield* subscribe({ after: cursor }).pipe(Stream.runCollect), [
      { kind: "snapshot_required", reason: "cursor_expired" },
    ]);
    assert.deepEqual(
      yield* subscribe({
        after: ProjectionCursor.make({ ...cursor, streamId: "prior-server" }),
      }).pipe(Stream.runCollect),
      [{ kind: "snapshot_required", reason: "stream_changed" }],
    );
    assert.deepEqual(
      yield* subscribe({
        after: ProjectionCursor.make({ ...cursor, sequence: latest + 1 }),
      }).pipe(Stream.runCollect),
      [{ kind: "snapshot_required", reason: "gap" }],
    );

    const [current] = yield* subscribe({ after: null }).pipe(Stream.take(1), Stream.runCollect);
    assert.equal(
      current?.kind === "snapshot" && current.snapshot.bots[0]?.version,
      EntityVersion.make(2),
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "replays bounded pages and keeps Exodus events out of the native application stream",
  () =>
    Effect.gen(function* () {
      const subscribe = yield* makeProjectionSubscription();
      const events = yield* OrchestrationEventStore;
      yield* admitFixture(undefined, { enqueue: false });
      const [initial] = yield* subscribe({ after: null }).pipe(Stream.take(1), Stream.runCollect);
      if (initial?.kind !== "snapshot") return yield* Effect.die("Expected baseline snapshot");
      const { cursor } = initial.snapshot;
      const [seed] = yield* events.readExodusEventsPage({
        afterSequence: 0,
        throughSequence: cursor.sequence,
        limit: 1,
      });
      if (!seed) return yield* Effect.die("Expected first event");
      yield* events.appendExodusEvents(
        Array.from({ length: 129 }, (_, index) => ({
          ...seed.event,
          eventId: EventId.make(`projection-fixture:${index}`),
        })),
      );
      const items = yield* subscribe({ after: cursor }).pipe(Stream.take(130), Stream.runCollect);
      assert.equal(items[128]?.kind, "delta");
      assert.equal(items[129]?.kind, "synchronized");
      assert.equal(yield* events.latestApplicationSequence, 0);
      assert.deepEqual(
        yield* events
          .readApplicationEvents({
            afterSequence: 0,
            throughSequence: yield* events.latestExodusSequence,
          })
          .pipe(Stream.runCollect),
        [],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("authorizes registered admission, projection, and evidence at the RPC boundary", () =>
  Effect.gen(function* () {
    const subscribe = yield* makeProjectionSubscription();
    const query = yield* makeEvidenceQuery();
    let writes = 0;
    const dispatch = yield* makeCommandDispatch(operatorPrincipal).pipe(
      Effect.provideService(
        CommandHandlers,
        new Map([
          [
            envelope.command,
            () =>
              Effect.sync(() => {
                writes++;
                return { value: [], changes: [], effects: [] };
              }),
          ],
        ]),
      ),
    );
    const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
    assert.isTrue(
      Object.values(EXODUS_WS_METHODS).every((method) => WsRpcGroup.requests.has(method)),
    );
    assert.isTrue(
      Object.values(EXODUS_PERSONA_QUERY_METHODS).every((method) =>
        WsRpcGroup.requests.has(method),
      ),
    );
    const unavailable = () => Effect.fail({ _tag: "internal_fault" as const });
    const handlers = group.toLayer({
      [EXODUS_WS_METHODS.subscribeProjection]: subscribe,
      [EXODUS_WS_METHODS.dispatchCommand]: (envelope) => dispatch(envelope),
      [EXODUS_WS_METHODS.queryEvidence]: query,
      [EXODUS_WS_METHODS.readRemoteWorkerDiff]: unavailable,
      [EXODUS_WS_METHODS.readWorkDetail]: unavailable,
      [EXODUS_WS_METHODS.readWorkHistory]: unavailable,
      [EXODUS_WS_METHODS.readWorkBatch]: unavailable,
      [EXODUS_WS_METHODS.readWorkDeliveryHistory]: unavailable,
      [EXODUS_PERSONAL_READ_FOLDER_METHODS.list]: unavailable,
      [EXODUS_PERSONAL_READ_FOLDER_METHODS.manage]: unavailable,
      [EXODUS_PERSONA_QUERY_METHODS.current]: unavailable,
      [EXODUS_PERSONA_QUERY_METHODS.history]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.ruler]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.search]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.roomHistory]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary]: unavailable,
      [EXODUS_TIMELINE_QUERY_METHODS.sourceRead]: unavailable,
      [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: unavailable,
      [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: unavailable,
      [EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved]: unavailable,
      [EXODUS_RICH_CONTENT_QUERY_METHODS.save]: unavailable,
      [EXODUS_RICH_CONTENT_QUERY_METHODS.reuse]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: () =>
        Stream.fail({ _tag: "internal_fault" as const }),
      [EXODUS_OBSERVATION_QUERY_METHODS.summary]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.history]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.currentFile]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions]: unavailable,
      [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus]: unavailable,
      [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog]: unavailable,
      [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news]: unavailable,
      [EXODUS_PUBLIC_FEED_GRANT_METHOD]: unavailable,
      [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge]: unavailable,
      [EXODUS_INBOX_NOTIFICATION_METHODS.list]: () =>
        Effect.succeed({ kind: "unavailable" as const }),
      [EXODUS_INBOX_NOTIFICATION_METHODS.setArchived]: () =>
        Effect.succeed({ kind: "unavailable" as const }),
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.list]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.get]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.create]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization]: unavailable,
      [EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection]: unavailable,
      [EXODUS_EXTERNAL_MCP_METHODS.list]: unavailable,
      [EXODUS_EXTERNAL_MCP_METHODS.oauth]: unavailable,
      [EXODUS_EXTERNAL_MCP_METHODS.change]: unavailable,
      [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: unavailable,
      [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: () =>
        Stream.fail({ _tag: "internal_fault" as const }),
      [EXODUS_MATTER_METHODS.query]: unavailable,
      [EXODUS_MATTER_METHODS.change]: unavailable,
      [EXODUS_USAGE_QUERY_METHODS.query]: unavailable,
      [EXODUS_USAGE_QUERY_METHODS.export]: unavailable,
      [EXODUS_VOICE_METHODS.synthesize]: unavailable,
      [EXODUS_VOICE_METHODS.cancel]: unavailable,
      [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: unavailable,
      [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: unavailable,
      [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: unavailable,
    });
    const readOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, PolicyEngine.rpc.layer([AuthOrchestrationReadScope]))),
    );
    const [fresh] = yield* readOnly[EXODUS_WS_METHODS.subscribeProjection]({ after: null }).pipe(
      Stream.take(1),
      Stream.runCollect,
    );
    if (fresh?.kind !== "snapshot") return yield* Effect.die("Expected an authorized snapshot");
    const [resume] = yield* readOnly[EXODUS_WS_METHODS.subscribeProjection]({
      after: fresh.snapshot.cursor,
    }).pipe(Stream.take(1), Stream.runCollect);
    expect(resume).toEqual({ kind: "synchronized", cursor: fresh.snapshot.cursor });
    const denied = yield* readOnly[EXODUS_WS_METHODS.queryEvidence]({
      kind: "request",
      requestId: envelope.requestId,
    }).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");
    const deniedCommand = yield* readOnly[EXODUS_WS_METHODS.dispatchCommand](envelope).pipe(
      Effect.flip,
    );
    assert.equal(deniedCommand._tag, "EnvironmentAuthorizationError");
    assert.equal(writes, 0);

    const operator = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          PolicyEngine.rpc.layer([AuthOrchestrationOperateScope, AuthDiagnosticsReadScope]),
        ),
      ),
    );
    const unsupported = yield* operator[EXODUS_WS_METHODS.dispatchCommand]({
      requestId: RequestId.make("request:unsupported"),
      expectedVersion: null,
      command: MainSendCommand,
      payload: { botId, text: "hello" },
    }).pipe(Effect.flip);
    assert.deepEqual(unsupported, { _tag: "configuration_unavailable" });
    const receipt = yield* operator[EXODUS_WS_METHODS.dispatchCommand](envelope);
    assert.deepEqual(receipt.outcome, { kind: "success", value: [] });
    assert.deepEqual(yield* operator[EXODUS_WS_METHODS.dispatchCommand](envelope), receipt);
    assert.equal(writes, 1);
    assert.deepEqual(
      yield* operator[EXODUS_WS_METHODS.queryEvidence]({
        kind: "receipt",
        receiptId: receipt.receiptId,
      }),
      {
        kind: "found",
        requestId: receipt.requestId,
        receiptId: receipt.receiptId,
        attemptId: null,
        receiptOutcome: "success",
        effects: [],
        native: [],
      },
    );

    const noScopes = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, PolicyEngine.rpc.layer([]))),
    );
    const deniedStream = yield* noScopes[EXODUS_WS_METHODS.subscribeProjection]({
      after: null,
    }).pipe(Stream.take(1), Stream.runCollect, Effect.flip);
    assert.equal(deniedStream._tag, "EnvironmentAuthorizationError");
    const deniedReplay = yield* noScopes[EXODUS_WS_METHODS.subscribeProjection]({
      after: fresh.snapshot.cursor,
    }).pipe(Stream.take(1), Stream.runCollect, Effect.flip);
    assert.equal(deniedReplay._tag, "EnvironmentAuthorizationError");
  }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "streams ordinary Worker binding updates at their cursor without rebuilding unrelated history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore;
      const subscribe = yield* makeProjectionSubscription();
      const now = "2026-11-20T00:00:00.000Z";
      const id = BotId.make("bot:binding-delta");
      const conversationId = ConversationId.make("main:binding-delta");
      const projectId = ProjectId.make("project:binding-delta");
      const bindingId = BindingId.make("binding:worker-delta");
      const threadId = ThreadId.make("thread:worker-delta");
      yield* sql`INSERT INTO exodus_bots (bot_id,name,identity_color,lifecycle,version,created_at,updated_at)
      VALUES (${id}, 'Worker owner', 'blue', 'active', 1, ${now}, ${now})`;
      yield* sql`INSERT INTO exodus_conversations (conversation_id,kind,bot_id,room_id,version,created_at,updated_at)
      VALUES (${conversationId}, 'main', ${id}, NULL, 1, ${now}, ${now})`;
      yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId}, 'Worker project', '/fixture', '[]', ${now}, ${now})`;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
      VALUES (${id}, ${projectId}, 'active', 1, ${now}, ${now})`;
      yield* sql`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<300)
      INSERT INTO exodus_execution_bindings (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,invalidation_reason,version,created_at,updated_at)
      SELECT printf('binding:historic:%d',n), ${conversationId}, ${id}, 'ephemeral_worker', 1, NULL, '/fixture',
        printf('thread:historic:%d',n), 'invalidated','cancelled',2,${now},${now} FROM ids`;
      const collect = (after: ProjectionCursor | null) =>
        subscribe({ after }).pipe(
          Stream.takeUntil(
            (item) => item.kind === "synchronized" || item.kind === "snapshot_required",
          ),
          Stream.runCollect,
        );
      const snapshot = yield* collect(null);
      const initial = snapshot.at(-1);
      if (initial?.kind !== "synchronized")
        return yield* Effect.die("Expected synchronized snapshot");
      expect(
        snapshot.flatMap((item) => (item.kind === "snapshot" ? item.snapshot.bindings : [])),
      ).toHaveLength(300);
      const binding = decodeBindingProjection({
        bindingId,
        conversationId,
        botId: id,
        kind: "ephemeral_worker",
        generation: 1,
        projectId,
        threadId,
        status: "valid",
        version: 1,
        invalidationReason: null,
        createdAt: now,
        updatedAt: now,
        workLocationCwd: "/stale-event/placeholder",
      });
      const append = (value: ExecutionBindingProjection, suffix: string) =>
        events.appendExodusEvents([
          {
            eventId: EventId.make(`event:worker-binding-delta:${suffix}`),
            requestId: null,
            occurredAt: now,
            change: { kind: "upsert", entity: { entity: "binding", value } },
          },
        ]);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO exodus_execution_bindings (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
        VALUES (${bindingId},${conversationId},${id},'ephemeral_worker',1,${projectId},'/fixture/live',${threadId},'valid',1,${now},${now})`;
          yield* append(binding, "create");
        }),
      );
      const created = yield* collect(initial.cursor);
      expect(created.map((item) => item.kind)).toEqual(["delta", "synchronized"]);
      const create = created[0];
      if (create?.kind !== "delta") return yield* Effect.die("Expected binding delta");
      expect(create.delta.event.change).toMatchObject({
        kind: "upsert",
        entity: {
          entity: "binding",
          value: { bindingId, version: 1, workLocationCwd: "/fixture/live" },
        },
      });
      expect(create.delta.cursor.sequence).toBe(initial.cursor.sequence + 1);
      const ready = yield* Deferred.make<void>();
      const live = yield* subscribe({ after: create.delta.cursor }).pipe(
        Stream.tap((item) =>
          item.kind === "synchronized" ? Deferred.succeed(ready, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkScoped,
      );
      yield* Deferred.await(ready);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_execution_bindings SET status='invalidated',invalidation_reason='cancelled',version=2 WHERE binding_id=${bindingId}`;
          yield* append(
            {
              ...binding,
              status: "invalidated",
              invalidationReason: "cancelled",
              version: EntityVersion.make(2),
            },
            "finish",
          );
        }),
      );
      yield* events.notifyExodusCommitted;
      const liveItems = yield* Fiber.join(live);
      expect(liveItems.map((item) => item.kind)).toEqual(["synchronized", "delta"]);
      const finished = yield* collect(create.delta.cursor);
      expect(finished.map((item) => item.kind)).toEqual(["delta", "synchronized"]);
      expect(finished[0]).toEqual(liveItems[1]);
      const finish = finished[0];
      if (finish?.kind !== "delta") return yield* Effect.die("Expected completion delta");
      expect(finish.delta.event.change).toMatchObject({
        kind: "upsert",
        entity: { entity: "binding", value: { bindingId, version: 2, workLocationCwd: null } },
      });
      expect(finish.delta.cursor.sequence).toBe(create.delta.cursor.sequence + 1);
      // A stale original version is not replayed with today’s path/status. The old cursor keeps its resync barrier.
      expect(yield* collect(initial.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);

      const remoteId = BindingId.make("binding:remote-worker-delta");
      const remoteThread = ThreadId.make("thread:remote-worker-delta");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO exodus_execution_bindings (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,environment_id,status,version,created_at,updated_at)
        VALUES (${remoteId},${conversationId},${id},'ephemeral_worker',1,${projectId},'remote://peer:fixture',${remoteThread},'peer:fixture','valid',1,${now},${now})`;
          yield* append(
            {
              ...binding,
              bindingId: remoteId,
              threadId: remoteThread,
              workLocationCwd: "/stale-event/remote",
            },
            "remote",
          );
        }),
      );
      const remote = yield* collect(finish.delta.cursor);
      const remoteDelta = remote[0];
      if (remoteDelta?.kind !== "delta")
        return yield* Effect.die("Expected remote Worker identity delta");
      expect(remoteDelta.delta.event.change).toMatchObject({
        kind: "upsert",
        entity: { entity: "binding", value: { bindingId: remoteId, workLocationCwd: null } },
      });
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`UPDATE exodus_bot_project_grants SET status='revoked',revision=2 WHERE bot_id=${id} AND project_id=${projectId}`;
          yield* sql`UPDATE exodus_execution_bindings SET status='invalidated',invalidation_reason='grant_revoked',version=2 WHERE binding_id=${remoteId}`;
          yield* append(
            {
              ...binding,
              bindingId: remoteId,
              threadId: remoteThread,
              status: "invalidated",
              invalidationReason: "grant_revoked",
              version: EntityVersion.make(2),
            },
            "revoke",
          );
        }),
      );
      expect(yield* collect(remoteDelta.delta.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
      expect(yield* collect(finish.delta.cursor)).toEqual([
        { kind: "snapshot_required", reason: "gap" },
      ]);
      const refreshed = (yield* collect(null)).at(-1);
      if (refreshed?.kind !== "synchronized") return yield* Effect.die("Expected fresh snapshot");
      const mainId = BindingId.make("binding:main-delta");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO exodus_execution_bindings (binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
          VALUES (${mainId},${conversationId},${id},'bot_main',1,NULL,'/fixture/main','thread:main-delta','valid',1,${now},${now})`;
          yield* sql`INSERT INTO exodus_current_bindings (binding_id,conversation_id,bot_id,binding_kind,scope_project_id,version,updated_at)
          VALUES (${mainId},${conversationId},${id},'bot_main',NULL,1,${now})`;
          yield* events.appendExodusEvents([
            {
              eventId: EventId.make("event:main-binding-delta"),
              requestId: null,
              occurredAt: now,
              change: {
                kind: "upsert",
                entity: {
                  entity: "current_binding",
                  value: {
                    scope: { kind: "conversation", conversationId },
                    bindingId: mainId,
                    version: EntityVersion.make(1),
                    updatedAt: now,
                  },
                },
              },
            },
          ]);
        }),
      );
      // A proved current Main pointer now has a bounded queue replacement rather than a
      // whole snapshot. The reducer still resynchronizes if the target binding is absent.
      const main = yield* collect(refreshed.cursor);
      expect(main.map((item) => item.kind)).toEqual(["main_queue_delta", "synchronized"]);
      expect(main[0]).toMatchObject({ binding: { bindingId: mainId }, executionRuns: [] });
    }).pipe(Effect.provide(testLayer)),
);

it.effect("restores published remote Work placement without exposing receipt-only results", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const subscribe = yield* makeProjectionSubscription();
    const now = "2026-11-20T00:00:00.000Z";
    const id = BotId.make("bot:placement");
    const conversationId = ConversationId.make("main:placement");
    const originBinding = BindingId.make("binding:origin");
    yield* sql`INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      VALUES (${id}, 'Fixture', 'blue', 'active', 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
      VALUES (${conversationId}, 'main', ${id}, NULL, 1, ${now}, ${now})`;
    yield* sql`INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at) VALUES
      (${originBinding}, ${conversationId}, ${id}, 'bot_main', 1, NULL, '/fixture', 'thread:main', 'valid', 1, ${now}, ${now})`;
    const collect = (after: ProjectionCursor | null) =>
      subscribe({ after }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
      );
    const [initial] = yield* collect(null);
    if (initial?.kind !== "snapshot") return yield* Effect.die("Expected a snapshot");
    const create = (name: string) =>
      Effect.gen(function* () {
        const workItemId = WorkItemId.make(`work:${name}`);
        const attemptId = WorkAttemptId.make(`attempt:${name}`);
        const bindingId = BindingId.make(`binding:${name}`);
        const childThreadId = ThreadId.make(`thread:${name}`);
        yield* sql`INSERT INTO exodus_execution_bindings (binding_id, conversation_id, bot_id, kind, generation,
        project_id, cwd, thread_id, status, version, created_at, updated_at) VALUES
        (${bindingId}, ${conversationId}, ${id}, 'ephemeral_worker', 1, NULL, '/fixture', ${childThreadId}, 'valid', 1, ${now}, ${now})`;
        const created = yield* createWorkItemWithInitialAttemptInTx({
          workItemId,
          attemptId,
          goal: "Report status",
          completionCondition: "Status received",
          origin: {
            conversationId,
            bindingId: originBinding,
            messageId: null,
            initiator: { kind: "bot", botId: id },
            audience: { kind: "bot_private", botId: id },
          },
          responsibleBotId: id,
          projectId: null,
          targetEnvironmentId: EnvironmentId.make("peer:fixture"),
          remoteProjectId: ProjectId.make("project:fixture"),
          workspaceStrategy: "worktree",
          dispatchReceiptKey: `remote-worker:${attemptId}`,
          completionWake: "never",
          bindingId,
          childThreadId,
          launchMode: "idle_standalone",
          parentRunId: null,
          delegatedTaskId: null,
          now,
        });
        yield* events.appendExodusEvents(
          created.changes.map((change, index) => ({
            eventId: EventId.make(`placement:${name}:${index}`),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
        return created;
      });
    const ready = yield* Deferred.make<void>();
    const live = yield* subscribe({ after: null }).pipe(
      Stream.tap((entry) =>
        entry.kind === "synchronized" ? Deferred.succeed(ready, undefined) : Effect.void,
      ),
      Stream.filter(
        (entry) =>
          entry.kind === "snapshot_required" ||
          (entry.kind === "delta" &&
            entry.delta.event.change.kind === "upsert" &&
            ["work_item", "work_attempt"].includes(entry.delta.event.change.entity.entity)),
      ),
      Stream.take(4),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const z = yield* create("z");
    const a = yield* create("a");
    yield* events.notifyExodusCommitted;
    yield* sql`INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES (${id}, 'project:fixture', 'active', 1, ${now}, ${now})`;
    yield* sql`UPDATE exodus_execution_bindings SET project_id = 'project:fixture',
      environment_id = 'peer:fixture', cwd = 'remote://peer:fixture' WHERE binding_id = 'binding:z'`;
    const replay = yield* subscribe({ after: initial.snapshot.cursor }).pipe(Stream.runCollect);
    expect(replay).toEqual([{ kind: "snapshot_required", reason: "gap" }]);
    const delta = (yield* Fiber.join(live)).flatMap((entry) =>
      entry.kind === "delta" && entry.delta.event.change.kind === "upsert"
        ? [entry.delta.event.change.entity.value]
        : [],
    );
    const receiptOnly = {
      environmentId: "peer:fixture",
      remoteProjectId: null,
      bindingId: null,
      threadId: null,
      runId: null,
      diffRef: null,
      commitRef: null,
      resultText: "receipt-only result",
      usage: null,
    };
    yield* sql`UPDATE exodus_work_attempts SET remote_run_json = ${JSON.stringify(receiptOnly)}
      WHERE attempt_id = ${z.attempt.attemptId}`;
    const restored = (yield* collect(null)).filter((entry) => entry.kind === "snapshot");
    expect(
      restored
        .flatMap(({ snapshot }) => snapshot.bindings)
        .filter((binding) => binding.kind === "ephemeral_worker")
        .map((binding) => binding.workLocationCwd),
    ).toEqual([null, null]);
    const items = restored.flatMap(({ snapshot }) => snapshot.workItems ?? []);
    const attempts = restored.flatMap(({ snapshot }) => snapshot.workAttempts ?? []);
    expect(delta).toEqual([z.workItem, z.attempt, a.workItem, a.attempt]);
    expect(items).toEqual([delta[2], delta[0]]);
    expect(attempts).toEqual([delta[3], delta[1]]);
    expect(yield* readWorkItemInTx(z.workItem.workItemId)).toEqual(items[1]);
    expect(yield* readWorkAttemptInTx(z.attempt.attemptId)).toEqual({
      ...z.attempt,
      remoteRun: receiptOnly,
    });
    expect(yield* readWorkItemPageInTx(sql, undefined, 1)).toEqual([a.workItem]);
    expect(yield* readWorkItemPageInTx(sql, a.workItem.workItemId, 1)).toEqual([z.workItem]);
    expect(yield* readWorkItemPageInTx(sql, z.workItem.workItemId, 1)).toEqual([]);
    expect(yield* readWorkAttemptProjectionPageInTx(sql, undefined, 1)).toEqual([a.attempt]);
    expect(yield* readWorkAttemptProjectionPageInTx(sql, a.attempt.attemptId, 1)).toEqual([
      z.attempt,
    ]);
    expect(yield* readWorkAttemptProjectionPageInTx(sql, z.attempt.attemptId, 1)).toEqual([]);
    expect(JSON.stringify(restored)).not.toContain("receipt-only result");
  }).pipe(Effect.provide(testLayer)),
);

it.effect("hydrates every entity table across bounded pages at one snapshot cursor", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const subscribe = yield* makeProjectionSubscription();
    const now = "2026-11-20T00:00:00.000Z";
    yield* sql`
      WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM ids WHERE n < 385)
      INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
      SELECT printf('bot:%03d', n), 'Fixture', 'blue', 'active', 1, ${now}, ${now} FROM ids
    `;
    yield* sql`
      UPDATE exodus_bots SET default_provider_instance_id = 'pi', default_model = 'example'
      WHERE bot_id = 'bot:001'
    `;
    yield* sql`
      INSERT INTO exodus_bot_project_grants
        (bot_id, project_id, status, revision, created_at, updated_at)
      VALUES ('bot:001', 'project:1', 'active', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_conversations
        (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
      VALUES ('main:1', 'main', 'bot:001', NULL, 1, ${now}, ${now}),
             ('room:conversation', 'room', NULL, 'room:1', 1, ${now}, ${now}),
             ('fork:1', 'fork', 'bot:001', NULL, 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_execution_bindings
        (binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
         thread_id, status, version, created_at, updated_at)
      VALUES ('binding:main', 'main:1', 'bot:001', 'bot_main', 1, NULL, '/scratch',
              'thread:main', 'valid', 1, ${now}, ${now}),
             ('binding:member', 'room:conversation', 'bot:001', 'room_member', 1, 'project:1',
              '/project', 'thread:member', 'valid', 1, ${now}, ${now}),
             ('binding:fork:1', 'fork:1', 'bot:001', 'bot_fork', 1, 'project:1',
              '/project', 'thread:fork:1', 'valid', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_current_bindings
        (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
      VALUES ('binding:main', 'main:1', 'bot:001', 'bot_main', NULL, 1, ${now}),
             ('binding:member', 'room:conversation', 'bot:001', 'room_member', 'project:1', 1, ${now}),
             ('binding:fork:1', 'fork:1', 'bot:001', 'bot_fork', NULL, 1, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
      VALUES ('bot:001', 'pi_global:/skills/review/SKILL.md', 0, 1, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_execution_bindings
        (binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
         thread_id, status, version, created_at, updated_at)
      VALUES ('binding:worker:1', 'main:1', 'bot:001', 'ephemeral_worker', 1, 'project:1',
              '/project/worker-copy', 'thread:worker:1', 'valid', 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_source_refs
        (source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
         author_kind, author_bot_id, revision, digest, publication_status, created_at)
      VALUES ('source:work:1', 'restricted_work', 'work:1', 'work_artifact', 'work:1', 'result.md',
              'bot', 'bot:001', 1, 'digest-work-1', 'committed', ${now}),
             ('source:room:1', 'room', 'room:1', 'room_message', 'room:1', 'room-msg:1',
              'user', NULL, 1, 'digest-room-1', 'committed', ${now})
    `;
    yield* sql`
      INSERT INTO exodus_rooms
        (room_id, conversation_id, name, coordinator_bot_id, project_id,
         next_seq, revision, created_at, updated_at)
      VALUES ('room:1', 'room:conversation', 'Architecture Room', 'bot:001', 'project:1',
              2, 1, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_room_members
        (room_id, bot_id, status, revision, joined_at, removed_at, updated_at)
      VALUES ('room:1', 'bot:001', 'active', 1, ${now}, NULL, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_room_messages
        (message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
         publication_status, reply_to_message_id, mentions_json, body_text,
         native_thread_id, native_run_id, native_message_id, created_at, updated_at)
      VALUES ('room-msg:1', 'room:1', 1, 'user', NULL, 'source:room:1', 1,
              'committed', NULL, '[{"kind":"bot","botId":"bot:001"}]', 'Review plan',
              NULL, NULL, NULL, ${now}, ${now})
    `;
    const roomFrozenInput = JSON.stringify({
      bindingGeneration: 1,
      modelSelection: { instanceId: "pi", model: "anthropic/claude-sonnet", effort: "high" },
      sources: [{ sourceId: "source:room:1", revision: 1 }],
    });
    yield* sql`
      INSERT INTO exodus_runs
        (run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json, provider_instance_id)
      VALUES ('run:room:1', 'thread:member', 1, 'pi', 'pt:room:1', 'running', ${now}, NULL,
              '{"id":"run:room:1","threadId":"thread:member","ordinal":1,"provider":"pi","providerThreadId":"pt:room:1","userMessageId":"u1","activeAttemptId":null,"status":"running","queueRevision":1,"queueHeld":false,"requestedAt":"2026-11-20T00:00:00.000Z","startedAt":"2026-11-20T00:00:00.000Z","freshContext":false}',
              'pi')
    `;
    yield* sql`
      INSERT INTO exodus_recipient_deliveries
        (delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id,
         binding_generation, command_id, status, frozen_input_json, native_thread_id,
         native_run_id, error_code, error_message, retry_count, version, created_at, updated_at)
      VALUES ('room-delivery:1', 'room:1', 'room-msg:1', 1, 'bot:001', 'binding:member',
              1, 'cmd:room:1', 'native_accepted', ${roomFrozenInput}, 'thread:member',
              'run:room:1', NULL, NULL, 0, 2, ${now}, ${now})
    `;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          INSERT INTO exodus_work_items
            (work_item_id, title, goal, completion_condition, origin_conversation_id, origin_binding_id,
             origin_message_id, origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
             responsible_bot_id, project_id, status, waiting_reason, current_attempt_id,
             result_source_id, result_source_revision, artifacts_json, version, created_at, updated_at)
          VALUES ('work:1', 'Inspect logs', 'Check build output', 'Cause found', 'main:1', 'binding:main',
                  NULL, 'bot', 'bot:001', '{"kind":"bot_private","botId":"bot:001"}',
                  'bot:001', 'project:1', 'completed', NULL, 'attempt:1',
                  'source:work:1', 1, '[]', 2, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO exodus_work_attempts
            (attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
             parent_run_id, delegated_task_id, run_id, execution_snapshot_id, phase, terminal_outcome,
             result_source_id, result_source_revision, failure_reason, is_archived_late_result,
             version, created_at, updated_at)
          VALUES ('attempt:1', 'work:1', 1, 'binding:worker:1', 'thread:worker:1', 'idle_standalone',
                  NULL, NULL, 'run:worker:1', NULL, 'result_committed', 'completed',
                  'source:work:1', 1, NULL, 0, 2, ${now}, ${now})
        `;
      }),
    );
    yield* sql`
      INSERT INTO exodus_work_deliveries
        (delivery_id, work_item_id, attempt_id, target_conversation_id, target_binding_id,
         kind, result_source_id, result_source_revision, published_at, ui_delivered_at,
         user_viewed_at, observed_by_run_id, observed_at, version)
      VALUES ('delivery:1', 'work:1', 'attempt:1', 'main:1', 'binding:main',
              'result_published', 'source:work:1', 1, ${now}, ${now},
              NULL, NULL, NULL, 2)
    `;
    yield* sql`
      INSERT INTO exodus_chapter_anchors
        (anchor_id, conversation_id, binding_id, thread_id, turn_item_id,
         kind, title, project_id, display_order, anchored_at, metadata_json,
         deleted_at, version, created_at, updated_at)
      VALUES
        ('anchor:1', 'main:1', 'binding:main', 'thread:main', 'item:1',
         'user_mark', 'Architecture Pivot', NULL, 4, ${now}, '{}',
         NULL, 2, ${now}, ${now}),
        ('anchor:deleted', 'main:1', 'binding:main', 'thread:main', 'item:2',
         'user_mark', 'Removed Mark', NULL, 8, ${now}, '{}',
         ${now}, 3, ${now}, ${now})
    `;
    yield* sql`
      INSERT INTO exodus_forks
        (fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
         origin_cut_run_id, origin_turn_item_id, origin_display_order, mode, project_id, binding_id,
         model_override_provider_instance_id, model_override_model, model_override_effort,
         handoff_id, title, status, failure_reason, version, created_at, updated_at)
      VALUES
        ('fork:1', 'bot:001', 'main:1', 'binding:main', 'thread:main',
         'run:main:1', 'item:1', 4, 'native_fork', 'project:1', 'binding:fork:1',
         'pi-alt', 'openai/gpt-5', 'high', NULL, 'Branch 1', 'active', NULL, 2, ${now}, ${now})
    `;
    const obsolete = ProjectionCursor.make({ streamId: "obsolete-stream", sequence: 0 });
    assert.deepEqual(yield* subscribe({ after: obsolete }).pipe(Stream.runCollect), [
      { kind: "snapshot_required", reason: "stream_changed" },
    ]);

    const items = yield* subscribe({ after: null }).pipe(
      Stream.tap((item) =>
        item.kind === "snapshot" && item.page === 0
          ? sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 2`
          : Effect.void,
      ),
      Stream.takeUntil((item) => item.kind === "synchronized"),
      Stream.runCollect,
    );
    const pages = items.filter((item) => item.kind === "snapshot");
    const snapshotCursor = pages[0]?.snapshot.cursor;
    if (snapshotCursor === undefined) return yield* Effect.die("Expected snapshot pages");
    assert.isAbove(pages.length, 4);
    assert.deepEqual(
      pages.map((page) => page.page),
      pages.map((_, index) => index),
    );
    assert.deepEqual(
      pages.map((page) => page.last),
      pages.map((_, index) => index === pages.length - 1),
    );
    assert.deepEqual(items.at(-1), { kind: "synchronized", cursor: snapshotCursor });
    for (const { snapshot } of pages) {
      assert.deepEqual(snapshot.cursor, snapshotCursor);
      assert.isAtMost(
        snapshot.bots.length +
          snapshot.grants.length +
          snapshot.conversations.length +
          snapshot.bindings.length +
          snapshot.currentBindings.length,
        128,
      );
    }
    const bots = pages.flatMap(({ snapshot }) => snapshot.bots);
    assert.deepEqual(
      bots.map(({ botId }) => botId),
      Array.from({ length: 385 }, (_, index) => `bot:${String(index + 1).padStart(3, "0")}`),
    );
    expect(bots[0]?.defaultModel).toEqual({ instanceId: "pi", model: "example", effort: null });
    assert.deepEqual(
      pages
        .flatMap(({ snapshot }) => snapshot.grants)
        .map(({ status, revision }) => [status, revision]),
      [["active", 1]],
    );
    assert.deepEqual(
      pages.flatMap(({ snapshot }) => snapshot.conversations).map(({ kind }) => kind),
      ["fork", "main", "room"],
    );
    assert.deepEqual(
      pages.flatMap(({ snapshot }) => snapshot.bindings).map(({ threadId }) => threadId),
      ["thread:fork:1", "thread:main", "thread:member", "thread:worker:1"],
    );
    expect(
      pages.flatMap(({ snapshot }) => snapshot.bindings).map((b) => b.workLocationCwd),
    ).toEqual(["/project", null, null, "/project/worker-copy"]);
    const reconnected = yield* subscribe({ after: null }).pipe(
      Stream.takeUntil((item) => item.kind === "synchronized"),
      Stream.runCollect,
    );
    expect(
      reconnected
        .flatMap((item) => (item.kind === "snapshot" ? item.snapshot.bindings : []))
        .find((binding) => binding.threadId === "thread:worker:1")?.workLocationCwd,
    ).toBeNull();
    expect(
      pages.flatMap(({ snapshot }) => snapshot.currentBindings).map(({ scope }) => scope),
    ).toEqual([
      { kind: "conversation", conversationId: "fork:1" },
      { kind: "conversation", conversationId: "main:1" },
      { kind: "room_member", roomId: "room:1", botId: "bot:001", scopeProjectId: "project:1" },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.skillConfigs ?? [])).toEqual([
      {
        botId: "bot:001",
        skillId: "pi_global:/skills/review/SKILL.md",
        enabled: false,
        delegatedWorkers: false,
        automation: false,
        version: 1,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.rooms ?? [])).toEqual([
      {
        roomId: "room:1",
        conversationId: "room:conversation",
        name: "Architecture Room",
        coordinatorBotId: "bot:001",
        projectId: "project:1",
        nextSeq: 2,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.roomMembers ?? [])).toEqual([
      {
        roomId: "room:1",
        botId: "bot:001",
        status: "active",
        revision: 1,
        joinedAt: now,
        removedAt: null,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.roomMessages ?? [])).toEqual([
      {
        messageId: "room-msg:1",
        roomId: "room:1",
        seq: 1,
        author: { kind: "user" },
        sourceId: "source:room:1",
        revision: 1,
        publicationStatus: "committed",
        replyToMessageId: null,
        mentions: [{ kind: "bot", botId: "bot:001" }],
        bodyText: "Review plan",
        nativeSource: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.recipientDeliveries ?? [])).toEqual([
      {
        deliveryId: "room-delivery:1",
        roomId: "room:1",
        messageId: "room-msg:1",
        messageRevision: 1,
        recipientBotId: "bot:001",
        bindingId: "binding:member",
        frozenInput: {
          bindingGeneration: 1,
          modelSelection: { instanceId: "pi", model: "anthropic/claude-sonnet", effort: "high" },
          sources: [{ sourceId: "source:room:1", revision: 1 }],
        },
        commandId: "cmd:room:1",
        status: "native_accepted",
        nativeAcceptance: { threadId: "thread:member", runId: "run:room:1" },
        errorCode: null,
        errorMessage: null,
        retryCount: 0,
        version: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.workItems ?? [])).toEqual([
      {
        workItemId: "work:1",
        title: "Inspect logs",
        goal: "Check build output",
        completionCondition: "Cause found",
        origin: {
          conversationId: "main:1",
          bindingId: "binding:main",
          messageId: null,
          initiator: { kind: "bot", botId: "bot:001" },
          audience: { kind: "bot_private", botId: "bot:001" },
        },
        responsibleBotId: "bot:001",
        projectId: "project:1",
        status: "completed",
        currentAttemptId: "attempt:1",
        result: { sourceId: "source:work:1", revision: 1 },
        artifacts: [],
        version: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.workAttempts ?? [])).toEqual([
      {
        attemptId: "attempt:1",
        workItemId: "work:1",
        attemptOrdinal: 1,
        bindingId: "binding:worker:1",
        childThreadId: "thread:worker:1",
        launchMode: "idle_standalone",
        parentRunId: null,
        delegatedTaskId: null,
        runId: "run:worker:1",
        executionSnapshotId: null,
        phase: "result_committed",
        terminalOutcome: "completed",
        result: { sourceId: "source:work:1", revision: 1 },
        failureReason: null,
        isArchivedLateResult: false,
        version: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.workDeliveries ?? [])).toEqual([
      {
        deliveryId: "delivery:1",
        workItemId: "work:1",
        attemptId: "attempt:1",
        targetConversationId: "main:1",
        targetBindingId: "binding:main",
        kind: "result_published",
        result: { sourceId: "source:work:1", revision: 1 },
        publishedAt: now,
        uiDeliveredAt: now,
        userViewedAt: null,
        observedByRunId: null,
        observedAt: null,
        version: 2,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.chapterAnchors ?? [])).toEqual([
      {
        anchorId: "anchor:1",
        conversationId: "main:1",
        bindingId: "binding:main",
        threadId: "thread:main",
        turnItemId: "item:1",
        kind: "user_mark",
        title: "Architecture Pivot",
        projectId: null,
        displayOrder: 4,
        anchoredAt: now,
        metadata: {},
        deletedAt: null,
        version: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    expect(pages.flatMap(({ snapshot }) => snapshot.forks ?? [])).toEqual([
      {
        forkConversationId: "fork:1",
        botId: "bot:001",
        originConversationId: "main:1",
        originBindingId: "binding:main",
        originThreadId: "thread:main",
        originCutRunId: "run:main:1",
        originTurnItemId: "item:1",
        originDisplayOrder: 4,
        mode: "native_fork",
        projectId: "project:1",
        bindingId: "binding:fork:1",
        threadId: "thread:fork:1",
        modelOverride: { instanceId: "pi-alt", model: "openai/gpt-5", effort: "high" },
        handoffId: null,
        title: "Branch 1",
        status: "active",
        failureReason: null,
        version: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const readiness = pages.flatMap(({ snapshot }) => snapshot.botReadiness ?? []);
    expect(readiness.find((entry) => entry.botId === "bot:001")).toEqual({
      botId: "bot:001",
      status: "unready",
      model: { instanceId: "pi", model: "example", effort: null },
      reason: "provider_unavailable",
    });
    expect(readiness.find((entry) => entry.botId === "bot:002")).toEqual({
      botId: "bot:002",
      status: "unready",
      model: null,
      reason: "unconfigured",
    });
    // The same durable completed Work is still available to exact history
    // readers once the authoritative receipt has actually been viewed.
    const events = yield* OrchestrationEventStore;
    const ready = yield* Deferred.make<void>();
    const live = yield* subscribe({ after: null }).pipe(
      Stream.tap((entry) =>
        entry.kind === "synchronized" ? Deferred.succeed(ready, undefined) : Effect.void,
      ),
      Stream.filter((entry) => entry.kind === "delta" || entry.kind === "snapshot_required"),
      Stream.take(1),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const viewed = yield* sql.withTransaction(
      Effect.gen(function* () {
        const result = yield* markDeliveryUserViewedInTx({
          deliveryId: DeliveryId.make("delivery:1"),
          expectedVersion: EntityVersion.make(2),
        });
        yield* events.appendExodusEvents(
          result.changes.map((change) => ({
            eventId: EventId.make("hot-history:viewed"),
            requestId: null,
            occurredAt: now,
            change,
          })),
        );
        return result.delivery.userViewedAt;
      }),
    );
    yield* events.notifyExodusCommitted;
    expect(yield* Fiber.join(live)).toEqual([{ kind: "snapshot_required", reason: "gap" }]);
    // Disconnecting before replacing the snapshot cannot acknowledge the viewed event.
    expect(yield* subscribe({ after: snapshotCursor }).pipe(Stream.runCollect)).toEqual([
      { kind: "snapshot_required", reason: "gap" },
    ]);
    const cold = yield* subscribe({ after: null }).pipe(
      Stream.takeUntil((item) => item.kind === "synchronized"),
      Stream.runCollect,
    );
    const coldPages = cold.filter((entry) => entry.kind === "snapshot");
    expect(coldPages.flatMap(({ snapshot }) => snapshot.workItems ?? [])).toEqual([]);
    expect(coldPages.flatMap(({ snapshot }) => snapshot.workAttempts ?? [])).toEqual([]);
    expect(coldPages.flatMap(({ snapshot }) => snapshot.workDeliveries ?? [])).toEqual([]);
    expect(yield* readWorkItemInTx(WorkItemId.make("work:1"))).toMatchObject({
      status: "completed",
    });
    expect(yield* readWorkAttemptInTx(WorkAttemptId.make("attempt:1"))).toMatchObject({
      terminalOutcome: "completed",
    });
    const [retained] = yield* sql<{
      readonly viewed: string | null;
    }>`SELECT user_viewed_at AS viewed FROM exodus_work_deliveries WHERE delivery_id = 'delivery:1'`;
    expect(retained?.viewed).toBe(viewed);
  }).pipe(Effect.provide(testLayer)),
);

const readinessFixtureTime = "2026-11-26T00:00:00.000Z";

function makeReadinessTestProvider(status: ServerProvider["status"]): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("pi"),
    driver: PI_DRIVER_KIND,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status,
    auth: { status: "authenticated", type: "pi" },
    checkedAt: readinessFixtureTime,
    models: [
      {
        slug: "anthropic/claude-sonnet",
        name: "Claude Sonnet",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };
}

function makeLiveProviderRegistryLayer(
  providersRef: Ref.Ref<ReadonlyArray<ServerProvider>>,
  changesPubSub: PubSub.PubSub<ReadonlyArray<ServerProvider>>,
  liveStream?: {
    readonly activeQueueRef: Ref.Ref<Queue.Queue<ReadonlyArray<ServerProvider>> | undefined>;
    readonly subscribedRef: Ref.Ref<Deferred.Deferred<void> | undefined>;
  },
) {
  const streamChanges =
    liveStream === undefined
      ? Stream.fromPubSub(changesPubSub)
      : Stream.unwrap(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<ReadonlyArray<ServerProvider>>();
            yield* Ref.set(liveStream.activeQueueRef, queue);
            const ready = yield* Ref.getAndSet(liveStream.subscribedRef, undefined);
            if (ready !== undefined) yield* Deferred.succeed(ready, undefined);
            return Stream.fromQueue(queue);
          }),
        );
  return Layer.merge(
    testLayer,
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Ref.get(providersRef),
      streamChanges,
    }),
  );
}

it.effect(
  "streams versioned bot_readiness upsert and remove deltas across SQLite bot updates, removals, and live ProviderRegistry changes",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi");
      const targetBotId = BotId.make("bot:readiness-live");
      const now = readinessFixtureTime;

      const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeReadinessTestProvider("error"),
      ]);
      const changesPubSub = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      const liveTestLayer = makeLiveProviderRegistryLayer(providersRef, changesPubSub);

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const subscribe = yield* makeProjectionSubscription();
        const synced = yield* Deferred.make<void>();
        const initialReadySeen = yield* Deferred.make<void>();
        const providerReadySeen = yield* Deferred.make<void>();

        const fiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) => {
            if (item.kind === "synchronized") return Deferred.succeed(synced, undefined);
            if (
              item.kind === "delta" &&
              item.delta.event.change.kind === "upsert" &&
              item.delta.event.change.entity.entity === "bot_readiness"
            ) {
              return item.delta.event.change.entity.value.status === "ready"
                ? Deferred.succeed(providerReadySeen, undefined)
                : Deferred.succeed(initialReadySeen, undefined);
            }
            return Effect.void;
          }),
          Stream.take(7),
          Stream.runCollect,
          Effect.forkScoped,
        );

        yield* Deferred.await(synced);

        const botCreated = {
          botId: targetBotId,
          name: "Readiness Bot",
          avatar: null,
          identityColor: "green",
          lifecycle: "active" as const,
          deletionBarrierAt: null,
          isMain: true,
          defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        };
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
            default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
          ) VALUES (
            ${targetBotId}, 'Readiness Bot', NULL, 'green', 'active', NULL, 1,
            ${piInstance}, 'anthropic/claude-sonnet', NULL, 1, ${now}, ${now}
          )
        `;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-readiness-bot-create"),
            requestId: null,
            occurredAt: now,
            change: { kind: "upsert", entity: { entity: "bot", value: botCreated } },
          },
        ]);
        yield* events.notifyExodusCommitted;
        yield* Deferred.await(initialReadySeen);

        // Same readiness emitted twice via ProviderRegistry -> only first produces a delta.
        const readyProviders = [makeReadinessTestProvider("ready")];
        yield* Ref.set(providersRef, readyProviders);
        yield* PubSub.publish(changesPubSub, readyProviders);
        yield* PubSub.publish(changesPubSub, readyProviders);
        yield* Deferred.await(providerReadySeen);

        yield* sql`DELETE FROM exodus_bots WHERE bot_id = ${targetBotId}`;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-readiness-bot-remove"),
            requestId: null,
            occurredAt: now,
            change: { kind: "remove", key: { entity: "bot", botId: targetBotId }, version: 2 },
          },
        ]);
        yield* events.notifyExodusCommitted;

        const items = Array.from(yield* Fiber.join(fiber));
        expect(items[0]?.kind).toBe("snapshot");
        expect(items[1]?.kind).toBe("synchronized");

        const readinessItems = items.filter(
          (item) =>
            item.kind === "delta" &&
            ((item.delta.event.change.kind === "upsert" &&
              item.delta.event.change.entity.entity === "bot_readiness") ||
              (item.delta.event.change.kind === "remove" &&
                item.delta.event.change.key.entity === "bot_readiness")),
        );
        expect(readinessItems).toHaveLength(3);
        const [initialUpsert, providerUpsert, botRemoved] = readinessItems;
        expect(initialUpsert).toMatchObject({
          kind: "delta",
          delta: {
            cursor: { sequence: 1 },
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 1,
                  value: { botId: targetBotId, status: "unready", reason: "provider_unavailable" },
                },
              },
            },
          },
        });
        expect(providerUpsert).toMatchObject({
          kind: "delta",
          delta: {
            cursor: { sequence: 1 },
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 2,
                  value: { botId: targetBotId, status: "ready", reason: null },
                },
              },
            },
          },
        });
        expect(botRemoved).toMatchObject({
          kind: "delta",
          delta: {
            cursor: { sequence: 2 },
            event: {
              change: {
                kind: "remove",
                key: { entity: "bot_readiness", botId: targetBotId },
                version: 3,
              },
            },
          },
        });
      }).pipe(Effect.provide(liveTestLayer));
    }),
);

it.effect(
  "updates bot_readiness on reconnect at the same SQLite sequence after a disconnected provider change and delivers subsequent live changes",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi");
      const targetBotId = BotId.make("bot:readiness-reconnect");
      const now = readinessFixtureTime;
      const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeReadinessTestProvider("error"),
      ]);
      const changesPubSub = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      const activeQueueRef = yield* Ref.make<
        Queue.Queue<ReadonlyArray<ServerProvider>> | undefined
      >(undefined);
      const subscribedRef = yield* Ref.make<Deferred.Deferred<void> | undefined>(undefined);
      const liveTestLayer = makeLiveProviderRegistryLayer(providersRef, changesPubSub, {
        activeQueueRef,
        subscribedRef,
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;

        const botCreated = {
          botId: targetBotId,
          name: "Reconnect Bot",
          avatar: null,
          identityColor: "blue",
          lifecycle: "active" as const,
          deletionBarrierAt: null,
          isMain: true,
          defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        };
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
            default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
          ) VALUES (
            ${targetBotId}, 'Reconnect Bot', NULL, 'blue', 'active', NULL, 1,
            ${piInstance}, 'anthropic/claude-sonnet', NULL, 1, ${now}, ${now}
          )
        `;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-readiness-reconnect-create"),
            requestId: null,
            occurredAt: now,
            change: { kind: "upsert", entity: { entity: "bot", value: botCreated } },
          },
        ]);

        const subscribeInitial = yield* makeProjectionSubscription();
        const initialSynced = yield* Deferred.make<void>();
        const initialListenerReady = yield* Deferred.make<void>();
        yield* Ref.set(subscribedRef, initialListenerReady);
        const initialFiber = yield* subscribeInitial({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized" ? Deferred.succeed(initialSynced, undefined) : Effect.void,
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(initialSynced);
        yield* Deferred.await(initialListenerReady);

        const readyProviders = [makeReadinessTestProvider("ready")];
        yield* Ref.set(providersRef, readyProviders);
        const initialQueue = yield* Ref.get(activeQueueRef);
        if (initialQueue === undefined) return yield* Effect.die("Expected initial provider queue");
        yield* Queue.offer(initialQueue, readyProviders);
        const initialItems = Array.from(yield* Fiber.join(initialFiber));
        const liveDelta = initialItems[2];
        if (liveDelta?.kind !== "delta") {
          return yield* Effect.die("Expected initial live bot_readiness delta");
        }
        expect(liveDelta.delta.event.change).toMatchObject({
          kind: "upsert",
          entity: {
            entity: "bot_readiness",
            version: 1,
            value: { botId: targetBotId, status: "ready", reason: null },
          },
        });
        const disconnectCursor = liveDelta.delta.cursor;

        // Provider turns unready while zero subscriptions are active and SQLite sequence stays unchanged.
        yield* Ref.set(providersRef, [makeReadinessTestProvider("error")]);

        const subscribeReconnect = yield* makeProjectionSubscription();
        const reconnectSynced = yield* Deferred.make<void>();
        const reconnectListenerReady = yield* Deferred.make<void>();
        yield* Ref.set(subscribedRef, reconnectListenerReady);
        const reconnectFiber = yield* subscribeReconnect({ after: disconnectCursor }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized"
              ? Deferred.succeed(reconnectSynced, undefined)
              : Effect.void,
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(reconnectSynced);
        yield* Deferred.await(reconnectListenerReady);

        yield* Ref.set(providersRef, readyProviders);
        const reconnectQueue = yield* Ref.get(activeQueueRef);
        if (reconnectQueue === undefined) {
          return yield* Effect.die("Expected reconnect provider queue");
        }
        yield* Queue.offer(reconnectQueue, readyProviders);

        const [resumeDelta, synchronized, subsequentLiveDelta] = Array.from(
          yield* Fiber.join(reconnectFiber),
        );
        expect(resumeDelta).toMatchObject({
          kind: "delta",
          delta: {
            cursor: disconnectCursor,
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 2,
                  value: { botId: targetBotId, status: "unready", reason: "provider_unavailable" },
                },
              },
            },
          },
        });
        expect(synchronized).toEqual({ kind: "synchronized", cursor: disconnectCursor });
        expect(subsequentLiveDelta).toMatchObject({
          kind: "delta",
          delta: {
            cursor: disconnectCursor,
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 3,
                  value: { botId: targetBotId, status: "ready", reason: null },
                },
              },
            },
          },
        });
      }).pipe(Effect.provide(liveTestLayer));
    }),
);

it.effect(
  "emits authoritative bot_readiness on same-sequence reconnect when another subscriber observed the provider change while disconnected",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi");
      const targetBotId = BotId.make("bot:readiness-concurrent");
      const now = readinessFixtureTime;
      const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeReadinessTestProvider("error"),
      ]);
      const changesPubSub = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      const activeQueueRef = yield* Ref.make<
        Queue.Queue<ReadonlyArray<ServerProvider>> | undefined
      >(undefined);
      const subscribedRef = yield* Ref.make<Deferred.Deferred<void> | undefined>(undefined);
      const liveTestLayer = makeLiveProviderRegistryLayer(providersRef, changesPubSub, {
        activeQueueRef,
        subscribedRef,
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
            default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
          ) VALUES (
            ${targetBotId}, 'Concurrent Bot', NULL, 'sage', 'active', NULL, 1,
            ${piInstance}, 'anthropic/claude-sonnet', NULL, 1, ${now}, ${now}
          )
        `;

        const subscribeFirst = yield* makeProjectionSubscription();
        const firstItems = Array.from(
          yield* subscribeFirst({ after: null }).pipe(Stream.take(2), Stream.runCollect),
        );
        const firstSnapshot = firstItems[0];
        if (firstSnapshot?.kind !== "snapshot") {
          return yield* Effect.die("Expected baseline snapshot");
        }
        const disconnectCursor = firstSnapshot.snapshot.cursor;

        // Second subscriber stays connected and observes the provider turning ready while the first client is offline.
        const subscribeSecond = yield* makeProjectionSubscription();
        const secondSynced = yield* Deferred.make<void>();
        const secondListenerReady = yield* Deferred.make<void>();
        yield* Ref.set(subscribedRef, secondListenerReady);
        const secondFiber = yield* subscribeSecond({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized" ? Deferred.succeed(secondSynced, undefined) : Effect.void,
          ),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(secondSynced);
        yield* Deferred.await(secondListenerReady);

        const readyProviders = [makeReadinessTestProvider("ready")];
        yield* Ref.set(providersRef, readyProviders);
        const secondQueue = yield* Ref.get(activeQueueRef);
        if (secondQueue === undefined) return yield* Effect.die("Expected second provider queue");
        yield* Queue.offer(secondQueue, readyProviders);
        const secondItems = Array.from(yield* Fiber.join(secondFiber));
        expect(secondItems[2]).toMatchObject({
          kind: "delta",
          delta: {
            cursor: disconnectCursor,
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 1,
                  value: { botId: targetBotId, status: "ready", reason: null },
                },
              },
            },
          },
        });

        // Disconnected first client reconnects at the same SQLite sequence and receives the authoritative ready state.
        const subscribeReconnect = yield* makeProjectionSubscription();
        const [resumeDelta, synchronized] = Array.from(
          yield* subscribeReconnect({ after: disconnectCursor }).pipe(
            Stream.take(2),
            Stream.runCollect,
          ),
        );
        expect(resumeDelta).toMatchObject({
          kind: "delta",
          delta: {
            cursor: disconnectCursor,
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 1,
                  value: { botId: targetBotId, status: "ready", reason: null },
                },
              },
            },
          },
        });
        expect(synchronized).toEqual({ kind: "synchronized", cursor: disconnectCursor });
      }).pipe(Effect.provide(liveTestLayer));
    }),
);

it.effect(
  "reconciles bot_readiness on reconnect when a disconnected provider change coincides with bot metadata SQLite events",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi");
      const targetBotId = BotId.make("bot:readiness-replay-sync");
      const now = readinessFixtureTime;
      const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>([
        makeReadinessTestProvider("error"),
      ]);
      const changesPubSub = yield* PubSub.unbounded<ReadonlyArray<ServerProvider>>();
      const liveTestLayer = makeLiveProviderRegistryLayer(providersRef, changesPubSub);

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;

        const botV1 = {
          botId: targetBotId,
          name: "Replay Sync Bot",
          avatar: null,
          identityColor: "amber",
          lifecycle: "active" as const,
          deletionBarrierAt: null,
          isMain: true,
          defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        };
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
            default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
          ) VALUES (
            ${targetBotId}, 'Replay Sync Bot', NULL, 'amber', 'active', NULL, 1,
            ${piInstance}, 'anthropic/claude-sonnet', NULL, 1, ${now}, ${now}
          )
        `;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-replay-sync-create"),
            requestId: null,
            occurredAt: now,
            change: { kind: "upsert", entity: { entity: "bot", value: botV1 } },
          },
        ]);

        const subscribeFirst = yield* makeProjectionSubscription();
        const [snapshot] = Array.from(
          yield* subscribeFirst({ after: null }).pipe(Stream.take(2), Stream.runCollect),
        );
        if (snapshot?.kind !== "snapshot") return yield* Effect.die("Expected snapshot");
        const disconnectCursor = snapshot.snapshot.cursor;

        // While offline: provider becomes ready AND bot name changes (defaultModel stays unchanged).
        yield* Ref.set(providersRef, [makeReadinessTestProvider("ready")]);
        yield* sql`UPDATE exodus_bots SET name = 'Replay Sync Renamed', version = 2 WHERE bot_id = ${targetBotId}`;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-replay-sync-rename"),
            requestId: null,
            occurredAt: now,
            change: {
              kind: "upsert",
              entity: {
                entity: "bot",
                value: { ...botV1, name: "Replay Sync Renamed", version: EntityVersion.make(2) },
              },
            },
          },
        ]);

        const subscribeReconnect = yield* makeProjectionSubscription();
        const [botDelta, readinessDelta, synchronized] = Array.from(
          yield* subscribeReconnect({ after: disconnectCursor }).pipe(
            Stream.take(3),
            Stream.runCollect,
          ),
        );
        expect(botDelta).toMatchObject({
          kind: "delta",
          delta: {
            cursor: { sequence: 2 },
            event: { change: { kind: "upsert", entity: { entity: "bot" } } },
          },
        });
        expect(readinessDelta).toMatchObject({
          kind: "delta",
          delta: {
            cursor: { sequence: 2 },
            event: {
              change: {
                kind: "upsert",
                entity: {
                  entity: "bot_readiness",
                  version: 1,
                  value: { botId: targetBotId, status: "ready", reason: null },
                },
              },
            },
          },
        });
        expect(synchronized).toEqual({
          kind: "synchronized",
          cursor: ProjectionCursor.make({ ...disconnectCursor, sequence: 2 }),
        });
      }).pipe(Effect.provide(liveTestLayer));
    }),
);

it.live(
  "preserves the newest provider-only state while a slow subscriber drains durable pages",
  () =>
    Effect.gen(function* () {
      const piInstance = ProviderInstanceId.make("pi");
      const targetBotId = BotId.make("bot:slow-replay");
      const now = readinessFixtureTime;
      const paused = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const publish = yield* Deferred.make<void>();
      const providerPumpDone = yield* Deferred.make<void>();
      const providerLayer = Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([makeReadinessTestProvider("error")]),
        streamChanges: Stream.concat(
          Stream.fromEffect(Deferred.await(publish)).pipe(
            Stream.flatMap(() =>
              Stream.fromIterable([
                [makeReadinessTestProvider("error")],
                [makeReadinessTestProvider("ready")],
              ]),
            ),
          ),
          Stream.fromEffect(Deferred.succeed(providerPumpDone, undefined)).pipe(Stream.drain),
        ),
      });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const botV1 = {
          botId: targetBotId,
          name: "Slow Replay Bot",
          avatar: null,
          identityColor: "amber",
          lifecycle: "active" as const,
          deletionBarrierAt: null,
          isMain: true,
          defaultModel: { instanceId: piInstance, model: "anthropic/claude-sonnet", effort: null },
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        };
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
            default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
          ) VALUES (
            ${targetBotId}, 'Replay Sync Bot', NULL, 'amber', 'active', NULL, 1,
            ${piInstance}, 'anthropic/claude-sonnet', NULL, 1, ${now}, ${now}
          )
        `;
        yield* events.appendExodusEvents([
          {
            eventId: EventId.make("evt-slow-replay-create"),
            requestId: null,
            occurredAt: now,
            change: { kind: "upsert", entity: { entity: "bot", value: botV1 } },
          },
        ]);

        const subscribe = yield* makeProjectionSubscription();
        const streamFiber = yield* subscribe({ after: null }).pipe(
          Stream.tap((item) =>
            item.kind === "synchronized"
              ? Deferred.succeed(paused, undefined).pipe(Effect.andThen(Deferred.await(resume)))
              : Effect.void,
          ),
          Stream.take(132),
          Stream.runCollect,
          Effect.forkScoped,
        );
        yield* Deferred.await(paused);
        yield* Deferred.succeed(publish, undefined);
        yield* Deferred.await(providerPumpDone);

        // Live commits arriving while downstream is paused must not displace provider readiness.
        const removedReports = Array.from({ length: 129 }, (_, index) => ({
          eventId: EventId.make(`evt-slow-replay-remove:${index}`),
          requestId: null,
          occurredAt: now,
          change: {
            kind: "remove" as const,
            key: {
              entity: "automation_report" as const,
              reportId: AutomationReportId.make(`slow:${index}`),
            },
            version: PositiveInt.make(1),
          },
        }));
        yield* events.appendExodusEvents(removedReports);
        for (let index = 0; index < 9; index++) {
          yield* events.notifyExodusCommitted;
          yield* Effect.yieldNow;
        }
        yield* Deferred.succeed(resume, undefined);

        const items = Array.from(yield* Fiber.join(streamFiber));
        const deltas = items.flatMap((item) => (item.kind === "delta" ? [item.delta] : []));
        expect(deltas.map(({ cursor }) => cursor.sequence)).toEqual([
          ...Array.from({ length: 129 }, (_, index) => index + 2),
          130,
        ]);
        expect(deltas.slice(0, 129).map(({ event }) => event.eventId)).toEqual(
          removedReports.map(({ eventId }) => eventId),
        );
        expect(deltas.at(-1)?.event.change).toMatchObject({
          kind: "upsert",
          entity: { entity: "bot_readiness", value: { botId: targetBotId, status: "ready" } },
        });
      }).pipe(Effect.provide(Layer.merge(testLayer, providerLayer)));
    }),
);

it.effect("keeps Main global initial snapshot bytes constant as unrelated Room history grows", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const subscribe = yield* makeProjectionSubscription();
    const now = "2026-11-20T00:00:00.000Z";

    yield* sql`
        INSERT INTO exodus_bots
          (bot_id, name, avatar, identity_color, lifecycle, is_main,
           version, created_at, updated_at)
        VALUES ('bot:main', 'Main Bot', NULL, '#336699', 'active', 1, 1, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_conversations (conversation_id, kind, bot_id, room_id, version, created_at, updated_at)
        VALUES ('main:1', 'main', 'bot:main', NULL, 1, ${now}, ${now}),
               ('room:conv:unrelated', 'room', NULL, 'room:unrelated', 1, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_execution_bindings
          (binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
           status, version, created_at, updated_at)
        VALUES ('binding:main', 'main:1', 'bot:main', 'bot_main', 1, NULL, '/workspace', 'thread:main', 'valid', 1, ${now}, ${now}),
               ('binding:room', 'room:conv:unrelated', 'bot:main', 'room_member', 1, NULL, '/workspace', 'thread:room', 'valid', 1, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_current_bindings
          (binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at)
        VALUES ('binding:main', 'main:1', 'bot:main', 'bot_main', NULL, 1, ${now}),
               ('binding:room', 'room:conv:unrelated', 'bot:main', 'room_member', NULL, 1, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_rooms
          (room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at)
        VALUES ('room:unrelated', 'room:conv:unrelated', 'Busy Room', 'bot:main', NULL, 1001, 1, ${now}, ${now})
      `;
    yield* sql`
        INSERT INTO exodus_room_members
          (room_id, bot_id, status, revision, joined_at, removed_at, updated_at)
        VALUES ('room:unrelated', 'bot:main', 'active', 1, ${now}, NULL, ${now})
      `;

    const insertHistoricalTurn = (
      seq: number,
      bodyText: string,
      deliveryStatus: "completed" | "cancelled",
    ) =>
      Effect.gen(function* () {
        const msgId = `room-msg:${String(seq).padStart(4, "0")}`;
        const srcId = `source:room:${String(seq).padStart(4, "0")}`;
        const delId = `room-del:${String(seq).padStart(4, "0")}`;
        const runId = `run:room:${String(seq).padStart(4, "0")}`;
        yield* sql`
            INSERT INTO exodus_source_refs
              (source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
               author_kind, author_bot_id, revision, digest, publication_status, created_at)
            VALUES (${srcId}, 'room', 'room:unrelated', 'room_message', 'room:unrelated', ${msgId},
                    'user', NULL, 1, ${`digest-${seq}`}, 'committed', ${now})
          `;
        yield* sql`
            INSERT INTO exodus_room_messages
              (message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
               publication_status, reply_to_message_id, mentions_json, body_text,
               native_thread_id, native_run_id, native_message_id, created_at, updated_at)
            VALUES (${msgId}, 'room:unrelated', ${seq}, 'user', NULL, ${srcId}, 1,
                    'committed', NULL, '[{"kind":"bot","botId":"bot:main"}]', ${bodyText},
                    NULL, NULL, NULL, ${now}, ${now})
          `;
        const frozen = JSON.stringify({
          bindingGeneration: 1,
          modelSelection: { instanceId: "pi", model: "example", effort: null },
          sources: [{ sourceId: srcId, revision: 1 }],
        });
        if (deliveryStatus === "completed") {
          yield* sql`
              INSERT INTO exodus_runs
                (run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json, provider_instance_id)
              VALUES (${runId}, 'thread:room', ${seq}, 'pi', 'pt:room', 'completed', ${now}, ${now},
                      ${JSON.stringify({ id: runId, threadId: "thread:room", ordinal: seq, status: "completed" })}, 'pi')
            `;
          yield* sql`
              INSERT INTO exodus_recipient_deliveries
                (delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id,
                 binding_generation, command_id, status, frozen_input_json, native_thread_id,
                 native_run_id, error_code, error_message, retry_count, version, created_at, updated_at)
              VALUES (${delId}, 'room:unrelated', ${msgId}, 1, 'bot:main', 'binding:room',
                      1, ${`cmd:${seq}`}, 'native_accepted', ${frozen}, 'thread:room',
                      ${runId}, NULL, NULL, 0, 2, ${now}, ${now})
            `;
        } else {
          yield* sql`
              INSERT INTO exodus_recipient_deliveries
                (delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id,
                 binding_generation, command_id, status, frozen_input_json, native_thread_id,
                 native_run_id, error_code, error_message, retry_count, version, created_at, updated_at)
              VALUES (${delId}, 'room:unrelated', ${msgId}, 1, 'bot:main', 'binding:room',
                      1, ${`cmd:${seq}`}, 'cancelled', ${frozen}, NULL,
                      NULL, NULL, NULL, 0, 2, ${now}, ${now})
            `;
        }
      });

    const bigBody = "Historical room discussion payload ".repeat(30);
    for (let seq = 1; seq <= 3; seq++) {
      yield* insertHistoricalTurn(seq, bigBody, "completed");
    }
    // Latest committed summary message at seq 1000
    yield* insertHistoricalTurn(1000, "Latest room summary", "completed");

    const collectSnapshot = () =>
      subscribe({ after: null }).pipe(
        Stream.takeUntil((item) => item.kind === "synchronized"),
        Stream.runCollect,
        Effect.map((items) => items.filter((item) => item.kind === "snapshot")),
      );

    const beforePages = yield* collectSnapshot();
    const beforeBytes = JSON.stringify(beforePages).length;
    const beforeMessages = beforePages.flatMap(({ snapshot }) => snapshot.roomMessages ?? []);
    const beforeDeliveries = beforePages.flatMap(
      ({ snapshot }) => snapshot.recipientDeliveries ?? [],
    );
    expect(beforeMessages.map((message) => message.seq)).toEqual([1000]);
    expect(beforeDeliveries).toEqual([]);

    // Add 150 more historical committed messages + 120 completed + 30 cancelled deliveries (~150KB+)
    for (let seq = 4; seq <= 153; seq++) {
      yield* insertHistoricalTurn(seq, bigBody, seq <= 123 ? "completed" : "cancelled");
    }

    const afterPages = yield* collectSnapshot();
    const afterBytes = JSON.stringify(afterPages).length;
    const afterMessages = afterPages.flatMap(({ snapshot }) => snapshot.roomMessages ?? []);
    const afterDeliveries = afterPages.flatMap(
      ({ snapshot }) => snapshot.recipientDeliveries ?? [],
    );

    // Main's global initial snapshot byte size does NOT grow with unrelated Room history.
    expect(afterBytes).toBe(beforeBytes);
    expect(afterMessages.map((message) => message.seq)).toEqual([1000]);
    expect(afterDeliveries).toEqual([]);
    expect(
      afterPages.flatMap(({ snapshot }) => snapshot.rooms ?? []).map((r) => r.nextSeq),
    ).toEqual([1001]);

    // Pending / rejected deliveries and their referenced messages remain included.
    yield* sql`
        UPDATE exodus_recipient_deliveries
        SET status = 'rejected',
            native_thread_id = NULL,
            native_run_id = NULL,
            error_code = 'rate_limited',
            error_message = 'Try again',
            retry_count = 1,
            version = 3
        WHERE delivery_id = 'room-del:0050'
      `;

    const withPendingPages = yield* collectSnapshot();
    expect(
      withPendingPages
        .flatMap(({ snapshot }) => snapshot.recipientDeliveries ?? [])
        .map((d) => d.deliveryId),
    ).toEqual(["room-del:0050"]);
    expect(
      withPendingPages
        .flatMap(({ snapshot }) => snapshot.roomMessages ?? [])
        .map((m) => m.seq)
        .toSorted((a, b) => a - b),
    ).toEqual([50, 1000]);

    // reply_to parent of a pending delivery, publishing message, and active native_accepted run are included.
    yield* sql`
        UPDATE exodus_room_messages
        SET reply_to_message_id = 'room-msg:0010'
        WHERE message_id = 'room-msg:0050'
      `;
    yield* sql`
        UPDATE exodus_room_messages
        SET publication_status = 'publishing'
        WHERE message_id = 'room-msg:0020'
      `;
    yield* sql`
        UPDATE exodus_runs
        SET status = 'running',
            completed_at = NULL,
            payload_json = ${'{"id":"run:room:0030","threadId":"thread:room","ordinal":30,"provider":"pi","providerThreadId":"pt:room","userMessageId":"u30","activeAttemptId":null,"status":"running","queueRevision":1,"queueHeld":false,"requestedAt":"2026-11-20T00:00:00.000Z","startedAt":"2026-11-20T00:00:00.000Z","freshContext":false}'}
        WHERE run_id = 'run:room:0030'
      `;
    const withExtrasPages = yield* collectSnapshot();
    expect(
      withExtrasPages
        .flatMap(({ snapshot }) => snapshot.recipientDeliveries ?? [])
        .map((d) => d.deliveryId)
        .toSorted(),
    ).toEqual(["room-del:0030", "room-del:0050"]);
    expect(
      withExtrasPages
        .flatMap(({ snapshot }) => snapshot.roomMessages ?? [])
        .map((m) => m.seq)
        .toSorted((a, b) => a - b),
    ).toEqual([10, 20, 30, 50, 1000]);

    // Verify EXPLAIN QUERY PLAN uses indexed CTE lookups with no full-table correlated scan
    // on exodus_room_messages or exodus_recipient_deliveries.
    const msgQuery = buildGlobalSnapshotRoomMessagesQuery(sql, undefined, 100);
    const [msgSql, msgParams] = msgQuery.compile();
    const msgPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN ${sql.unsafe(msgSql, msgParams)}
      `;
    const msgPlanDetails = msgPlan.map((row) => row.detail);
    const delQuery = buildGlobalSnapshotRecipientDeliveriesQuery(sql, undefined, 100);
    const [delSql, delParams] = delQuery.compile();
    const delPlan = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN ${sql.unsafe(delSql, delParams)}
      `;
    const delPlanDetails = delPlan.map((row) => row.detail);

    // No bare full-table scans on room_messages or recipient_deliveries
    // (only the partial publishing index is allowed to SCAN m).
    for (const detail of [...msgPlanDetails, ...delPlanDetails]) {
      if (detail === "SCAN m USING COVERING INDEX exodus_room_messages_publishing_idx") continue;
      expect(detail).not.toMatch(
        /^SCAN (?:m|d|newer|child|exodus_room_messages|exodus_recipient_deliveries)(?:\s|$)/,
      );
    }
    expect(msgPlanDetails.some((d) => d.includes("exodus_recipient_deliveries_status_idx"))).toBe(
      true,
    );
    expect(msgPlanDetails.some((d) => d.includes("exodus_runs_recovery_idx"))).toBe(true);
    expect(msgPlanDetails.some((d) => d.includes("exodus_room_messages_publishing_idx"))).toBe(
      true,
    );
    expect(delPlanDetails.some((d) => d.includes("exodus_recipient_deliveries_status_idx"))).toBe(
      true,
    );
    expect(delPlanDetails.some((d) => d.includes("exodus_runs_recovery_idx"))).toBe(true);
  }).pipe(Effect.provide(testLayer)),
);

import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  EventId,
  RpcScopeAuthorization,
  WsRpcGroup,
} from "@t3tools/contracts";
import {
  EntityVersion,
  EXODUS_WS_METHODS,
  ExodusRpcGroup,
  ProjectionCursor,
  RequestId,
} from "@t3tools/contracts/exodus";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import * as ProjectionMaintenance from "../../orchestration-v2/ProjectionMaintenance.ts";
import {
  EVENT_LOG_PRUNE_MARK,
  OrchestrationEventStore,
} from "../../persistence/OrchestrationEventStore.ts";
import { layerReaderDatabase } from "../../persistence/testkit/SqliteRouting.ts";
import { admissionLayer, admitFixture, envelope } from "../admission/Admission.testkit.ts";
import { makeProjectionSubscription } from "./ProjectionStream.ts";

const testLayer = Layer.merge(admissionLayer, ProjectionMaintenance.layer).pipe(
  Layer.provideMerge(layerReaderDatabase),
);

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

it.live("requires a snapshot when maintenance prunes an earlier cursor or the stream changes", () =>
  Effect.gen(function* () {
    const subscribe = yield* makeProjectionSubscription();
    const sql = yield* SqlClient.SqlClient;
    const events = yield* OrchestrationEventStore;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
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
      INSERT INTO orchestration_v2_projection_metadata
        (projection_name, schema_version, last_sequence, updated_at)
      VALUES (${EVENT_LOG_PRUNE_MARK}, 1, ${latest}, '2000-01-01T00:00:00.000Z'),
             ('thread-projections', 1, ${latest}, '2000-01-01T00:00:00.000Z')
      ON CONFLICT(projection_name) DO UPDATE
        SET last_sequence = excluded.last_sequence, updated_at = excluded.updated_at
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

it.effect("runs the projection through RPC scope middleware and protects evidence queries", () =>
  Effect.gen(function* () {
    const subscribe = yield* makeProjectionSubscription();
    const group = ExodusRpcGroup.middleware(RpcScopeAuthorization);
    assert.isTrue(
      Object.values(EXODUS_WS_METHODS).every((method) => WsRpcGroup.requests.has(method)),
    );
    const handlers = group.toLayer({
      [EXODUS_WS_METHODS.subscribeProjection]: subscribe,
      [EXODUS_WS_METHODS.queryEvidence]: () => Effect.die("Unauthorized evidence handler ran"),
    });
    const readOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    assert.equal(
      (yield* readOnly[EXODUS_WS_METHODS.subscribeProjection]({ after: null }).pipe(
        Stream.take(1),
        Stream.runCollect,
      ))[0]?.kind,
      "snapshot",
    );
    const denied = yield* readOnly[EXODUS_WS_METHODS.queryEvidence]({
      kind: "request",
      requestId: envelope.requestId,
    }).pipe(Effect.flip);
    assert.equal(denied._tag, "EnvironmentAuthorizationError");

    const noScopes = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([]))),
    );
    const deniedStream = yield* noScopes[EXODUS_WS_METHODS.subscribeProjection]({
      after: null,
    }).pipe(Stream.take(1), Stream.runCollect, Effect.flip);
    assert.equal(deniedStream._tag, "EnvironmentAuthorizationError");
  }).pipe(Effect.provide(testLayer)),
);

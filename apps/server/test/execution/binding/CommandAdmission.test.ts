// @effect-diagnostics-next-line nodeBuiltinImport:off -- The crash fixture synchronizes SIGKILL over Node IPC.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, RunId, EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { SkillId } from "@exodus/contracts/execution";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { EffectOutboxV2 } from "../../../src/execution/engine/journal/EffectOutbox.ts";
import { OrchestrationEffectWorkerV2 } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import {
  requireActiveBot,
  requireExpectedVersion,
} from "../../../src/protocol/command/CommandPreconditions.ts";
import {
  admissionLayer,
  admitFixture,
  botId,
  databaseLayer,
  envelope,
  messageId,
  threadId,
} from "./Admission.testkit.ts";
import { recoveryLayer } from "./AdmissionRecovery.testkit.ts";

const tempDb = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-admission-" });
  return path.join(directory, "state.sqlite");
}).pipe(Effect.provide(NodeServices.layer));

const countBusinessWrites = Effect.fn("AdmissionFixture.countBusinessWrites")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly version: number;
    readonly receipts: number;
    readonly events: number;
    readonly effects: number;
  }>`
    SELECT COALESCE((SELECT version FROM exodus_bots WHERE bot_id = ${botId}), 0) AS version,
           (SELECT COUNT(*) FROM exodus_command_receipts WHERE request_id IS NOT NULL) AS receipts,
           (SELECT COUNT(*) FROM exodus_domain_events WHERE aggregate_kind = 'exodus') AS events,
           (SELECT COUNT(*) FROM orchestration_v2_effect_outbox WHERE effect_type = 'exodus.native.dispatch') AS effects
  `;
  return row;
});

it.effect(
  "concurrent same-key admission converges and changed payload or preconditions conflict",
  () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDb;
      yield* Effect.gen(function* () {
        const reordered = {
          ...envelope,
          payload: {
            skills: [
              { enabled: true, skillId: SkillId.make("pi_global:first") },
              { enabled: false, skillId: SkillId.make("pi_global:second") },
            ],
            botId,
          },
        };
        const [first, duplicate, conflict] = yield* Effect.all(
          [
            admitFixture(),
            admitFixture(reordered),
            admitFixture({ ...envelope, payload: { botId, skills: [] } }).pipe(Effect.flip),
          ],
          { concurrency: "unbounded" },
        );
        assert.deepEqual(first, duplicate);
        assert.deepEqual(conflict, { _tag: "request_conflict", requestId: envelope.requestId });
        const changedVersion = yield* admitFixture({
          ...envelope,
          expectedVersion: EntityVersion.make(1),
        }).pipe(Effect.flip);
        assert.deepEqual(changedVersion, conflict);
        assert.deepEqual(yield* countBusinessWrites(), {
          version: 1,
          receipts: 1,
          events: 1,
          effects: 1,
        });
      }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(databaseLayer(dbPath)))));
    }),
);

it.effect(
  "persists deterministic rejection, rolls back tentative writes, and respects deletion barriers",
  () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDb;
      yield* Effect.gen(function* () {
        yield* admitFixture(undefined, { enqueue: false });
        const sql = yield* SqlClient.SqlClient;
        const admission = yield* CommandAdmission;
        yield* requireExpectedVersion(null, 2);
        yield* requireExpectedVersion(2, 2);
        assert.deepEqual(yield* requireExpectedVersion(1, 2).pipe(Effect.flip), {
          _tag: "version_conflict",
          expectedVersion: 1,
          actualVersion: 2,
        });
        const rejected = {
          ...envelope,
          requestId: RequestId.make("request:version"),
          expectedVersion: EntityVersion.make(2),
        };
        const receipt = yield* admission.admit(
          rejected,
          Effect.gen(function* () {
            yield* sql`UPDATE exodus_bots SET name = 'tentative' WHERE bot_id = ${botId}`;
            yield* requireActiveBot(botId, rejected.expectedVersion);
            return { value: [], changes: [], effects: [] };
          }),
        );
        assert.deepEqual(receipt.outcome, {
          kind: "error",
          error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 },
        });
        assert.deepEqual(yield* sql`SELECT name FROM exodus_bots WHERE bot_id = ${botId}`, [
          { name: "Fixture" },
        ]);
        yield* sql`
        UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = updated_at
        WHERE bot_id = ${botId}
      `;
        const blocked = yield* admission.admit(
          { ...envelope, requestId: RequestId.make("request:deleting") },
          requireActiveBot(botId, null).pipe(Effect.as({ value: [], changes: [], effects: [] })),
        );
        assert.deepEqual(blocked.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
        assert.deepEqual(
          yield* admission.admit(
            rejected,
            Effect.die("cannot rerun a rejected command"),
            undefined,
            () => Effect.die("replay must not stage files"),
          ),
          receipt,
        );
      }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(databaseLayer(dbPath)))));
    }),
);

it.effect("internal commands freeze encoded outcomes and reject replay with stale identity", () =>
  Effect.gen(function* () {
    const dbPath = yield* tempDb;
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const admission = yield* CommandAdmission;
      const request = {
        requestId: RequestId.make("request:internal"),
        command: "room.member.invite",
        payload: { botId },
        encodeValue: (version: number) => Effect.succeed({ version }),
      };
      const write = Effect.succeed({ value: 2, changes: [], effects: [] });
      const forbidden = Effect.die("must not repeat or nest a write");
      assert.deepEqual(
        yield* sql.withTransaction(admission.admitInternal(request, forbidden)).pipe(Effect.flip),
        { _tag: "internal_fault" },
      );
      const receipt = yield* admission.admitInternal(request, write);
      assert.deepEqual(receipt.outcome, { kind: "success", value: { version: 2 } });
      assert.deepEqual(yield* admission.admitInternal(request, forbidden), receipt);
      const changed = { ...request, expectedVersion: 3 };
      assert.deepEqual(yield* admission.admitInternal(changed, forbidden).pipe(Effect.flip), {
        _tag: "request_conflict",
        requestId: request.requestId,
      });
    }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(databaseLayer(dbPath)))));
  }),
);

it.effect("internal replay checks live SQL authorization inside the receipt transaction", () =>
  Effect.gen(function* () {
    const dbPath = yield* tempDb;
    yield* Effect.gen(function* () {
      yield* admitFixture(undefined, { enqueue: false });
      const sql = yield* SqlClient.SqlClient;
      const admission = yield* CommandAdmission;
      const request = {
        requestId: RequestId.make("request:authorized-internal"),
        command: "fixture.authorized",
        payload: { botId },
        encodeValue: (value: number) => Effect.succeed(value),
      };
      const authorize = Effect.gen(function* () {
        assert.isTrue(Option.isSome(yield* Effect.serviceOption(sql.transactionService)));
        yield* requireActiveBot(botId, null).pipe(
          Effect.mapError(() => ({ _tag: "permission_denied" }) as const),
        );
      });
      const write = Effect.succeed({ value: 2, changes: [], effects: [] });
      const receipt = yield* admission.admitInternal(request, write, authorize);
      const noWrite = Effect.die("Replay must not write again");
      assert.deepEqual(yield* admission.admitInternal(request, noWrite, authorize), receipt);
      yield* sql`UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = updated_at
        WHERE bot_id = ${botId}`;
      assert.deepEqual(
        yield* admission.admitInternal(request, noWrite, authorize).pipe(Effect.flip),
        { _tag: "permission_denied" },
      );
    }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(databaseLayer(dbPath)))));
  }),
);

it.effect(
  "a receipt insert failure rolls back domain, projection and pending dispatch together",
  () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDb;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TRIGGER reject_receipt BEFORE INSERT ON exodus_command_receipts
        BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`;
        assert.deepEqual(yield* admitFixture().pipe(Effect.flip), { _tag: "internal_fault" });
        assert.deepEqual(yield* countBusinessWrites(), {
          version: 0,
          receipts: 0,
          events: 0,
          effects: 0,
        });
        yield* sql`DROP TRIGGER reject_receipt`;
        const receipt = yield* admitFixture();
        assert.deepEqual(
          yield* sql`SELECT json_array_length(native_commands_json) AS commands
          FROM exodus_command_receipts WHERE receipt_id = ${receipt.receiptId}`,
          [{ commands: 1 }],
        );
        assert.deepEqual(yield* countBusinessWrites(), {
          version: 1,
          receipts: 1,
          events: 1,
          effects: 1,
        });
      }).pipe(Effect.provide(admissionLayer.pipe(Layer.provideMerge(databaseLayer(dbPath)))));
    }),
);

it.effect(
  "allows native provider effects and Exodus dispatch to claim the same thread independently",
  () =>
    Effect.gen(function* () {
      const dbPath = yield* tempDb;
      yield* Effect.gen(function* () {
        const outbox = yield* EffectOutboxV2;
        yield* outbox.enqueue([
          {
            id: "native-provider-start",
            threadId,
            commandId: CommandId.make("native-provider"),
            request: { type: "provider-turn.start", runId: RunId.make("run:provider") },
          },
        ]);
        const provider = yield* outbox.claimNext({ workerId: "provider-worker" });
        assert.isTrue(Option.exists(provider, ({ id }) => id === "native-provider-start"));

        yield* admitFixture();
        const dispatch = yield* outbox.claimNext({ workerId: "dispatch-worker" });
        assert.isTrue(
          Option.exists(dispatch, ({ request }) => request.type === "exodus.native.dispatch"),
        );
        yield* admitFixture({ ...envelope, requestId: RequestId.make("request:next") });
        assert.isTrue(
          Option.isNone(yield* outbox.claimNext({ workerId: "another-dispatch-worker" })),
        );
      }).pipe(Effect.provide(recoveryLayer(dbPath)));
    }),
);

const killAt = Effect.fn("AdmissionFixture.killAt")(function* (dbPath: string, phase: string) {
  const reached = yield* Deferred.make<unknown>();
  const exited = yield* Deferred.make<readonly [number | null, NodeJS.Signals | null]>();
  const child = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = NodeChildProcess.fork(
        NodeURL.fileURLToPath(new URL("./admission-crash.fixture.ts", import.meta.url)),
        [dbPath, phase],
        {
          execArgv: [],
          stdio: ["ignore", "inherit", "inherit", "ipc"],
        },
      );
      child.once("message", (message) => Deferred.doneUnsafe(reached, Effect.succeed({ message })));
      child.once("exit", (code, signal) => {
        Deferred.doneUnsafe(reached, Effect.succeed({ code, signal }));
        Deferred.doneUnsafe(exited, Effect.succeed([code, signal]));
      });
      child.once("error", (error) => {
        Deferred.doneUnsafe(reached, Effect.die(error));
        Deferred.doneUnsafe(exited, Effect.die(error));
      });
      return child;
    }),
    (child) =>
      Effect.sync(() => child.kill("SIGKILL")).pipe(Effect.andThen(Deferred.await(exited))),
  );
  assert.deepEqual(yield* Deferred.await(reached), { message: phase });
  assert.isTrue(child.kill("SIGKILL"));
  assert.deepEqual(yield* Deferred.await(exited), [null, "SIGKILL"]);
}, Effect.scoped);

it.live.each(["before-commit", "after-commit", "mid-effect"] as const)(
  "recovers an actual SIGKILL at %s without duplicate native dispatch",
  (phase) =>
    Effect.gen(function* () {
      const dbPath = yield* tempDb;
      yield* killAt(dbPath, phase);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const outbox = yield* EffectOutboxV2;
        const worker = yield* OrchestrationEffectWorkerV2;
        const store = yield* OrchestrationEventStore;
        const previous = phase === "before-commit" ? 0 : 1;
        assert.deepEqual(yield* countBusinessWrites(), {
          version: previous,
          receipts: previous,
          events: previous,
          effects: previous,
        });
        const nativeReceipts = (commandType: string) => sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM exodus_command_receipts
        WHERE aggregate_id = ${threadId} AND command_type = ${commandType} AND status = 'accepted'
      `;
        assert.deepEqual(yield* nativeReceipts("message.dispatch"), [
          { count: phase === "mid-effect" ? 1 : 0 },
        ]);
        assert.deepEqual(yield* outbox.reconcileAfterProcessLoss, {
          cancelled: 0,
          requeued: 0,
        });
        const receipt = yield* admitFixture();
        assert.deepEqual(yield* admitFixture(), receipt);
        assert.equal(yield* worker.runOnce(), phase !== "mid-effect");
        const effects = yield* outbox.listByCommandId(
          CommandId.make(`server:exodus:receipt:${receipt.receiptId}`),
        );
        assert.lengthOf(effects, 1);
        assert.equal(effects[0]?.status, "succeeded");
        assert.equal(effects[0]?.attemptCount, 1);
        assert.deepEqual(yield* nativeReceipts("thread.create"), [{ count: 0 }]);
        const dispatchId = CommandId.make("server:exodus:dispatch:" + receipt.receiptId + ":0");
        assert.deepEqual(
          yield* sql`
            SELECT event_type AS kind, command_id AS commandId FROM exodus_domain_events
            WHERE stream_id = ${threadId} AND event_type IN ('thread.created', 'run.created')
            ORDER BY sequence
          `,
          [
            { kind: "thread.created", commandId: dispatchId },
            { kind: "run.created", commandId: dispatchId },
          ],
        );
        assert.deepEqual(yield* nativeReceipts("message.dispatch"), [{ count: 1 }]);
        assert.deepEqual(
          yield* sql`
        SELECT COUNT(*) AS count FROM exodus_domain_events
        WHERE stream_id = ${threadId} AND event_type = 'message.updated'
          AND json_extract(payload_json, '$.id') = ${messageId}
      `,
          [{ count: 1 }],
        );
        const throughSequence = yield* store.latestExodusSequence;
        const [delta] = yield* store.readExodusEventsPage({
          afterSequence: 0,
          throughSequence,
          limit: 2,
        });
        assert.equal(delta?.event.requestId, envelope.requestId);
        assert.deepEqual(yield* countBusinessWrites(), {
          version: 1,
          receipts: 1,
          events: 1,
          effects: 1,
        });
        assert.isTrue(Option.isNone(yield* outbox.claimNext({ workerId: "verification" })));
      }).pipe(Effect.provide(recoveryLayer(dbPath)));
    }),
);

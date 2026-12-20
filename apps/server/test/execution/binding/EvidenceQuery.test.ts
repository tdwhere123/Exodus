import { ThreadOrganizationWrites } from "../../../src/execution/engine/commands/thread/threadOrganization.ts";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  IsoDateTime,
  MessageId,
  ProjectId,
  EntityVersion,
  ReceiptId,
  RequestId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { SkillId } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ExecutionOutbox } from "../../../src/execution/outbox/EffectOutbox.ts";
import { BindingSend } from "../../../src/execution/engine/commands/dispatch/bindingSend.ts";
import { OrchestrationEffectWorkerV2 } from "../../../src/execution/engine/effects/EffectWorker.ts";
import { OrchestratorV2 } from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as EventRetention from "../../../src/platform/sqlite/EventRetention.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import { admitFixture, botId, envelope, instanceId, threadId } from "./Admission.testkit.ts";
import { recoveryLayer } from "./AdmissionRecovery.testkit.ts";
import { makeEvidenceQuery } from "../../../src/protocol/command/EvidenceQuery.ts";
import { ProjectionStoreV2 } from "../../../src/execution/engine/projection/ProjectionStore.ts";

const testLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-evidence-" });
    return EventRetention.layer.pipe(
      Layer.provideMerge(recoveryLayer(path.join(directory, "state.sqlite"))),
    );
  }),
).pipe(Layer.provide(NodeServices.layer));

it.effect(
  "reads the same admitted request before dispatch, after native acceptance, and after pruning",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const worker = yield* OrchestrationEffectWorkerV2;
      const outbox = yield* ExecutionOutbox;
      const maintenance = yield* EventRetention.EventRetention;
      const projectionReads = yield* ProjectionStoreV2;
      const query = yield* makeEvidenceQuery();
      const routing = traceSqlRouting();
      const attemptId = WorkAttemptId.make("attempt:evidence");
      const prompt = "private message sent to the fixture";
      const secret = "private authorization header kept in the outcome";
      const receipt = yield* admitFixture(envelope, {
        message: prompt,
        attemptId,
        response: [
          {
            botId,
            skillId: SkillId.make(`${prompt}:${secret}`),
            enabled: true,
            version: EntityVersion.make(1),
            updatedAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
          },
        ],
      });
      const effectId = `${receipt.receiptId}:0`;
      const read = query({ kind: "request", requestId: receipt.requestId });
      const fields = {
        kind: "found",
        requestId: receipt.requestId,
        receiptId: receipt.receiptId,
        attemptId,
        receiptOutcome: "success",
      } as const;
      const pending = yield* routing.trace(read);
      assert.deepEqual(pending, {
        ...fields,
        effects: [{ effectId, status: "pending" }],
        native: [],
      });
      assert.isNotEmpty(routing.queries);
      assert.isTrue(routing.queries.every(({ connection }) => connection === "reader"));

      assert.isTrue(yield* worker.runOnce());
      const accepted = yield* routing.trace(read);
      assert.isTrue(routing.queries.every(({ connection }) => connection === "reader"));
      const { runs } = yield* projectionReads.getThreadProjection(threadId);
      assert.lengthOf(runs, 1);
      const runId = runs[0]!.id;
      const dispatch = {
        commandId: CommandId.make(`server:exodus:dispatch:${effectId}`),
        threadId,
        runId,
      };
      assert.deepEqual(accepted, {
        ...fields,
        effects: [{ effectId, status: "succeeded" }],
        native: [dispatch],
      });
      assert.deepEqual(yield* query({ kind: "receipt", receiptId: receipt.receiptId }), accepted);
      assert.deepEqual(yield* query({ kind: "attempt", attemptId }), accepted);
      assert.notInclude(JSON.stringify(accepted), prompt);
      assert.notInclude(JSON.stringify(accepted), secret);

      const cancelled = yield* admitFixture({
        ...envelope,
        requestId: RequestId.make("request:cancelled"),
      });
      assert.deepEqual(
        yield* outbox.cancelUnsettled({
          threadId,
          effectTypes: ["exodus.native.dispatch"],
          reason: secret,
        }),
        [`${cancelled.receiptId}:0`],
      );
      assert.deepEqual(yield* query({ kind: "request", requestId: cancelled.requestId }), {
        kind: "found",
        requestId: cancelled.requestId,
        receiptId: cancelled.receiptId,
        attemptId: null,
        receiptOutcome: "success",
        effects: [{ effectId: `${cancelled.receiptId}:0`, status: "cancelled" }],
        native: [],
      });

      // Advance the native thread stream so maintenance may remove the dispatch events.
      yield* (yield* ThreadOrganizationWrites)({
        type: "thread.visit",
        commandId: CommandId.make("command:evidence-visit"),
        threadId,
        visitedAt: IsoDateTime.make("2026-11-20T00:00:00.000Z"),
        opened: true,
      });
      yield* maintenance.pruneEventStore();
      yield* TestClock.adjust("8 days");
      assert.equal(yield* outbox.pruneSettled, 2);
      assert.isAbove((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
      assert.deepEqual(
        yield* sql`
          SELECT event_type AS kind FROM exodus_domain_events WHERE command_id = ${dispatch.commandId}
        `,
        // The thread's replay anchor now belongs to this same delivery.
        [{ kind: "thread.created" }],
      );
      assert.deepEqual(yield* read, {
        ...fields,
        effects: [],
        native: [{ ...dispatch, runId: null }],
      });
      assert.deepEqual(yield* query({ kind: "receipt", receiptId: ReceiptId.make("missing") }), {
        kind: "not_found",
      });
    }).pipe(Effect.provide(testLayer)),
);

it.effect("links a user dispatch to its own run when sending releases the held queue", () =>
  Effect.gen(function* () {
    const orchestrator = yield* OrchestratorV2;
    const projectionReads = yield* ProjectionStoreV2;
    const worker = yield* OrchestrationEffectWorkerV2;
    const sql = yield* SqlClient.SqlClient;
    const query = yield* makeEvidenceQuery();

    yield* admitFixture();
    assert.isTrue(yield* worker.runOnce());
    const queuedMessageId = MessageId.make("message:queued-before-stop");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("command:queue-before-stop"),
      threadId,
      messageId: queuedMessageId,
      text: "Queued before Stop",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "system",
      creationSource: "server",
    });
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("command:hold-queue"),
      threadId,
    });
    const stopped = yield* projectionReads.getThreadProjection(threadId);
    const held = stopped.runs.find((run) => run.userMessageId === queuedMessageId)!;
    assert.equal(held.status, "queued");
    assert.isDefined(stopped.thread.queuePause?.hold);

    const incomingMessageId = MessageId.make("message:releases-held-queue");
    const receipt = yield* admitFixture(
      { ...envelope, requestId: RequestId.make("request:releases-held-queue") },
      {
        dispatch: {
          messageId: incomingMessageId,
          createdBy: "user",
          creationSource: "web",
          heldQueueDisposition: {
            action: "clear_and_send",
            expectedPauseVersion: stopped.thread.queuePause!.version,
          },
        },
      },
    );
    assert.isTrue(yield* worker.runOnce());

    const projection = yield* projectionReads.getThreadProjection(threadId);
    const incoming = projection.runs.find((run) => run.userMessageId === incomingMessageId)!;
    const commandId = CommandId.make(`server:exodus:dispatch:${receipt.receiptId}:0`);
    assert.deepEqual(
      yield* sql`
        SELECT event_type AS type, payload_json ->> '$.id' AS runId
        FROM exodus_domain_events
        WHERE command_id = ${commandId} AND event_type IN ('run.updated', 'run.created')
        ORDER BY sequence LIMIT 2
      `,
      [
        { type: "run.updated", runId: held.id },
        { type: "run.created", runId: incoming.id },
      ],
    );
    const evidence = yield* query({ kind: "request", requestId: receipt.requestId });
    assert(evidence.kind === "found");
    assert.deepEqual(
      evidence.native.find((record) => record.commandId === commandId),
      {
        commandId,
        threadId,
        runId: incoming.id,
      },
    );
  }).pipe(Effect.provide(testLayer)),
);

it.effect.each([{ secret: "x" }, 123] as const)(
  "does not persist a receipt when encodeOutcome rejects untyped attempt IDs (%j)",
  (attemptId) =>
    Effect.gen(function* () {
      const requestId = RequestId.make(
        typeof attemptId === "number" ? "request:untyped-number" : "request:untyped-object",
      );
      const failed = yield* admitFixture(
        { ...envelope, requestId },
        { enqueue: false, response: { attemptId } as never },
      ).pipe(Effect.flip);
      assert.deepEqual(failed, { _tag: "internal_fault" });
      const query = yield* makeEvidenceQuery();
      assert.deepEqual(yield* query({ kind: "request", requestId }), { kind: "not_found" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect.each([{ secret: "x" }, 123] as const)(
  "does not persist a receipt when insert rejects untyped attempt IDs (%j)",
  (attemptId) =>
    Effect.gen(function* () {
      const requestId = RequestId.make(
        typeof attemptId === "number" ? "request:attempt-number" : "request:attempt-object",
      );
      const failed = yield* admitFixture(
        { ...envelope, requestId },
        { enqueue: false, attemptId: attemptId as never },
      ).pipe(Effect.flip);
      assert.deepEqual(failed, { _tag: "internal_fault" });
      const query = yield* makeEvidenceQuery();
      assert.deepEqual(yield* query({ kind: "request", requestId }), { kind: "not_found" });
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "resumes a pending binding delivery when the thread was already opened before restart",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const worker = yield* OrchestrationEffectWorkerV2;
      const orchestrator = yield* OrchestratorV2;
      const projectionReads = yield* ProjectionStoreV2;
      const receipt = yield* admitFixture();
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("server:exodus:create:" + threadId),
        threadId,
        projectId: ProjectId.make("project:admission"),
        title: "Admission fixture",
        modelSelection: { instanceId, model: "fixture-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "system",
        creationSource: "server",
      });
      assert.isTrue(yield* worker.runOnce());
      assert.deepEqual(yield* admitFixture(), receipt);
      const { runs, messages } = yield* projectionReads.getThreadProjection(threadId);
      assert.lengthOf(runs, 1);
      assert.lengthOf(messages, 1);
      assert.deepEqual(
        yield* sql`
      SELECT COUNT(*) AS count FROM exodus_domain_events
      WHERE stream_id = ${threadId} AND event_type = 'thread.created'
    `,
        [{ count: 1 }],
      );
    }).pipe(Effect.provide(testLayer)),
);

it.effect("a failed Run commit also rolls back the opening event and its delivery receipt", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const worker = yield* OrchestrationEffectWorkerV2;
    const receipt = yield* admitFixture();
    yield* sql`
      CREATE TEMP TRIGGER fail_first_run BEFORE INSERT ON exodus_domain_events
      WHEN NEW.event_type = 'run.created'
      BEGIN SELECT RAISE(ABORT, 'failed first Run'); END
    `;
    assert.isTrue(yield* worker.runOnce());
    assert.deepEqual(
      yield* sql`
      SELECT
        (SELECT COUNT(*) FROM exodus_domain_events WHERE stream_id = ${threadId}) AS events,
        (SELECT COUNT(*) FROM exodus_command_receipts WHERE aggregate_id = ${threadId}) AS receipts,
        (SELECT COUNT(*) FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId}) AS threads
    `,
      [{ events: 0, receipts: 0, threads: 0 }],
    );
    yield* sql`DROP TRIGGER fail_first_run`;
    yield* TestClock.adjust("1 minute");
    // The worker cannot infer a rollback from a missing receipt. Only a late receipt
    // for the same command can release this hold, even across recovery.
    const outbox = yield* ExecutionOutbox;
    const commandId = CommandId.make("server:exodus:receipt:" + receipt.receiptId);
    const [held] = yield* outbox.listByCommandId(commandId);
    assert.include(held, {
      status: "cancelled",
      outcomeCode: "unknown_native_effect",
      attemptCount: 1,
    });
    yield* outbox.reconcileAfterProcessLoss;
    assert.isFalse(yield* worker.runOnce());
    if (held?.request.type !== "exodus.native.dispatch")
      return yield* Effect.die("Missing dispatch");
    const send = yield* BindingSend;
    yield* send({ ...held, request: held.request });
    yield* outbox.reconcileAfterProcessLoss;
    const [settled] = yield* outbox.listByCommandId(commandId);
    assert.include(settled, { status: "succeeded", attemptCount: 1 });
    const projection = yield* (yield* ProjectionStoreV2).getThreadProjection(threadId);
    assert.lengthOf(projection.runs, 1);
    assert.lengthOf(projection.messages, 1);
  }).pipe(Effect.provide(testLayer)),
);

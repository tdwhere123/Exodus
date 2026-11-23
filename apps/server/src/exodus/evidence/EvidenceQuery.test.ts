import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, IsoDateTime } from "@t3tools/contracts";
import { ReceiptId, RequestId, WorkAttemptId } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { EffectOutboxV2 } from "../../orchestration-v2/EffectOutbox.ts";
import { OrchestrationEffectWorkerV2 } from "../../orchestration-v2/EffectWorker.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../../orchestration-v2/ProjectionMaintenance.ts";
import { traceSqlRouting } from "../../persistence/testkit/SqliteRouting.ts";
import { admitFixture, envelope, threadId } from "../admission/Admission.testkit.ts";
import { recoveryLayer } from "../admission/AdmissionRecovery.testkit.ts";
import { makeEvidenceQuery } from "./EvidenceQuery.ts";

const testLayer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-evidence-" });
    return ProjectionMaintenance.layer.pipe(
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
      const outbox = yield* EffectOutboxV2;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const orchestrator = yield* OrchestratorV2;
      const query = yield* makeEvidenceQuery();
      const routing = traceSqlRouting();
      const attemptId = WorkAttemptId.make("attempt:evidence");
      const prompt = "private message sent to the fixture";
      const secret = "private authorization header kept in the outcome";
      const receipt = yield* admitFixture(envelope, {
        message: prompt,
        response: { attemptId, prompt, headers: { Authorization: secret } },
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
      const { runs } = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(runs, 1);
      const runId = runs[0]!.id;
      const create = {
        commandId: CommandId.make(`server:exodus:create:${threadId}`),
        threadId,
        runId: null,
      };
      const dispatch = {
        commandId: CommandId.make(`server:exodus:dispatch:${effectId}`),
        threadId,
        runId,
      };
      assert.deepEqual(accepted, {
        ...fields,
        effects: [{ effectId, status: "succeeded" }],
        native: [create, dispatch],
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
      yield* orchestrator.dispatch({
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
      SELECT command_id FROM orchestration_events WHERE command_id = ${dispatch.commandId}
    `,
        [],
      );
      assert.deepEqual(yield* read, {
        ...fields,
        effects: [],
        native: [create, { ...dispatch, runId: null }],
      });
      assert.deepEqual(yield* query({ kind: "receipt", receiptId: ReceiptId.make("missing") }), {
        kind: "not_found",
      });
    }).pipe(Effect.provide(testLayer)),
);

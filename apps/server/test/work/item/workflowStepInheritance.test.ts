import { expect, it } from "@effect/vitest";
import { Revision } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
  readWorkerFanOut,
} from "../../../src/execution/binding/workerCausality.ts";
import {
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";

import {
  decodeStartWorkerResult,
  baseTime,
  makeWorkflowLayer,
  seedBotsAndProjects,
  insertWorkflowRun,
  insertRunningStep,
  startWorkflowStep,
  dispatchQueuedWorker,
  readFrozenWorkerCausality,
  seedPriorWorkerSource,
} from "./workflowStepCausality.testkit.ts";

it.effect(
  "preserves inherited foreign and workflow roots across same-run dispatch, resume, and limits without self-incrementing",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      const foreignRootId = "origin-foreign-root";
      const priorSourceId = yield* seedPriorWorkerSource({
        suffix: "inherited",
        originRunId: "wf-foreign-origin",
        causalRootId: foreignRootId,
        causalDepth: MAX_WORKER_CAUSAL_DEPTH - 2,
      });
      const runId = "wf-inherit-run";
      const workflowRootId = `workflow:${runId}`;
      yield* insertWorkflowRun({ runId, workflow: "follow" });
      yield* insertRunningStep(runId, "step-1");

      // W1 inherits a deeper foreign root via explicitSources while retaining workflow:R1.
      const s1 = yield* startWorkflowStep({
        requestId: "req-inherit-s1",
        runId,
        stepName: "step-1",
        explicitSources: [{ sourceId: priorSourceId, revision: Revision.make(1) }],
      });
      if (s1.outcome.kind !== "success") {
        return yield* Effect.die(`Expected step-1 admission: ${JSON.stringify(s1)}`);
      }
      const w1 = decodeStartWorkerResult(s1.outcome.value);
      expect(w1.workItem.causalRootId).toBe(foreignRootId);
      expect(w1.workItem.causalDepth).toBe(MAX_WORKER_CAUSAL_DEPTH - 1);
      expect(yield* dispatchQueuedWorker(w1.childThreadId)).toBe(1);
      expect(yield* readFrozenWorkerCausality(w1.attempt.executionSnapshotId!)).toEqual({
        rootId: foreignRootId,
        depth: MAX_WORKER_CAUSAL_DEPTH - 1,
        roots: [
          { rootId: foreignRootId, depth: MAX_WORKER_CAUSAL_DEPTH - 1 },
          { rootId: workflowRootId, depth: 1 },
        ],
      });

      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: w1.attempt.attemptId,
          outcome: "completed",
          result: null,
        }),
      );
      yield* sql`
        UPDATE workflow_steps SET status = 'completed', ended_at = ${baseTime}
        WHERE run_id = ${runId} AND name = 'step-1'
      `;
      yield* TestClock.adjust("1 second");

      // W2 in the same run omits explicitSources; admission inherits W1 and dispatch must freeze both roots.
      yield* insertRunningStep(runId, "step-2");
      yield* insertRunningStep(runId, "step-2-parallel");
      const s2 = yield* startWorkflowStep({
        requestId: "req-inherit-s2",
        runId,
        stepName: "step-2",
      });
      if (s2.outcome.kind !== "success") {
        return yield* Effect.die(`Expected step-2 admission: ${JSON.stringify(s2)}`);
      }
      const w2 = decodeStartWorkerResult(s2.outcome.value);
      expect(w2.workItem.causalRootId).toBe(foreignRootId);
      expect(w2.workItem.causalDepth).toBe(MAX_WORKER_CAUSAL_DEPTH);

      const s2Parallel = yield* startWorkflowStep({
        requestId: "req-inherit-s2-parallel",
        runId,
        stepName: "step-2-parallel",
      });
      if (s2Parallel.outcome.kind !== "success") {
        return yield* Effect.die(
          `Expected step-2-parallel admission: ${JSON.stringify(s2Parallel)}`,
        );
      }
      const w2Parallel = decodeStartWorkerResult(s2Parallel.outcome.value);
      expect(w2Parallel.workItem.causalRootId).toBe(foreignRootId);
      expect(w2Parallel.workItem.causalDepth).toBe(MAX_WORKER_CAUSAL_DEPTH);

      const expectedW2Causality = {
        rootId: foreignRootId,
        depth: MAX_WORKER_CAUSAL_DEPTH,
        roots: [
          { rootId: foreignRootId, depth: MAX_WORKER_CAUSAL_DEPTH },
          { rootId: workflowRootId, depth: 2 },
        ],
      };
      expect(yield* dispatchQueuedWorker(w2.childThreadId)).toBe(1);
      expect(yield* readWorkAttemptInTx(w2.attempt.attemptId)).toMatchObject({
        phase: "accepted",
        terminalOutcome: null,
      });
      expect(yield* readFrozenWorkerCausality(w2.attempt.executionSnapshotId!)).toEqual(
        expectedW2Causality,
      );

      // Settling W2 as failed before W2-parallel dispatches must not self-increment W2-parallel.
      yield* TestClock.adjust("1 second");
      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: w2.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "step-2 failed",
        }),
      );
      expect(yield* dispatchQueuedWorker(w2Parallel.childThreadId)).toBe(1);
      expect(yield* readFrozenWorkerCausality(w2Parallel.attempt.executionSnapshotId!)).toEqual(
        expectedW2Causality,
      );

      // Resuming failed W2 without explicitSources reuses the WorkItem and freezes the same depths.
      yield* sql`
        UPDATE workflow_steps SET attempts = 2, status = 'running', ended_at = NULL
        WHERE run_id = ${runId} AND name = 'step-2'
      `;
      const s2Retry = yield* startWorkflowStep({
        requestId: "req-inherit-s2-retry",
        runId,
        stepName: "step-2",
      });
      if (s2Retry.outcome.kind !== "success") {
        return yield* Effect.die(`Expected step-2 resume admission: ${JSON.stringify(s2Retry)}`);
      }
      const w2Retry = decodeStartWorkerResult(s2Retry.outcome.value);
      expect(w2Retry.workItem.workItemId).toBe(w2.workItem.workItemId);
      expect(w2Retry.attempt.attemptOrdinal).toBe(2);
      expect(w2Retry.workItem.causalRootId).toBe(foreignRootId);
      expect(w2Retry.workItem.causalDepth).toBe(MAX_WORKER_CAUSAL_DEPTH);
      expect(yield* dispatchQueuedWorker(w2Retry.childThreadId)).toBe(1);
      expect(yield* readFrozenWorkerCausality(w2Retry.attempt.executionSnapshotId!)).toEqual(
        expectedW2Causality,
      );

      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: w2Retry.attempt.attemptId,
          outcome: "completed",
          result: null,
        }),
      );
      const w2CompletedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE workflow_steps SET status = 'completed', ended_at = ${w2CompletedAt}
        WHERE run_id = ${runId} AND name = 'step-2'
      `;

      // A follow-up step after W2 exceeds MAX_WORKER_CAUSAL_DEPTH and cannot bypass depth limits.
      yield* insertRunningStep(runId, "step-3");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-inherit-s3-overflow",
          runId,
          stepName: "step-3",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* readWorkerFanOut(foreignRootId)).toBe(4);
      expect(yield* readWorkerFanOut(workflowRootId)).toBe(3);
    }).pipe(Effect.provide(makeWorkflowLayer("wf-step-causal-inherited-"))),
);

it.effect.each(["foreign", "workflow"] as const)(
  "enforces the inherited %s root's fan-out at admission and dispatch",
  (limited) =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      const foreignRoot = "origin-foreign";
      const runId = "wf-inherit";
      const workflowRoot = `workflow:${runId}`;
      const sourceId = yield* seedPriorWorkerSource({
        suffix: "fanout",
        originRunId: "wf-foreign",
        causalRootId: foreignRoot,
        causalDepth: MAX_WORKER_CAUSAL_DEPTH - 2,
      });
      yield* insertWorkflowRun({ runId, workflow: "follow" });
      const admit = Effect.fn("WorkflowInheritance.admit")(function* (stepName: string) {
        yield* insertRunningStep(runId, stepName);
        const receipt = yield* startWorkflowStep({
          requestId: `req-${stepName}`,
          runId,
          stepName,
          ...(stepName === "inherit" && {
            explicitSources: [{ sourceId, revision: Revision.make(1) }],
          }),
        });
        if (receipt.outcome.kind !== "success") {
          return yield* Effect.die(
            `Expected admission for ${stepName}: ${JSON.stringify(receipt)}`,
          );
        }
        return decodeStartWorkerResult(receipt.outcome.value);
      });
      // The external source already accounts for one slot. Two native siblings
      // instead make the workflow root the first to fill.
      if (limited === "workflow") {
        yield* admit("native-1");
        yield* admit("native-2");
      }
      const first = yield* admit("inherit");
      expect(yield* dispatchQueuedWorker(first.childThreadId)).toBe(1);
      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: first.attempt.attemptId,
          outcome: "completed",
          result: null,
        }),
      );
      yield* sql`UPDATE workflow_steps SET status = 'completed', ended_at = ${baseTime}
        WHERE run_id = ${runId} AND name = 'inherit'`;
      yield* TestClock.adjust("1 second");
      const root = limited === "foreign" ? foreignRoot : workflowRoot;
      const spare = limited === "foreign" ? workflowRoot : foreignRoot;
      const used = limited === "foreign" ? 2 : 3;
      for (let i = used; i < MAX_WORKER_CAUSAL_FAN_OUT - 1; i++) {
        yield* admit(`parallel-${i}`);
      }
      const last = yield* admit("last");
      expect(yield* readWorkerFanOut(root)).toBe(MAX_WORKER_CAUSAL_FAN_OUT);
      expect(yield* readWorkerFanOut(spare)).toBe(MAX_WORKER_CAUSAL_FAN_OUT - 1);
      yield* insertRunningStep(runId, "overflow");
      expect(
        (yield* startWorkflowStep({ requestId: "req-overflow", runId, stepName: "overflow" }))
          .outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      // Another producer consumes the remaining capacity before dispatch.
      yield* seedPriorWorkerSource({
        suffix: "extra",
        originRunId: "wf-extra",
        causalRootId: root,
        causalDepth: 1,
      });
      expect(yield* dispatchQueuedWorker(last.childThreadId)).toBe(0);
      expect(yield* readWorkAttemptInTx(last.attempt.attemptId)).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "failed",
        runId: null,
      });
    }).pipe(Effect.provide(makeWorkflowLayer(`wf-fanout-${limited}-`))),
);

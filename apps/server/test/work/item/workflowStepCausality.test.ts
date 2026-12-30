import { expect, it } from "@effect/vitest";
import {
  BindingId,
  NonNegativeInt,
  RequestId,
  Revision,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { AutomationGrants } from "../../../src/automation/grant/automationGrants.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import {
  MAX_WORKER_CAUSAL_DEPTH,
  MAX_WORKER_CAUSAL_FAN_OUT,
} from "../../../src/execution/binding/workerCausality.ts";
import { recordUsageCostInTx } from "../../../src/execution/usage/usageBudget.ts";
import {
  edgePrefix,
  edgeSuffix,
} from "../../../src/execution/binding/continuation/workflowAuthority.ts";
import {
  markAttemptDispatchUnknownInTx,
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { insertBinding, otherBotId, projectA } from "../../access/session/Authorization.testkit.ts";

import {
  decodeStartWorkerResult,
  baseTime,
  makeWorkflowLayer,
  seedBotsAndProjects,
  insertWorkflowRun,
  insertRunningStep,
  startWorkflowStep,
  dispatchQueuedWorker,
  seedAutomationWorkflow,
} from "./workflowStepCausality.testkit.ts";

it.effect(
  "derives workflow_step causality from trusted lineage and formal sources, forbids caller override or depth reset, and bounds native fan-out without double-counting replays",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      yield* insertWorkflowRun({ runId: "wf-native-root", workflow: "root" });
      yield* insertRunningStep("wf-native-root", "step-forged");

      // Caller-supplied causalRootId / causalDepth must be rejected before creating work.
      const forgedRoot = yield* startWorkflowStep({
        requestId: "req-forged-root",
        runId: "wf-native-root",
        stepName: "step-forged",
        causalRootId: "forged-root",
      });
      expect(forgedRoot.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      const forgedDepth = yield* startWorkflowStep({
        requestId: "req-forged-depth",
        runId: "wf-native-root",
        stepName: "step-forged",
        causalDepth: NonNegativeInt.make(0),
      });
      expect(forgedDepth.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);

      // Sequential steps advance depth; parallel running sibling shares depth and counts fan-out.
      yield* insertRunningStep("wf-native-root", "step-1");
      yield* insertRunningStep("wf-native-root", "step-1-parallel");
      const s1 = yield* startWorkflowStep({
        requestId: "req-native-s1",
        runId: "wf-native-root",
        stepName: "step-1",
      });
      if (s1.outcome.kind !== "success") return yield* Effect.die("Expected step-1 admission");
      const w1 = decodeStartWorkerResult(s1.outcome.value);
      expect(w1.workItem.causalRootId).toBe("workflow:wf-native-root");
      expect(w1.workItem.causalDepth).toBe(1);

      const s1Parallel = yield* startWorkflowStep({
        requestId: "req-native-s1-par",
        runId: "wf-native-root",
        stepName: "step-1-parallel",
      });
      if (s1Parallel.outcome.kind !== "success") {
        return yield* Effect.die("Expected parallel sibling admission");
      }
      const w1Parallel = decodeStartWorkerResult(s1Parallel.outcome.value);
      expect(w1Parallel.workItem.causalRootId).toBe("workflow:wf-native-root");
      expect(w1Parallel.workItem.causalDepth).toBe(1);

      // Completing step-1 makes subsequent steps advance depth through MAX_WORKER_CAUSAL_DEPTH.
      yield* sql`
        UPDATE workflow_steps SET status = 'completed', ended_at = ${baseTime}
        WHERE run_id = 'wf-native-root' AND name = 'step-1'
      `;
      // Dispatching the already-admitted parallel sibling after step-1 completed keeps its frozen depth.
      expect(yield* dispatchQueuedWorker(w1Parallel.childThreadId)).toBe(1);

      for (let stepDepth = 2; stepDepth <= MAX_WORKER_CAUSAL_DEPTH; stepDepth++) {
        const name = `step-${stepDepth}`;
        yield* insertRunningStep("wf-native-root", name);
        const admitted = yield* startWorkflowStep({
          requestId: `req-native-s${stepDepth}`,
          runId: "wf-native-root",
          stepName: name,
        });
        if (admitted.outcome.kind !== "success") {
          return yield* Effect.die(`Expected ${name} admission`);
        }
        const decoded = decodeStartWorkerResult(admitted.outcome.value);
        expect(decoded.workItem.causalRootId).toBe("workflow:wf-native-root");
        expect(decoded.workItem.causalDepth).toBe(stepDepth);
        yield* sql`
          UPDATE workflow_steps SET status = 'completed', ended_at = ${baseTime}
          WHERE run_id = 'wf-native-root' AND name = ${name}
        `;
      }
      const overflowName = `step-${MAX_WORKER_CAUSAL_DEPTH + 1}`;
      yield* insertRunningStep("wf-native-root", overflowName);
      const depthExceeded = yield* startWorkflowStep({
        requestId: "req-native-depth-overflow",
        runId: "wf-native-root",
        stepName: overflowName,
      });
      expect(depthExceeded.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });

      // Explicit formal source from a prior admitted Worker propagates its causal root & depth (+1).
      const priorWorkId = WorkItemId.make("work-prior-deep");
      const priorAttemptId = WorkAttemptId.make("attempt-prior-deep");
      const priorThreadId = ThreadId.make("worker-prior-deep");
      const priorBindingId = BindingId.make("binding-prior-deep");
      const priorSourceId = SourceId.make("src-prior-worker-msg");
      yield* insertBinding({
        bindingId: priorBindingId,
        conversationId: null as never,
        botId: otherBotId,
        kind: "ephemeral_worker",
        projectId: projectA,
        threadId: priorThreadId,
      });
      yield* insertWorkflowRun({ runId: "wf-prior-origin", workflow: "origin" });
      yield* insertRunningStep("wf-prior-origin", "deep-step");
      yield* sql`
        INSERT INTO exodus_work_items (
          work_item_id, goal, completion_condition, origin_initiator_kind,
          workflow_run_id, workflow_step_name, origin_audience_json, responsible_bot_id,
          project_id, status, causal_root_id, causal_depth, version, created_at, updated_at
        ) VALUES (
          ${priorWorkId}, 'Prior step', 'Report', 'workflow_step',
          'wf-prior-origin', 'deep-step',
          json_object('kind', 'bot_private', 'botId', ${otherBotId}), ${otherBotId},
          ${projectA}, 'completed', 'origin-bot-root', ${MAX_WORKER_CAUSAL_DEPTH - 1},
          1, ${baseTime}, ${baseTime}
        )
      `;
      yield* sql`
        INSERT INTO exodus_work_attempts (
          attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
          launch_mode, phase, terminal_outcome, version, created_at, updated_at
        ) VALUES (
          ${priorAttemptId}, ${priorWorkId}, 1, ${priorBindingId}, ${priorThreadId},
          'idle_standalone', 'result_committed', 'completed', 1, ${baseTime}, ${baseTime}
        )
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          ${priorSourceId}, 'bot_private', ${otherBotId}, 'thread_message',
          ${priorThreadId}, 'msg-prior-worker', 'bot', ${otherBotId},
          1, 'digest-prior', 'committed', ${baseTime}, NULL
        )
      `;
      yield* insertWorkflowRun({ runId: "wf-from-source", workflow: "follow" });
      yield* insertRunningStep("wf-from-source", "consume-source");
      const fromSource = yield* startWorkflowStep({
        requestId: "req-from-source-1",
        runId: "wf-from-source",
        stepName: "consume-source",
        explicitSources: [{ sourceId: priorSourceId, revision: Revision.make(1) }],
      });
      if (fromSource.outcome.kind !== "success") {
        return yield* Effect.die(`Expected source continuation: ${JSON.stringify(fromSource)}`);
      }
      const fromSourceWork = decodeStartWorkerResult(fromSource.outcome.value);
      expect(fromSourceWork.workItem.causalRootId).toBe("origin-bot-root");
      expect(fromSourceWork.workItem.causalDepth).toBe(MAX_WORKER_CAUSAL_DEPTH);
      expect(yield* dispatchQueuedWorker(fromSourceWork.childThreadId)).toBe(1);

      // Follow-up step in wf-from-source cannot reset depth back to 1 even without explicitSources.
      yield* sql`
        UPDATE workflow_steps SET status = 'completed', ended_at = ${baseTime}
        WHERE run_id = 'wf-from-source' AND name = 'consume-source'
      `;
      yield* insertRunningStep("wf-from-source", "after-source");
      const afterSource = yield* startWorkflowStep({
        requestId: "req-from-source-2",
        runId: "wf-from-source",
        stepName: "after-source",
      });
      expect(afterSource.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      // Native fan-out bound (MAX_WORKER_CAUSAL_FAN_OUT = 16) and idempotent replay at limit.
      yield* insertWorkflowRun({ runId: "wf-fanout-native", workflow: "fan" });
      let lastReceipt: Awaited<Effect.Success<ReturnType<typeof startWorkflowStep>>> | undefined;
      for (let index = 1; index <= MAX_WORKER_CAUSAL_FAN_OUT; index++) {
        const stepName = `branch-${index}`;
        yield* insertRunningStep("wf-fanout-native", stepName);
        lastReceipt = yield* startWorkflowStep({
          requestId: `req-fanout-${index}`,
          runId: "wf-fanout-native",
          stepName,
        });
        expect(lastReceipt.outcome.kind).toBe("success");
      }
      // Exact requestId replay at the fan-out boundary returns the stored receipt without double-counting.
      const replayed = yield* startWorkflowStep({
        requestId: `req-fanout-${MAX_WORKER_CAUSAL_FAN_OUT}`,
        runId: "wf-fanout-native",
        stepName: `branch-${MAX_WORKER_CAUSAL_FAN_OUT}`,
      });
      expect(replayed).toEqual(lastReceipt);

      // A different requestId for an already-admitted (runId, stepName) is cleanly rejected.
      const dupStep = yield* startWorkflowStep({
        requestId: "req-fanout-dup-step",
        runId: "wf-fanout-native",
        stepName: "branch-1",
      });
      expect(dupStep.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });

      // The 17th distinct step exceeds MAX_WORKER_CAUSAL_FAN_OUT.
      yield* insertRunningStep("wf-fanout-native", "branch-overflow");
      const fanoutExceeded = yield* startWorkflowStep({
        requestId: "req-fanout-overflow",
        runId: "wf-fanout-native",
        stepName: "branch-overflow",
      });
      expect(fanoutExceeded.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });
    }).pipe(Effect.provide(makeWorkflowLayer("wf-step-causal-native-"))),
);

it.effect(
  "enforces automation grant, pause, concurrency, unknown-outcome, depth, fan-out, and dispatch rechecks for workflow_step Workers",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      const { grantId, subscriptionId, ruleId } = yield* seedAutomationWorkflow({
        suffix: "bcast",
        rootRunId: "wf-auto-root",
        deliveryId: "deliv-auto-bcast",
        causalRootId: "occ-auto-root",
        maxDepth: 3,
        maxFanOut: 6, // Leave room for the stale grant check after both child runs and Workers.
        maxConcurrency: 1,
        rootStatus: "completed",
        rootEndedAt: baseTime,
      });
      // Broadcast-linked child workflow inherits automation delivery even after sender ended.
      yield* insertWorkflowRun({ runId: "wf-auto-bcast", workflow: "bcast", status: "running" });
      yield* sql`
        INSERT INTO workflow_marks (run_id, name, count)
        VALUES ('wf-auto-bcast', ${`${edgePrefix}wf-auto-root${edgeSuffix}`}, 1)
      `;
      yield* insertRunningStep("wf-auto-bcast", "step-1");

      // Audience escalation beyond automation grant is denied.
      const escalated = yield* startWorkflowStep({
        requestId: "req-auto-escalate",
        runId: "wf-auto-bcast",
        stepName: "step-1",
        audience: { kind: "project", projectId: projectA },
      });
      expect(escalated.outcome).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      // Valid step-1 succeeds at depth 2 (delivery depth 0 + lineage length 2) and pins automationGrant.
      const s1 = yield* startWorkflowStep({
        requestId: "req-auto-s1",
        runId: "wf-auto-bcast",
        stepName: "step-1",
      });
      if (s1.outcome.kind !== "success") {
        return yield* Effect.die(`Expected automation step-1: ${JSON.stringify(s1)}`);
      }
      const w1 = decodeStartWorkerResult(s1.outcome.value);
      expect(w1.workItem.causalRootId).toBe("occ-auto-root");
      expect(w1.workItem.causalDepth).toBe(2);
      const snap1 = yield* readExecutionSnapshot({ snapshotId: w1.attempt.executionSnapshotId! });
      expect(snap1?.automationGrant).toMatchObject({
        grantId,
        grantRevision: 1,
        actionVersion: 1,
        causalRootId: "occ-auto-root",
        causalParentId: "wf-auto-bcast",
        causalDepth: 2,
      });
      // Dispatching step-1 under maxConcurrency=1 succeeds without double-counting itself.
      expect(yield* dispatchQueuedWorker(w1.childThreadId)).toBe(1);

      // Concurrent step-2 is blocked while step-1 is still open/running (maxConcurrency = 1).
      yield* insertRunningStep("wf-auto-bcast", "step-2");
      const concurrentBlocked = yield* startWorkflowStep({
        requestId: "req-auto-s2-concurrent",
        runId: "wf-auto-bcast",
        stepName: "step-2",
      });
      expect(concurrentBlocked.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });

      // Unknown dispatch outcome still occupies concurrency (unknown never proves non-execution).
      yield* sql.withTransaction(
        markAttemptDispatchUnknownInTx({ attemptId: w1.attempt.attemptId, wait: true }),
      );
      const unknownBlocked = yield* startWorkflowStep({
        requestId: "req-auto-s2-unknown",
        runId: "wf-auto-bcast",
        stepName: "step-2",
      });
      expect(unknownBlocked.outcome).toEqual({
        kind: "error",
        error: { _tag: "permission_denied" },
      });

      // Once step-1 fails terminally (waiting_reason = 'failed'), fallback step-2 can run (depth 3).
      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: w1.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "step-1 failed",
        }),
      );
      yield* sql`
        UPDATE workflow_steps SET status = 'failed', ended_at = ${baseTime}
        WHERE run_id = 'wf-auto-bcast' AND name = 'step-1'
      `;

      // Pausing rule, subscription, workflow run, held flag, or revoking grant each blocks step-2.
      yield* sql`UPDATE exodus_observation_rules SET status = 'paused' WHERE rule_id = ${ruleId}`;
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-paused-rule",
          runId: "wf-auto-bcast",
          stepName: "step-2",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      yield* sql`UPDATE exodus_observation_rules SET status = 'active' WHERE rule_id = ${ruleId}`;

      yield* sql`UPDATE exodus_observation_subscriptions SET status = 'paused' WHERE subscription_id = ${subscriptionId}`;
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-paused-sub",
          runId: "wf-auto-bcast",
          stepName: "step-2",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });
      yield* sql`UPDATE exodus_observation_subscriptions SET status = 'active' WHERE subscription_id = ${subscriptionId}`;

      yield* sql`UPDATE workflow_runs SET status = 'paused' WHERE run_id = 'wf-auto-bcast'`;
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-paused-run",
          runId: "wf-auto-bcast",
          stepName: "step-2",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      yield* sql`UPDATE workflow_runs SET status = 'running', held = 1 WHERE run_id = 'wf-auto-bcast'`;
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-held-run",
          runId: "wf-auto-bcast",
          stepName: "step-2",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      yield* sql`UPDATE workflow_runs SET held = 0 WHERE run_id = 'wf-auto-bcast'`;

      // Now admit step-2 (depth 3 = maxDepth), then pause the rule BEFORE dispatch -> dispatch refuses!
      const s2 = yield* startWorkflowStep({
        requestId: "req-auto-s2-ok",
        runId: "wf-auto-bcast",
        stepName: "step-2",
      });
      if (s2.outcome.kind !== "success") {
        return yield* Effect.die(`Expected automation step-2: ${JSON.stringify(s2)}`);
      }
      const w2 = decodeStartWorkerResult(s2.outcome.value);
      expect(w2.workItem.causalRootId).toBe("occ-auto-root");
      expect(w2.workItem.causalDepth).toBe(3);
      yield* sql`UPDATE exodus_observation_rules SET status = 'paused' WHERE rule_id = ${ruleId}`;
      expect(yield* dispatchQueuedWorker(w2.childThreadId)).toBe(0);
      expect(yield* readWorkAttemptInTx(w2.attempt.attemptId)).toMatchObject({
        phase: "result_committed",
        terminalOutcome: "failed",
        runId: null,
      });
      yield* sql`UPDATE exodus_observation_rules SET status = 'active' WHERE rule_id = ${ruleId}`;
      yield* sql`
        UPDATE workflow_steps SET status = 'failed', ended_at = ${baseTime}
        WHERE run_id = 'wf-auto-bcast' AND name = 'step-2'
      `;

      // step-3 would have depth 4 > maxDepth (3) -> denied.
      yield* insertRunningStep("wf-auto-bcast", "step-3");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-s3-depth",
          runId: "wf-auto-bcast",
          stepName: "step-3",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      const fresh = yield* seedAutomationWorkflow({
        suffix: "revoke",
        rootRunId: "wf-auto-revoke",
        deliveryId: "deliv-auto-revoke",
        causalRootId: "occ-auto-revoke",
        maxDepth: 3,
        maxFanOut: 5,
        maxConcurrency: 1,
      });
      yield* insertRunningStep("wf-auto-revoke", "revoked");
      const grants = yield* AutomationGrants;
      const revoked = yield* grants.dispatchCommand({
        command: "automation.revokeGrant",
        requestId: RequestId.make("revoke-before-admission"),
        expectedVersion: Revision.make(1),
        payload: { grantId: fresh.grantId, botId: otherBotId, projectId: projectA },
      });
      expect(revoked.outcome.kind).toBe("success");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-revoked-grant",
          runId: "wf-auto-revoke",
          stepName: "revoked",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      yield* sql`UPDATE exodus_observation_rules SET version = version + 1, grant_revision = 2 WHERE rule_id = ${ruleId}`;
      yield* insertWorkflowRun({ runId: "wf-stale-action", workflow: "bcast", status: "running" });
      yield* sql`
        INSERT INTO workflow_marks (run_id, name, count)
        VALUES ('wf-stale-action', ${`${edgePrefix}wf-auto-root${edgeSuffix}`}, 1)
      `;
      yield* insertRunningStep("wf-stale-action", "stale-action");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-rule-grant-replaced",
          runId: "wf-stale-action",
          stepName: "stale-action",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      // Automation fan-out limit counts delivery + descendant runs + admitted workflow_step WorkItems.
      yield* seedAutomationWorkflow({
        suffix: "fan",
        rootRunId: "wf-auto-fan-root",
        deliveryId: "deliv-auto-fan",
        causalRootId: "occ-auto-fan",
        maxDepth: 5,
        maxFanOut: 3, // 1 delivery + 2 workers = 3
        maxConcurrency: 5,
      });
      yield* insertRunningStep("wf-auto-fan-root", "fan-1");
      yield* insertRunningStep("wf-auto-fan-root", "fan-2");
      yield* insertRunningStep("wf-auto-fan-root", "fan-3");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-fan-1",
          runId: "wf-auto-fan-root",
          stepName: "fan-1",
        })).outcome.kind,
      ).toBe("success");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-fan-2",
          runId: "wf-auto-fan-root",
          stepName: "fan-2",
        })).outcome.kind,
      ).toBe("success");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-auto-fan-3",
          runId: "wf-auto-fan-root",
          stepName: "fan-3",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "permission_denied" } });

      // Spoofed observation: key with no delivery and dangling broadcast mark are invalidated.
      yield* insertWorkflowRun({
        runId: "wf-spoof-obs",
        idempotencyKey: "observation:missing-delivery",
      });
      yield* insertRunningStep("wf-spoof-obs", "step-1");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-spoof-obs",
          runId: "wf-spoof-obs",
          stepName: "step-1",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });

      yield* insertWorkflowRun({ runId: "wf-dangling-bcast" });
      yield* sql`
        INSERT INTO workflow_marks (run_id, name, count)
        VALUES ('wf-dangling-bcast', ${`${edgePrefix}missing-sender${edgeSuffix}`}, 1)
      `;
      yield* insertRunningStep("wf-dangling-bcast", "step-1");
      expect(
        (yield* startWorkflowStep({
          requestId: "req-dangling-bcast",
          runId: "wf-dangling-bcast",
          stepName: "step-1",
        })).outcome,
      ).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    }).pipe(Effect.provide(makeWorkflowLayer("wf-step-causal-auto-"))),
);

it.effect(
  "fails closed when ServerSettingsService is missing instead of treating missing settings as no budget",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      yield* insertWorkflowRun({ runId: "wf-no-settings" });
      yield* insertRunningStep("wf-no-settings", "step-1");
      const blocked = yield* startWorkflowStep({
        requestId: "req-no-settings",
        runId: "wf-no-settings",
        stepName: "step-1",
      });
      expect(blocked.outcome).toMatchObject({
        kind: "error",
        error: { _tag: "configuration_unavailable" },
      });
      expect(yield* sql`SELECT work_item_id FROM exodus_work_items`).toEqual([]);
    }).pipe(Effect.provide(makeWorkflowLayer("wf-step-no-settings-", null))),
);

it.effect(
  "enforces automation cost ceiling, hard global/bot period budgets, soft budgets, unknown usage fail-closed, and dispatch-time budget recheck without double-charging replays",
  () =>
    Effect.gen(function* () {
      yield* seedBotsAndProjects();
      const sql = yield* SqlClient.SqlClient;
      yield* seedAutomationWorkflow({
        suffix: "cost",
        rootRunId: "wf-cost-root",
        deliveryId: "deliv-cost",
        causalRootId: "occ-cost",
        maxDepth: 5,
        maxFanOut: 10,
        maxConcurrency: 5,
        maxCostUnitsPerWindow: 5,
      });

      // Under ceiling (3 < 5): step-1 admitted, replay returns same receipt without adding ledger rows.
      yield* recordUsageCostInTx({
        runId: "run-cost-1",
        attemptId: "",
        botId: otherBotId,
        providerInstanceId: "pi-main",
        occurredAt: "2026-12-05T11:59:30.000Z",
        inputTokens: 100,
        outputTokens: 50,
        costUnits: 3,
        costState: "known",
        tokenState: "known",
      });
      yield* insertRunningStep("wf-cost-root", "step-1");
      const first = yield* startWorkflowStep({
        requestId: "req-cost-s1",
        runId: "wf-cost-root",
        stepName: "step-1",
      });
      expect(first.outcome.kind).toBe("success");
      const firstReplay = yield* startWorkflowStep({
        requestId: "req-cost-s1",
        runId: "wf-cost-root",
        stepName: "step-1",
      });
      expect(firstReplay).toEqual(first);
      expect(yield* sql`SELECT run_id FROM exodus_usage_cost_ledger`).toHaveLength(1);

      // Exhaust ceiling (3 + 2 = 5 >= 5): step-2 is blocked at admission and step-1 is blocked at dispatch.
      yield* recordUsageCostInTx({
        runId: "run-cost-2",
        attemptId: "",
        botId: otherBotId,
        providerInstanceId: "pi-main",
        occurredAt: "2026-12-05T11:59:45.000Z",
        inputTokens: 100,
        outputTokens: 50,
        costUnits: 2,
        costState: "known",
        tokenState: "known",
      });
      yield* insertRunningStep("wf-cost-root", "step-2");
      const exhausted = yield* startWorkflowStep({
        requestId: "req-cost-s2",
        runId: "wf-cost-root",
        stepName: "step-2",
      });
      expect(exhausted.outcome).toMatchObject({
        kind: "error",
        error: { _tag: "configuration_unavailable" },
      });
      if (first.outcome.kind === "success") {
        const w1 = decodeStartWorkerResult(first.outcome.value);
        expect(yield* dispatchQueuedWorker(w1.childThreadId)).toBe(0);
        expect(yield* readWorkAttemptInTx(w1.attempt.attemptId)).toMatchObject({
          phase: "result_committed",
          terminalOutcome: "failed",
          runId: null,
        });
      }

      // Soft global cost budget (maxCostUnits: 1, soft) allows native workflow_step while hard bot token budget (1000) is unexhausted.
      yield* insertWorkflowRun({ runId: "wf-budget-native" });
      yield* insertRunningStep("wf-budget-native", "soft-ok");
      const softAllowed = yield* startWorkflowStep({
        requestId: "req-budget-soft",
        runId: "wf-budget-native",
        stepName: "soft-ok",
      });
      expect(softAllowed.outcome.kind).toBe("success");

      // Unknown cost in ledger blocks an automation grant cost ceiling even when known spend is below ceiling.
      yield* seedAutomationWorkflow({
        suffix: "unknown-cost",
        rootRunId: "wf-unknown-cost-root",
        deliveryId: "deliv-unknown-cost",
        causalRootId: "occ-unknown-cost",
        maxDepth: 5,
        maxFanOut: 10,
        maxConcurrency: 5,
        maxCostUnitsPerWindow: 100,
      });
      yield* recordUsageCostInTx({
        runId: "run-unknown-cost",
        attemptId: "",
        botId: otherBotId,
        providerInstanceId: "pi-main",
        occurredAt: "2026-12-05T11:59:55.000Z",
        inputTokens: 10,
        outputTokens: 10,
        costUnits: null,
        costState: "unknown",
        tokenState: "known",
      });
      yield* insertRunningStep("wf-unknown-cost-root", "unknown-cost-step");
      const unknownCostBlocked = yield* startWorkflowStep({
        requestId: "req-unknown-cost-blocked",
        runId: "wf-unknown-cost-root",
        stepName: "unknown-cost-step",
      });
      expect(unknownCostBlocked.outcome).toMatchObject({
        kind: "error",
        error: { _tag: "configuration_unavailable" },
      });

      // Unknown token count blocks hard token period budget even though known tokens (300) < 1000.
      yield* recordUsageCostInTx({
        runId: "run-unknown-tokens",
        attemptId: "",
        botId: otherBotId,
        providerInstanceId: "pi-main",
        occurredAt: "2026-12-05T11:59:50.000Z",
        inputTokens: null,
        outputTokens: null,
        costUnits: 0.1,
        costState: "known",
        tokenState: "unknown",
      });
      yield* insertRunningStep("wf-budget-native", "unknown-blocked");
      const unknownBlocked = yield* startWorkflowStep({
        requestId: "req-budget-unknown",
        runId: "wf-budget-native",
        stepName: "unknown-blocked",
      });
      expect(unknownBlocked.outcome).toMatchObject({
        kind: "error",
        error: { _tag: "configuration_unavailable" },
      });
    }).pipe(
      Effect.provide(
        makeWorkflowLayer("wf-step-budget-", {
          usagePeriodBudgets: {
            global: {
              day: { maxCostUnits: 1, maxTokens: null, enforcement: "soft" },
              week: null,
              month: null,
            },
            byBot: {
              [otherBotId]: {
                day: { maxCostUnits: null, maxTokens: 1000, enforcement: "hard" },
                week: null,
                month: null,
              },
            },
          },
        }),
      ),
    ),
);

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironment } from "../../../src/host/connection/endpoints/ServerEnvironment.ts";
import {
  botId,
  grantProject,
  layer as authorization,
  projectA,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import {
  createFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import {
  attachAttemptRunIdInTx,
  cancelWorkItemInTx,
  markAttemptDispatchUnknownInTx,
  readWorkItemInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import { WorkflowThreadPort } from "../../../src/execution/threads/WorkflowThreadPort.ts";
import { PeerLinks } from "../../../src/host/connection/peer/PeerLinks.ts";
import { PeerMcpClient } from "../../../src/host/connection/peer/PeerMcpClient.ts";
import { ProjectService } from "../../../src/workspace/project/store/ProjectService.ts";
import { AgentTurn, WorkflowAgents } from "../../../src/workflow/step/WorkflowAgents.ts";
import { layerTest as workflowSettings } from "../../../src/host/settings/serverSettings.ts";
import { layer } from "../../../src/workflow/step/WorkflowAgentThreads.ts";
import { unavailable, WorkflowForge } from "../../../src/workflow/observation/WorkflowForge.ts";
import * as WorkflowStore from "../../../src/workflow/run/WorkflowStore.ts";
import { makeWorkflowWorkService, piInstanceId } from "./workflowWorker.testkit.ts";

const encodeAgentTurnJson = Schema.encodeEffect(Schema.toCodecJson(AgentTurn));
const decodeAgentTurnJson = Schema.decodeUnknownEffect(Schema.toCodecJson(AgentTurn));

const makeFormalWorkerAgentFixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const projectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "wf-formal-worker-" });
  const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "wf-formal-state-" });
  const sql = yield* SqlClient.SqlClient;
  const store = yield* WorkflowStore.make;
  const now = "2026-12-01T00:00:00.000Z";
  yield* seedMainBot();
  assert.equal((yield* grantProject("formal-worker-grant")).outcome.kind, "success");
  yield* sql`
    UPDATE exodus_bots
    SET default_provider_instance_id = ${piInstanceId},
        default_model = 'openai/gpt-5',
        default_effort = 'off'
    WHERE bot_id = ${botId}
  `;
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, 'Project A', ${projectRoot}, '[]', ${now}, ${now})
  `;
  const { realWork } = yield* makeWorkflowWorkService(projectRoot, stateDir, now);
  const buildAgentsLayer = () =>
    layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ServerEnvironment)({
            getEnvironmentId: Effect.succeed(EnvironmentId.make("here")),
          }),
          Layer.mock(ProjectService)({
            getById: (id) =>
              Effect.succeedSome({
                id,
                workspaceRoot: projectRoot,
                archivedAt: null,
                deletedAt: null,
              } as never),
          }),
          realWork,
          Layer.mock(WorkflowThreadPort)({
            getThreadShell: () => Effect.succeed(null),
            waitForThread: () =>
              Effect.die(new Error("Formal local Worker result must not wait on native run")),
            readTurnReply: () =>
              Effect.die(new Error("Formal local Worker result must not read raw thread reply")),
          }),
          workflowSettings(),
          Layer.mock(PeerLinks)({}),
          Layer.mock(PeerMcpClient)({}),
          Layer.succeed(WorkflowForge, unavailable),
          NodeCrypto.layer,
        ),
      ),
    );
  const startFormalStep = Effect.fnUntraced(function* (
    agents: WorkflowAgents["Service"],
    runId: string,
    stepName: string,
  ) {
    yield* store.runStarted({
      runId,
      workflow: "formal-flow",
      version: 1,
      engineTag: "formal-flow@1",
      idempotencyKey: `key:${runId}`,
      input: {},
    });
    yield* store.stepStarted(runId, stepName, "agent");
    return yield* agents.start({
      key: `${runId}/${stepName}/0`,
      origin: { runId, workflow: "formal-flow", step: stepName },
      botId,
      assignedProjectId: projectA,
      project: projectA,
      title: `Step ${stepName}`,
      prompt: `Execute ${stepName}.`,
      outputSchema: undefined,
      model: undefined,
      environment: undefined,
      thread: undefined,
    });
  });
  return { buildAgentsLayer, now, startFormalStep, store };
});

it.effect(
  "binds formal Worker receipt on start, waits for formal attempt commit rather than native run completion, and recovers across restart without report publication",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const events = yield* OrchestrationEventStore;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        const turn = yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;
          const started = yield* startFormalStep(agents, "wf-run-wait-first", "archive");
          assert.isDefined(started.workAttempt);
          assert.equal(started.turnId, "");
          assert.equal(started.workAttempt.workflowRunId, "wf-run-wait-first");
          assert.equal(started.workAttempt.workflowStepName, "archive");
          assert.equal(started.workAttempt.responsibleBotId, botId);

          // Idempotent replay after a crash returns the exact same bound formal attempt.
          const replayedStart = yield* agents.start({
            key: "wf-run-wait-first/archive/0",
            origin: { runId: "wf-run-wait-first", workflow: "formal-flow", step: "archive" },
            botId,
            assignedProjectId: projectA,
            project: projectA,
            title: "Step archive",
            prompt: "Execute archive.",
            outputSchema: undefined,
            model: undefined,
            environment: undefined,
            thread: undefined,
          });
          assert.deepStrictEqual(replayedStart, started);
          assert.lengthOf(yield* sql`SELECT work_item_id FROM exodus_work_items`, 1);

          // Native run completion alone must NOT settle the formal Worker wait.
          const nativeRunId = RunId.make("run:native-completed-early");
          const attemptId = WorkAttemptId.make(started.workAttempt.attemptId);
          yield* sql.withTransaction(attachAttemptRunIdInTx({ attemptId, runId: nativeRunId }));
          yield* sql`
            INSERT INTO exodus_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${nativeRunId}, ${started.threadId}, 1, 'pi', 'completed', ${now}, ${now},
              json_object('id', ${nativeRunId}, 'status', 'completed')
            )
          `;

          const waiting = yield* Effect.forkChild(agents.result(started));
          yield* Effect.yieldNow;
          yield* events.notifyExodusCommitted;
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isUndefined(waiting.pollUnsafe());

          // Commit formal attempt terminal completion with NO report publication and NO result body.
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId,
              outcome: "completed",
              result: null,
            }),
          );
          yield* events.notifyExodusCommitted;
          const settled = yield* Fiber.join(waiting);
          assert.deepStrictEqual(settled, { ending: "completed", detail: "", reply: "" });
          assert.lengthOf(yield* sql`SELECT report_id FROM exodus_automation_reports`, 0);
          return started;
        }).pipe(Effect.provide(buildAgentsLayer()));

        // Restart recovery: replay the journaled AgentTurn into a fresh WorkflowAgentThreads instance.
        const journaledJson = JSON.stringify(yield* encodeAgentTurnJson(turn));
        const replayedTurn = yield* decodeAgentTurnJson(JSON.parse(journaledJson));
        const recovered = yield* Effect.gen(function* () {
          const restartedAgents = yield* WorkflowAgents;
          return yield* restartedAgents.result(replayedTurn);
        }).pipe(Effect.provide(buildAgentsLayer()));
        assert.deepStrictEqual(recovered, { ending: "completed", detail: "", reply: "" });
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect(
  "never treats formal Worker failure, cancellation, unknown, or archived late completion as success and rejects wrong attempts",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;

          // 1. Native run completed, but formal attempt committed as failed.
          const failedTurn = yield* startFormalStep(agents, "wf-run-failed", "verify");
          const failedAttemptId = WorkAttemptId.make(failedTurn.workAttempt!.attemptId);
          const failedRunId = RunId.make("run:native-ok-formal-fail");
          yield* sql.withTransaction(
            attachAttemptRunIdInTx({ attemptId: failedAttemptId, runId: failedRunId }),
          );
          yield* sql`
            INSERT INTO exodus_runs (
              run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
            ) VALUES (
              ${failedRunId}, ${failedTurn.threadId}, 1, 'pi', 'completed', ${now}, ${now},
              json_object('id', ${failedRunId}, 'status', 'completed')
            )
          `;
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: failedAttemptId,
              outcome: "failed",
              result: null,
              failureReason: "partial: missing archive artifact",
            }),
          );
          assert.deepStrictEqual(yield* agents.result(failedTurn), {
            ending: "failed",
            detail: "partial: missing archive artifact",
            reply: "",
          });

          // 2. Cancelled before native run ever started.
          const cancelledTurn = yield* startFormalStep(agents, "wf-run-cancelled", "cancel-step");
          assert.equal(yield* agents.interrupt(cancelledTurn), "stopped");
          assert.equal(yield* agents.interrupt(cancelledTurn), "ended");
          assert.deepStrictEqual(yield* agents.result(cancelledTurn), {
            ending: "stopped",
            detail: "cancelled",
            reply: "",
          });

          // 3. Dispatch unknown must never be treated as completed.
          const dispatchUnknownTurn = yield* startFormalStep(
            agents,
            "wf-run-dispatch-unknown",
            "unknown-dispatch",
          );
          yield* sql.withTransaction(
            markAttemptDispatchUnknownInTx({
              attemptId: WorkAttemptId.make(dispatchUnknownTurn.workAttempt!.attemptId),
              wait: true,
            }),
          );
          assert.deepStrictEqual(yield* agents.result(dispatchUnknownTurn), {
            ending: "stopped",
            detail: "dispatch_unknown",
            reply: "",
          });

          // 4. Committed unknown terminal outcome must never be treated as completed.
          const unknownOutcomeTurn = yield* startFormalStep(
            agents,
            "wf-run-unknown-outcome",
            "unknown-outcome",
          );
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: WorkAttemptId.make(unknownOutcomeTurn.workAttempt!.attemptId),
              outcome: "unknown",
              result: null,
              failureReason: "worker outcome could not be confirmed",
            }),
          );
          assert.deepStrictEqual(yield* agents.result(unknownOutcomeTurn), {
            ending: "stopped",
            detail: "worker outcome could not be confirmed",
            reply: "",
          });

          // 5. Late archived completion after WorkItem cancellation must never be treated as completed.
          const lateTurn = yield* startFormalStep(agents, "wf-run-late", "late-step");
          const lateAttemptId = WorkAttemptId.make(lateTurn.workAttempt!.attemptId);
          const lateWorkId = WorkItemId.make(lateTurn.workAttempt!.workItemId);
          yield* sql.withTransaction(
            attachAttemptRunIdInTx({ attemptId: lateAttemptId, runId: RunId.make("run:late") }),
          );
          const lateWork = (yield* sql.withTransaction(readWorkItemInTx(lateWorkId)))!;
          yield* sql.withTransaction(
            cancelWorkItemInTx({ workItemId: lateWorkId, expectedVersion: lateWork.version }),
          );
          yield* sql.withTransaction(
            recordAttemptTerminalInTx({
              attemptId: lateAttemptId,
              outcome: "completed",
              result: null,
            }),
          );
          assert.deepStrictEqual(yield* agents.result(lateTurn), {
            ending: "stopped",
            detail: "cancelled",
            reply: "",
          });

          // 6. Wrong / mismatched attempts are rejected.
          assert.match(
            (yield* agents
              .result({
                ...failedTurn,
                workAttempt: {
                  ...failedTurn.workAttempt!,
                  attemptId: "attempt:does-not-exist",
                },
              })
              .pipe(Effect.flip)).reason,
            /does not exist/,
          );
          assert.match(
            (yield* agents
              .result({
                ...failedTurn,
                workAttempt: {
                  ...failedTurn.workAttempt!,
                  attemptId: cancelledTurn.workAttempt!.attemptId,
                },
              })
              .pipe(Effect.flip)).reason,
            /does not match/,
          );
          assert.match(
            (yield* agents
              .result({
                ...failedTurn,
                workAttempt: {
                  ...failedTurn.workAttempt!,
                  workflowStepName: "other-step",
                },
              })
              .pipe(Effect.flip)).reason,
            /does not match/,
          );
          assert.match(
            (yield* agents
              .result({
                ...failedTurn,
                turnId: "run:wrong-turn",
              })
              .pipe(Effect.flip)).reason,
            /bound to run/,
          );

          // Non-workflow_step (bot-initiated) WorkItem bound into a workflow turn is rejected.
          const botWorkId = WorkItemId.make("work:bot-private-other");
          const botAttemptId = WorkAttemptId.make("attempt:bot-private-other");
          const botThreadId = ThreadId.make("thread:bot-private-other");
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, bot_id, kind, generation, project_id, cwd, thread_id, status, version,
              created_at, updated_at
            ) VALUES (
              'binding:bot-private-other', ${botId}, 'ephemeral_worker', 1, ${projectA}, '/fixture',
              ${botThreadId}, 'valid', 1, ${now}, ${now}
            )
          `;
          yield* sql`
            INSERT INTO exodus_work_items (
              work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
              origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
              responsible_bot_id, project_id, status, version, created_at, updated_at
            ) VALUES (
              ${botWorkId}, 'Bot goal', 'Done', 'conversation:main', 'binding:main',
              'bot', ${botId}, json_object('kind', 'bot_private', 'botId', ${botId}),
              ${botId}, ${projectA}, 'completed', 1, ${now}, ${now}
            )
          `;
          yield* sql`
            INSERT INTO exodus_work_attempts (
              attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id, launch_mode,
              execution_snapshot_id, phase, terminal_outcome, version, created_at, updated_at
            ) VALUES (
              ${botAttemptId}, ${botWorkId}, 1, 'binding:bot-private-other', ${botThreadId},
              'idle_standalone', 'snapshot:bot-private-other', 'result_committed', 'completed',
              1, ${now}, ${now}
            )
          `;
          yield* sql`
            UPDATE exodus_work_items SET current_attempt_id = ${botAttemptId}
            WHERE work_item_id = ${botWorkId}
          `;
          assert.match(
            (yield* agents
              .result({
                threadId: botThreadId,
                turnId: "",
                workAttempt: {
                  workItemId: botWorkId,
                  attemptId: botAttemptId,
                  bindingId: "binding:bot-private-other",
                  executionSnapshotId: "snapshot:bot-private-other",
                  workflowRunId: "wf-run-failed",
                  workflowStepName: "verify",
                  responsibleBotId: botId,
                },
              })
              .pipe(Effect.flip)).reason,
            /does not match this workflow step/,
          );
        }).pipe(Effect.provide(buildAgentsLayer()));
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect(
  "reuses formal Worker result body only while existing authorization and source integrity hold",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { buildAgentsLayer, now, startFormalStep } = yield* makeFormalWorkerAgentFixture();

        const publishFormalResult = Effect.fnUntraced(function* (
          turn: AgentTurn,
          messageId: MessageId,
          text: string,
        ) {
          const bound = turn.workAttempt!;
          const runId = RunId.make(`run:${messageId}`);
          const attemptId = WorkAttemptId.make(bound.attemptId);
          const workItemId = WorkItemId.make(bound.workItemId);
          const workerThreadId = ThreadId.make(turn.threadId);
          const sourceId = SourceId.make(`worker-result:${messageId}`);
          const revision = Revision.make(1);
          yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* attachAttemptRunIdInTx({ attemptId, runId });
              yield* sql`
                INSERT INTO exodus_messages (
                  message_id, thread_id, run_id, role, streaming, created_at, updated_at, payload_json
                ) VALUES (
                  ${messageId}, ${workerThreadId}, ${runId}, 'assistant', 0, ${now}, ${now},
                  json_object('text', ${text})
                )
              `;
              yield* createFormalSource({
                sourceId,
                revision,
                digest: mainMessageDigest(text),
                owner: { kind: "restricted_work", workItemId },
                locator: { kind: "thread_message", threadId: workerThreadId, messageId },
                author: {
                  kind: "worker",
                  attemptId,
                  responsibleBotId: botId,
                  dispatchedByBotId: null,
                },
                publicationStatus: "committed",
                createdAt: now,
              });
              yield* recordAttemptTerminalInTx({
                attemptId,
                outcome: "completed",
                result: { sourceId, revision },
              });
            }),
          );
          return { sourceId, revision };
        });

        yield* Effect.gen(function* () {
          const agents = yield* WorkflowAgents;
          const turn = yield* startFormalStep(agents, "wf-run-body-auth", "summarize");
          const msgId = MessageId.make("msg-formal-body-1");
          const ref = yield* publishFormalResult(turn, msgId, "Verified formal body.");

          // Authorized read reuses verified formal body text.
          assert.deepStrictEqual(yield* agents.result(turn), {
            ending: "completed",
            detail: "",
            reply: "Verified formal body.",
          });

          // Tombstoning the formal source denies body reuse without un-completing the attempt.
          assert.isTrue(
            yield* sql.withTransaction(
              tombstoneFormalSource({
                sourceId: ref.sourceId,
                revision: ref.revision,
                deletedAt: now,
              }),
            ),
          );
          assert.deepStrictEqual(yield* agents.result(turn), {
            ending: "stopped",
            detail: "Worker result unavailable",
            reply: "",
          });

          // Tampered message body (digest mismatch) is never reused.
          const tamperedTurn = yield* startFormalStep(agents, "wf-run-body-tampered", "check");
          const tamperedMsgId = MessageId.make("msg-formal-body-tampered");
          yield* publishFormalResult(tamperedTurn, tamperedMsgId, "Original body.");
          yield* sql`
            UPDATE exodus_messages SET payload_json = json_object('text', 'Tampered body.')
            WHERE message_id = ${tamperedMsgId}
          `;
          assert.deepStrictEqual(yield* agents.result(tamperedTurn), {
            ending: "stopped",
            detail: "Worker result unavailable",
            reply: "",
          });

          // Invalidated Worker binding denies body reuse.
          const invalidatedTurn = yield* startFormalStep(
            agents,
            "wf-run-body-invalid-binding",
            "check-binding",
          );
          yield* publishFormalResult(
            invalidatedTurn,
            MessageId.make("msg-formal-body-invalid-binding"),
            "Binding-gated body.",
          );
          yield* sql`
            UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'cancelled'
            WHERE binding_id = ${invalidatedTurn.workAttempt!.bindingId}
          `;
          assert.deepStrictEqual(yield* agents.result(invalidatedTurn), {
            ending: "stopped",
            detail: "Worker result unavailable",
            reply: "",
          });

          // Revoking project grant denies body reuse (and stays denied even after re-granting
          // because the Worker binding was invalidated on revocation).
          const revokedTurn = yield* startFormalStep(agents, "wf-run-body-revoked", "summarize-2");
          yield* publishFormalResult(
            revokedTurn,
            MessageId.make("msg-formal-body-revoked"),
            "Revocable formal body.",
          );
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "completed",
            detail: "",
            reply: "Revocable formal body.",
          });
          assert.equal((yield* revokeProject("formal-body-revoke")).outcome.kind, "success");
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "stopped",
            detail: "Worker result unavailable",
            reply: "",
          });
          assert.equal((yield* grantProject("formal-body-regrant")).outcome.kind, "success");
          assert.deepStrictEqual(yield* agents.result(revokedTurn), {
            ending: "stopped",
            detail: "Worker result unavailable",
            reply: "",
          });
        }).pipe(Effect.provide(buildAgentsLayer()));
      }),
    ).pipe(Effect.provide(authorization.pipe(Layer.provideMerge(NodeServices.layer)))),
);

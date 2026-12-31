// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  RequestId,
  type RunId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { StartWorkerResult, WorkCancelCommand } from "@exodus/contracts/work";
import * as Digest from "effect/crypto/Digest";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { WorkService } from "../../work/item/workService.ts";
import { readWorkAttemptByChildThreadInTx, readWorkItemInTx } from "../../work/item/workStore.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";
import { authorizeWorkflowWorkerContinuationInTx } from "../../execution/binding/continuation/workflowWorkerContinuation.ts";
import * as WorkflowThreadPort from "../../execution/threads/WorkflowThreadPort.ts";
import * as ProjectService from "../../workspace/project/store/ProjectService.ts";
import * as ServerEnvironment from "../../host/connection/endpoints/ServerEnvironment.ts";
import { isProjectPath } from "../definition/options.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";
import {
  checkWorkflowBot,
  launchOnContinue,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import {
  resolveFormalWorkerAttempt,
  waitForFormalWorkerAttemptResult,
} from "./workflowWorkerAttemptResult.ts";
import { noteReference } from "./runReferences.ts";
import { linkedPullRequestReferences } from "../observation/WorkflowForge.ts";
import { mainTargetMigrationMessage } from "../signal/workflowTargetValidation.ts";
import { startReviewedRemoteWorker, waitForReviewedRemoteResult } from "./workflowRemoteWorker.ts";
import { hasReviewedRemoteRunInTx } from "../../work/remote/reviewedRemoteScope.ts";
import { PeerMcpClient } from "../../host/connection/peer/PeerMcpClient.ts";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
const decodeWorker = Schema.decodeUnknownEffect(StartWorkerResult);
const encodeContinuationResult = Schema.encodeEffect(Schema.Null);
type StartInput = Parameters<WorkflowAgents["Service"]["start"]>[0];

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* WorkflowThreadPort.WorkflowThreadPort;
  const projects = yield* ProjectService.ProjectService;
  const digest = yield* Digest.Digest;
  const linked = yield* WorkflowAgentLinks.make;
  const peer = yield* PeerMcpClient;
  const sql = yield* SqlClient.SqlClient;
  const events = yield* OrchestrationEventStore;
  const sourceAuthorization = yield* SourceAuthorization;
  const work = yield* WorkService;
  const admission = yield* CommandAdmission;
  const settings = yield* ServerSettingsService;
  // What the agent opened or linked while it worked is part of what its step touched.
  const noteLinked = (threadId: ThreadId, sinceMillis: number | undefined) =>
    threads.getThreadShell(threadId).pipe(
      Effect.flatMap((shell) =>
        shell === null
          ? Effect.void
          : Effect.forEach(linkedPullRequestReferences(shell, sinceMillis), noteReference, {
              discard: true,
            }),
      ),
      Effect.ignore,
    );
  const here = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  /** The linked environment a step names, or nothing when it names this one. */
  const elsewhere = (environment: string | undefined) =>
    environment === here ? undefined : environment;

  // Thread, message and command ids all derive from the step's key, so a start that is asked for
  // again after a crash finds the turn it already started.
  const idOf = Effect.fn("WorkflowAgentThreads.idOf")(function* (key: string) {
    const hash = yield* digest
      .digest(Digest.sha256, new TextEncoder().encode(key))
      .pipe(Effect.mapError(failed("Could not derive the turn's id")));
    return `workflow:${Hex.encode(hash)}`;
  });

  const projectIdOf = Effect.fn("WorkflowAgentThreads.projectIdOf")(function* (project: string) {
    if (!isProjectPath(project)) return ProjectId.make(project);
    const found = yield* projects
      .getByWorkspaceRoot(project)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (Option.isNone(found)) {
      return yield* new WorkflowAgentError({
        reason: `No project is registered at ${project}.`,
      });
    }
    return found.value.id;
  });

  const checkProject = Effect.fn("WorkflowAgentThreads.checkProject")(function* (
    input: StartInput,
    projectId: ProjectId | null,
  ) {
    if (
      (input.assignedProjectId !== undefined && input.assignedProjectId !== projectId) ||
      (input.allowedProjectIds !== undefined &&
        (projectId === null || !input.allowedProjectIds.includes(projectId)))
    ) {
      return yield* new WorkflowAgentError({
        reason: "The project is outside the workflow's authorized scope.",
      });
    }
    if (input.botId !== undefined) yield* checkWorkflowBot(sql, input.botId, projectId);
    for (const ancestorBotId of input.ancestorBotIds ?? []) {
      yield* checkWorkflowBot(sql, ancestorBotId, projectId);
    }
    if (projectId === null) return;
    const project = yield* projects
      .getById(projectId)
      .pipe(Effect.mapError(failed("Could not read the project")));
    if (
      Option.isNone(project) ||
      project.value.deletedAt !== null ||
      project.value.archivedAt != null
    ) {
      return yield* new WorkflowAgentError({ reason: `Project ${projectId} is not active.` });
    }
  });

  const readSnapshotRunId = Effect.fn("WorkflowAgentThreads.readSnapshotRunId")(function* (
    db: NonNullable<typeof sql>,
    threadId: ThreadId,
    snapshotId: ExecutionSnapshotId,
  ) {
    const [row] = yield* db<{ readonly runId: RunId | null }>`
      SELECT run_id AS runId FROM exodus_execution_snapshots
      WHERE snapshot_id = ${snapshotId} AND thread_id = ${threadId}
    `.pipe(
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(failed("Could not read the admitted turn")),
    );
    return row?.runId ?? null;
  });

  // Admission returns a durable receipt. Continuation turns still await native run association.
  const awaitTurn = Effect.fn("WorkflowAgentThreads.awaitTurn")(function* (
    db: NonNullable<typeof sql>,
    threadId: ThreadId,
    snapshotId: ExecutionSnapshotId,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + 60_000;
    while (true) {
      const runId = yield* readSnapshotRunId(db, threadId, snapshotId);
      if (runId !== null) return { threadId, turnId: runId };
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* new WorkflowAgentError({
          reason: "Exodus admitted the work, but its native turn has not been confirmed.",
        });
      }
      yield* Effect.sleep("250 millis");
    }
  });

  const startWorker = Effect.fn("WorkflowAgentThreads.startWorker")(function* (
    input: StartInput,
    id: string,
    botId: BotId,
    projectId: ProjectId | null,
  ) {
    if (input.launch !== undefined) {
      return yield* new WorkflowAgentError({
        reason:
          "Local formal Workflow Workers use their admitted workspace and runtime; custom launch options are not supported.",
      });
    }
    const { runId, step: stepName } = input.origin;
    const initiator = { kind: "workflow_step", runId, stepName } as const;
    const effort = input.model?.options?.find((option) => option.id === "thinking")?.value;
    const receipt = yield* work
      .startWorker(
        {
          requestId: RequestId.make(id),
          payload: {
            origin: {
              bindingId: null,
              conversationId: null,
              messageId: null,
              initiator,
              audience: { kind: "bot_private" as const, botId },
            },
            responsibleBotId: botId,
            projectId,
            parentRunId: null,
            title: input.title,
            goal: input.title,
            completionCondition: "Complete the workflow step and report its outcome.",
            prompt: input.prompt,
            ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
            ...(input.model === undefined
              ? {}
              : {
                  modelSelection: {
                    instanceId: ProviderInstanceId.make(input.model.instanceId),
                    model: input.model.model,
                    effort: typeof effort === "string" ? effort : null,
                  },
                }),
          },
        },
        initiator,
        input.ancestorBotIds === undefined || input.ancestorBotIds.length === 0
          ? undefined
          : { ancestorBotIds: input.ancestorBotIds },
      )
      .pipe(
        Effect.mapError(
          (error) => new WorkflowAgentError({ reason: `Worker admission failed: ${error._tag}.` }),
        ),
      );
    if (receipt.outcome.kind === "error") {
      return yield* new WorkflowAgentError({
        reason: `Worker admission failed: ${receipt.outcome.error._tag}.`,
      });
    }
    const worker = yield* decodeWorker(receipt.outcome.value).pipe(
      Effect.mapError(failed("Could not read the Worker receipt")),
    );
    const snapshotId = worker.attempt.executionSnapshotId;
    if (snapshotId === null) {
      return yield* new WorkflowAgentError({
        reason: "The admitted Worker has no execution snapshot.",
      });
    }
    if (
      worker.attempt.workItemId !== worker.workItem.workItemId ||
      worker.attempt.childThreadId !== worker.childThreadId ||
      worker.attempt.bindingId !== worker.workerBindingId ||
      worker.workItem.responsibleBotId !== botId ||
      worker.workItem.origin.initiator.kind !== "workflow_step" ||
      worker.workItem.origin.initiator.runId !== runId ||
      worker.workItem.origin.initiator.stepName !== stepName ||
      (worker.attempt.targetEnvironmentId !== undefined &&
        worker.attempt.targetEnvironmentId !== "local")
    ) {
      return yield* new WorkflowAgentError({
        reason: "The Worker admission receipt does not match this workflow step.",
      });
    }
    const attachedRunId =
      worker.attempt.runId ?? (yield* readSnapshotRunId(sql, worker.childThreadId, snapshotId));
    return {
      threadId: worker.childThreadId,
      turnId: attachedRunId ?? "",
      workAttempt: {
        workItemId: worker.workItem.workItemId,
        attemptId: worker.attempt.attemptId,
        bindingId: worker.workerBindingId,
        executionSnapshotId: snapshotId,
        workflowRunId: runId,
        workflowStepName: stepName,
        responsibleBotId: botId,
      },
    };
  });

  const continueWorker = Effect.fn("WorkflowAgentThreads.continueWorker")(function* (
    input: StartInput,
    id: string,
    botId: BotId,
    projectId: ProjectId | null,
    threadId: ThreadId,
  ) {
    const { runId, step: stepName } = input.origin;
    const origin = { kind: "workflow_step", runId, stepName } as const;
    const scope = { botId, ancestorBotIds: input.ancestorBotIds ?? [] };
    const snapshotId = ExecutionSnapshotId.make(`workflow-continuation:${id}`);
    const write = Effect.gen(function* () {
      const target = yield* authorizeWorkflowWorkerContinuationInTx({
        ...scope,
        runId,
        stepName,
        threadId,
      });
      if (
        (input.assignedProjectId !== undefined && target.projectId !== input.assignedProjectId) ||
        (input.project !== undefined && target.projectId !== projectId) ||
        (input.allowedProjectIds !== undefined &&
          (target.projectId === null || !input.allowedProjectIds.includes(target.projectId)))
      ) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }

      return {
        value: null,
        changes: [],
        effects: [
          {
            threadId,
            snapshot: {
              ...target.snapshot,
              snapshotId,
              origin,
              workflowContinuation: scope,
              createdAt: DateTime.formatIso(yield* DateTime.now),
            },
            request: {
              type: "exodus.native.dispatch" as const,
              create: null,
              message: {
                type: "message.dispatch" as const,
                messageId: MessageId.make(id),
                text: input.prompt,
                attachments: [],
                dispatchMode: { type: "queue_after_active" as const },
                createdBy: "system" as const,
                creationSource: "server" as const,
                ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
              },
            },
          },
        ],
      };
    });
    const receipt = yield* admission
      .admitInternal(
        {
          requestId: RequestId.make(id),
          command: "workflow.worker.continue",
          payload: {
            origin,
            scope,
            assignedProjectId: input.assignedProjectId,
            requestedProjectId: input.project === undefined ? undefined : projectId,
            allowedProjectIds: input.allowedProjectIds ?? null,
            threadId,
            prompt: input.prompt,
            outputSchema: input.outputSchema ?? null,
          },
          encodeValue: encodeContinuationResult,
        },
        write.pipe(Effect.provideService(ServerSettingsService, settings)),
      )
      .pipe(
        Effect.mapError(
          (error) =>
            new WorkflowAgentError({
              reason: `Worker continuation admission failed: ${error._tag}.`,
            }),
        ),
      );
    if (receipt.outcome.kind === "error") {
      return yield* new WorkflowAgentError({
        reason: `Worker continuation admission failed: ${receipt.outcome.error._tag}.`,
      });
    }
    return yield* awaitTurn(sql, threadId, snapshotId);
  });

  const rejectContinuedThread = Effect.fn("WorkflowAgentThreads.rejectContinuedThread")(function* (
    runId: string,
    stepName: string,
  ) {
    const [run] = yield* sql<{ workflow: string; version: number }>`
        SELECT workflow, version FROM workflow_runs WHERE run_id = ${runId}
      `.pipe(Effect.mapError(failed("Could not read the workflow definition")));
    const definition = run === undefined ? runId : `${run.workflow}@${run.version}`;
    return yield* new WorkflowAgentError({
      reason: mainTargetMigrationMessage(definition, stepName),
    });
  });

  return WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      if (input.botId === undefined) {
        return yield* new WorkflowAgentError({
          reason: "A workflow agent requires an explicitly assigned Bot.",
        });
      }
      if (input.remoteReadTarget !== undefined)
        return yield* startReviewedRemoteWorker(sql, work, input, yield* idOf(input.key)).pipe(
          Effect.provideService(PeerMcpClient, peer),
        );
      if (
        yield* hasReviewedRemoteRunInTx(input.origin.runId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(failed("Could not read the reviewed remote scope")),
        )
      )
        return yield* new WorkflowAgentError({
          reason: "A reviewed remote run cannot fall back to another Worker target.",
        });
      if (input.thread !== undefined) {
        const { runId, step: stepName } = input.origin;
        const [owned] = yield* sql<{ thread_id: string; environment_id: string | null }>`
          SELECT thread_id, environment_id FROM workflow_steps
          WHERE run_id = ${runId} AND thread_id = ${input.thread}
        `.pipe(Effect.mapError(failed("Could not authorize the Worker thread")));
        if (owned === undefined) return yield* rejectContinuedThread(runId, stepName);
        if (input.launch !== undefined) return yield* launchOnContinue;
        const recorded = elsewhere(owned.environment_id ?? undefined);
        const requested = elsewhere(input.environment);
        if (recorded !== requested) {
          return yield* new WorkflowAgentError({
            reason:
              recorded === undefined
                ? "The Worker thread lives in this environment."
                : `The Worker thread lives in ${owned.environment_id}.`,
          });
        }
      }

      const id = yield* idOf(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined) return yield* linked.start(input, environment, id, here);
      const target = input.project === undefined ? null : yield* projectIdOf(input.project);
      if (input.thread !== undefined) {
        return yield* continueWorker(input, id, input.botId, target, ThreadId.make(input.thread));
      }
      yield* checkProject(input, target);
      return yield* startWorker(input, id, input.botId, target);
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      if (turn.remoteWorkAttempt !== undefined)
        return yield* waitForReviewedRemoteResult(sql, events, turn);
      const environment = elsewhere(turn.environment);
      if (environment !== undefined) return yield* linked.result(turn, environment, options);
      const formalAttempt = yield* resolveFormalWorkerAttempt(sql, turn);
      if (formalAttempt !== undefined) {
        return yield* waitForFormalWorkerAttemptResult({
          sql,
          events,
          sourceAuthorization,
          turn,
          bound: formalAttempt,
          noteLinked,
        });
      }
      if (turn.threadId.trim().length === 0 || turn.turnId.trim().length === 0) {
        return yield* new WorkflowAgentError({
          reason: "Agent turn is missing its thread or turn identity.",
        });
      }
      const threadId = ThreadId.make(turn.threadId);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) {
        return yield* new WorkflowAgentError({
          reason: `Thread ${turn.threadId} no longer exists.`,
        });
      }
      // The newest turn already seen to end without the result, so quiet is not restarted by it.
      let quietSince = -1;
      while (true) {
        const waited = yield* threads
          .waitForThread({
            projectId: shell.projectId,
            threadId,
            runId: turn.turnId as RunId,
            timeoutMs: Duration.toMillis(WAIT_SLICE),
          })
          .pipe(Effect.mapError(failed("Could not wait for the turn")));
        let run = waited.run;
        if (waited.timedOut || run === null) continue;
        // The agent may have ended its turn to wait for something that will wake it.
        const quiet = options?.quiet;
        const owes = (candidate: NonNullable<typeof waited.run>) =>
          candidate.status === "completed" &&
          candidate.outputSchema !== undefined &&
          candidate.output === undefined;
        while (owes(run)) {
          if (quiet === undefined) break;
          const owed: WorkflowThreadPort.WorkflowThreadWaitResult = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              runId: run.id,
              untilOutput: true,
              timeoutMs: Duration.toMillis(quiet),
            })
            .pipe(Effect.mapError(failed("Could not wait for the turn's result")));
          if (owed.run === null) break;
          run = owed.run;
          if (!owed.timedOut) continue;
          // Quiet is counted from the thread's last turn, so one under way is waited out first.
          const latest = yield* threads
            .waitForThread({
              projectId: shell.projectId,
              threadId,
              timeoutMs: Duration.toMillis(WAIT_SLICE),
            })
            .pipe(Effect.mapError(failed("Could not wait for the thread")));
          if (latest.run === null || latest.run.id === run.id) break;
          if (!latest.timedOut && latest.run.ordinal <= quietSince) break;
          quietSince = latest.timedOut ? quietSince : latest.run.ordinal;
        }
        yield* noteLinked(threadId, turn.startedAt);
        if (run.status !== "completed") {
          // Interrupted or cancelled is someone stopping it; the rest is the turn dying.
          const ending = run.status === "failed" ? ("failed" as const) : ("stopped" as const);
          return { ending, detail: run.status, reply: "" };
        }
        const reply = yield* threads
          .readTurnReply(threadId, run)
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply,
          ...(run.output === undefined ? {} : { output: run.output.value }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target) {
      const environment = elsewhere(target.environment);
      if (environment !== undefined)
        return yield* linked.interrupt(target.threadId, environment, target.turnId);
      const thread = target.threadId;
      if (thread.trim().length === 0) return "ended" as const;
      const threadId = ThreadId.make(thread);
      const requestedRunId =
        target.turnId === undefined || target.turnId === "" ? undefined : (target.turnId as RunId);
      const attempt = yield* readWorkAttemptByChildThreadInTx(threadId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(SqlClient.SafeIntegers, false),
        Effect.mapError(failed("Could not read the Worker attempt")),
      );
      if (
        target.remoteWorkAttemptId !== undefined &&
        attempt?.attemptId !== target.remoteWorkAttemptId
      )
        return yield* new WorkflowAgentError({
          reason: "The formal remote Work attempt is unavailable.",
        });
      if (attempt && (!requestedRunId || attempt.runId === requestedRunId)) {
        if (attempt.phase === "result_committed") return "ended" as const;
        const workItem = yield* readWorkItemInTx(attempt.workItemId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SqlClient.SafeIntegers, false),
          Effect.mapError(failed("Could not read the WorkItem")),
        );
        if (
          workItem?.origin.initiator.kind !== "workflow_step" ||
          workItem.currentAttemptId !== attempt.attemptId ||
          workItem.status === "rejected"
        )
          return "ended" as const;
        const remote =
          attempt.targetEnvironmentId !== undefined && attempt.targetEnvironmentId !== "local";
        if (workItem.status === "cancelled") {
          if (remote)
            return yield* new WorkflowAgentError({
              reason: "The remote cancellation is awaiting confirmation.",
            });
          return "ended" as const;
        }
        // Cancel the recorded attempt through WorkService even before a thread exists.
        const receipt = yield* work
          .dispatch({
            requestId: RequestId.make(`workflow:cancel:${attempt.attemptId}:${workItem.version}`),
            command: WorkCancelCommand,
            payload: { workItemId: workItem.workItemId, expectedVersion: workItem.version },
          })
          .pipe(Effect.mapError(failed("Could not cancel the Worker")));
        if (receipt.outcome.kind === "success" && !remote) return "stopped" as const;
        const latest = yield* readWorkAttemptByChildThreadInTx(threadId).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(SqlClient.SafeIntegers, false),
          Effect.mapError(failed("Could not read the Worker attempt")),
        );
        if (latest?.phase === "result_committed") return "ended" as const;
        return yield* new WorkflowAgentError({
          reason:
            receipt.outcome.kind === "success"
              ? "The remote cancellation is awaiting confirmation."
              : `Could not cancel the Worker: ${receipt.outcome.error._tag}.`,
        });
      }
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${requestedRunId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(requestedRunId === undefined ? {} : { runId: requestedRunId }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);

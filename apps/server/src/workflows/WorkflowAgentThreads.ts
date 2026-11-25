// Agent steps as threads: a step's turn is an ordinary thread turn that was asked for a result.
import { CommandId, ProjectId, type RunId, ThreadId } from "@exodus/contracts";
import {
  type BotId,
  type ExecutionSnapshotId,
  RequestId,
  StartWorkerResult,
  WorkStartWorkerCommand,
} from "@exodus/contracts/exodus";
import { subagentResultForRun } from "@exodus/provider-core/server/subagentProjection";
import * as Digest from "effect/crypto/Digest";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { hasUnsafeHandoffReplay } from "../exodus/handoff/handoffEvidence.ts";
import { MainService } from "../exodus/main/MainService.ts";
import { readCurrentMainBindingInTx, readMainConversationInTx } from "../exodus/main/mainStore.ts";
import { WorkService } from "../exodus/work/workService.ts";
import * as ThreadManagement from "../orchestration-v2/threads/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { isProjectPath } from "./options.ts";
import * as WorkflowAgentLinks from "./WorkflowAgentLinks.ts";
import {
  checkWorkflowBot,
  launchOnContinue,
  WorkflowAgentError,
  WorkflowAgents,
} from "./WorkflowAgents.ts";
import { noteReference } from "./runReferences.ts";
import { linkedPullRequestReferences } from "./WorkflowForge.ts";

// A turn can run for hours. Each look is bounded so a wait that lost its event is asked again.
const WAIT_SLICE = Duration.minutes(10);
const decodeWorker = Schema.decodeUnknownEffect(StartWorkerResult);
type StartInput = Parameters<WorkflowAgents["Service"]["start"]>[0];

const failed = (reason: string) => (cause: unknown) =>
  new WorkflowAgentError({
    reason: `${reason}: ${cause instanceof Error ? cause.message : String(cause)}`,
  });

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const digest = yield* Digest.Digest;
  const linked = yield* WorkflowAgentLinks.make;
  const sql = yield* SqlClient.SqlClient;
  const main = yield* MainService;
  const work = yield* WorkService;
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

  const readBinding = Effect.fn("WorkflowAgentThreads.readBinding")(function* (threadId: ThreadId) {
    const [binding] = yield* sql<{
      botId: BotId;
      kind: string;
      status: string;
      projectId: ProjectId | null;
    }>`
      SELECT bot_id AS botId, kind, status, project_id AS projectId
      FROM exodus_execution_bindings WHERE thread_id = ${threadId}
    `.pipe(Effect.mapError(failed("Could not read the thread binding")));
    return binding;
  });

  const currentMain = Effect.fn("WorkflowAgentThreads.currentMain")(function* (botId: BotId) {
    const conversation = yield* readMainConversationInTx(botId);
    if (conversation === undefined) return undefined;
    const binding = yield* readCurrentMainBindingInTx(conversation.conversationId);
    if (
      binding?.botId !== botId ||
      binding.status !== "valid" ||
      (yield* hasUnsafeHandoffReplay(binding.bindingId))
    )
      return undefined;
    return binding;
  });

  // Admission returns a durable receipt. The outbox associates its snapshot with the native run.
  const awaitTurn = Effect.fn("WorkflowAgentThreads.awaitTurn")(function* (
    db: NonNullable<typeof sql>,
    threadId: ThreadId,
    snapshotId: ExecutionSnapshotId,
  ) {
    const deadline = (yield* Clock.currentTimeMillis) + 60_000;
    while (true) {
      const [row] = yield* db<{ runId: RunId | null }>`
        SELECT run_id AS runId FROM exodus_execution_snapshots
        WHERE snapshot_id = ${snapshotId} AND thread_id = ${threadId}
      `.pipe(Effect.mapError(failed("Could not reconcile the admitted turn")));
      if (row?.runId != null) return { threadId, turnId: row.runId };
      if ((yield* Clock.currentTimeMillis) >= deadline) {
        return yield* new WorkflowAgentError({
          reason: "Exodus admitted the work, but its native turn has not been confirmed.",
        });
      }
      yield* Effect.sleep("250 millis");
    }
  });

  const continueMain = Effect.fn("WorkflowAgentThreads.continueMain")(function* (
    input: StartInput,
    id: string,
    threadId: ThreadId,
    binding: NonNullable<Effect.Success<ReturnType<typeof readBinding>>>,
  ) {
    if (input.botId !== binding.botId || binding.status !== "valid") {
      return yield* new WorkflowAgentError({
        reason: "The thread requires its active, explicitly assigned Bot.",
      });
    }
    yield* checkProject(input, binding.projectId);
    if (binding.kind !== "bot_main" || input.outputSchema !== undefined) {
      return yield* new WorkflowAgentError({
        reason: "Formal admission for this workflow continuation is unavailable.",
      });
    }
    const current = yield* currentMain(binding.botId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(failed("Could not check the current Main binding")),
    );
    if (current?.threadId !== threadId || current.projectId !== binding.projectId) {
      return yield* new WorkflowAgentError({
        reason: "The thread is no longer the Bot's active Main binding.",
      });
    }
    const { result } = yield* main
      .send({
        requestId: RequestId.make(id),
        expectedVersion: current.pointerVersion,
        botId: binding.botId,
        text: input.prompt,
      })
      .pipe(Effect.mapError(failed("Could not admit the workflow turn")));
    if (result.threadId !== threadId) {
      return yield* new WorkflowAgentError({
        reason: "Main resolved the request to a different thread.",
      });
    }
    return yield* awaitTurn(sql, threadId, result.snapshotId);
  });

  const startWorker = Effect.fn("WorkflowAgentThreads.startWorker")(function* (
    input: StartInput,
    id: string,
    botId: BotId,
    projectId: ProjectId | null,
  ) {
    if (input.launch !== undefined || input.outputSchema !== undefined) {
      return yield* new WorkflowAgentError({
        reason: "Formal Worker admission is unavailable for these options.",
      });
    }
    const origin = yield* currentMain(botId).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.mapError(failed("Could not read the Worker's Main origin")),
    );
    if (origin === undefined) {
      return yield* new WorkflowAgentError({
        reason: "The workflow Bot has no eligible Main binding for a Worker.",
      });
    }
    const effort = input.model?.options?.find((option) => option.id === "thinking")?.value;
    const receipt = yield* work
      .startWorker(
        {
          requestId: RequestId.make(id),
          expectedVersion: null,
          command: WorkStartWorkerCommand,
          payload: {
            origin: {
              bindingId: origin.bindingId,
              conversationId: origin.conversationId,
              messageId: null,
              initiator: { kind: "user" },
              audience: { kind: "bot_private", botId },
            },
            responsibleBotId: botId,
            projectId,
            parentRunId: null,
            title: input.title,
            goal: input.title,
            completionCondition: "Complete the workflow step and report its outcome.",
            prompt: input.prompt,
            ...(input.model === undefined
              ? {}
              : {
                  modelSelection: {
                    instanceId: input.model.instanceId,
                    model: input.model.model,
                    effort: typeof effort === "string" ? effort : null,
                  },
                }),
          },
        },
        { kind: "user" },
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
    return yield* awaitTurn(sql, worker.childThreadId, snapshotId);
  });

  return WorkflowAgents.of({
    start: Effect.fn("WorkflowAgentThreads.start")(function* (input) {
      if (input.botId === undefined) {
        return yield* new WorkflowAgentError({
          reason: "A workflow agent requires an explicitly assigned Bot.",
        });
      }
      const id = yield* idOf(input.key);
      const environment = elsewhere(input.environment);
      if (environment !== undefined) return yield* linked.start(input, environment, id, here);

      if (input.thread !== undefined) {
        if (input.launch !== undefined) return yield* launchOnContinue;
        const threadId = ThreadId.make(input.thread);
        const binding = yield* readBinding(threadId);
        if (binding === undefined) {
          return yield* new WorkflowAgentError({
            reason: "The thread has no Exodus binding for the assigned Bot.",
          });
        }
        return yield* continueMain(input, id, threadId, binding);
      }

      const target = input.project === undefined ? null : yield* projectIdOf(input.project);
      yield* checkProject(input, target);
      return yield* startWorker(input, id, input.botId, target);
    }),
    result: Effect.fn("WorkflowAgentThreads.result")(function* (turn, options) {
      const environment = elsewhere(turn.environment);
      if (environment !== undefined) return yield* linked.result(turn, environment, options);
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
          const owed: ThreadManagement.ThreadManagementWaitResult = yield* threads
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
        const records = yield* threads
          .getThreadRecords(threadId, ["messages", "turnItems", "providerTurns"])
          .pipe(Effect.mapError(failed("Could not read the turn's reply")));
        return {
          ending: "completed" as const,
          detail: "",
          reply: subagentResultForRun(records, run).text,
          ...(run.output === undefined ? {} : { output: run.output.value }),
        };
      }
    }),
    interrupt: Effect.fn("WorkflowAgentThreads.interrupt")(function* (target) {
      const environment = elsewhere(target.environment);
      if (environment !== undefined)
        return yield* linked.interrupt(target.threadId, environment, target.turnId);
      const thread = target.threadId;
      const threadId = ThreadId.make(thread);
      const shell = yield* threads
        .getThreadShell(threadId)
        .pipe(Effect.mapError(failed("Could not read the thread")));
      if (shell === null) return "ended" as const;
      const stopped = yield* threads
        .interruptThread({
          projectId: shell.projectId,
          threadId,
          commandId: CommandId.make(
            `workflow:interrupt:${thread}:${target.turnId ?? ""}:${yield* Clock.currentTimeMillis}`,
          ),
          reason: "Its workflow run was cancelled",
          ...(target.turnId === undefined ? {} : { runId: target.turnId as RunId }),
        })
        .pipe(Effect.mapError(failed("Could not stop the thread")));
      return stopped.type === "interrupt_requested" ? ("stopped" as const) : ("ended" as const);
    }),
  });
});

export const layer = Layer.effect(WorkflowAgents, make);

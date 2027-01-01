import type {
  ModelSelection,
  ExecutionThreadLaunchWorkspaceStrategy,
  ProviderInteractionMode,
  RuntimeMode,
} from "@exodus/contracts/execution";
import type { ProjectId, ThreadId, BotId } from "@exodus/contracts/protocol/identity";
import type { WorkflowRemoteReadTarget } from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { readBotById } from "../../bot/identity/botStore.ts";
import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import type { IssueAddress } from "./runReferences.ts";

export class WorkflowAgentError extends Schema.TaggedError<WorkflowAgentError>()(
  "WorkflowAgentError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export interface AgentModel {
  readonly instanceId: string;
  readonly model: string;
  /** The model's own options, such as reasoning effort, as `{ id, value }` pairs. */
  readonly options?: ModelSelection["options"];
}

export type WorkflowAgentAssignment = {
  readonly botId: BotId;
  readonly projectId: ProjectId | null;
  /** Present only on a structured plan compiled by the Host. */
  readonly remoteReadTarget?: WorkflowRemoteReadTarget | undefined;
  readonly remoteReadPlanDigest?: string | undefined;
  readonly target:
    | { readonly kind: "main"; readonly threadId: ThreadId }
    | { readonly kind: "worker"; readonly environment?: string };
};

/** How a new thread starts, as `exodus_thread_launch` takes it. Unset fields follow the project. */
export interface AgentLaunch {
  /** Where its files are: the project's checkout by default, or a worktree of its own. */
  readonly workspace?: ExecutionThreadLaunchWorkspaceStrategy | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
}

export const AgentWorkAttempt = Schema.Struct({
  workItemId: Schema.String,
  attemptId: Schema.String,
  bindingId: Schema.String,
  executionSnapshotId: Schema.String,
  workflowRunId: Schema.String,
  workflowStepName: Schema.String,
  responsibleBotId: Schema.String,
});
export type AgentWorkAttempt = typeof AgentWorkAttempt.Type;

export const AgentRemoteWorkAttempt = Schema.Struct({
  workItemId: Schema.String,
  attemptId: Schema.String,
  bindingId: Schema.String,
  dispatchReceiptKey: Schema.String,
  workflowRunId: Schema.String,
  workflowStepName: Schema.String,
  responsibleBotId: Schema.String,
  environmentId: Schema.String,
  remoteProjectId: Schema.String,
});
export type AgentRemoteWorkAttempt = typeof AgentRemoteWorkAttempt.Type;

export const AgentTurn = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  /** The linked environment the thread is in. Absent for this one. */
  environment: Schema.optional(Schema.String),
  /** Formal local Worker attempt bound from WorkService.startWorker's receipt. */
  workAttempt: Schema.optional(AgentWorkAttempt),
  remoteWorkAttempt: Schema.optional(AgentRemoteWorkAttempt),
  /** When the step's first turn started, which its time limit counts from. */
  startedAt: Schema.optional(Schema.Number),
  /** Why no turn was started, for a step that takes that as an answer. The ids are then empty. */
  failed: Schema.optional(Schema.String),
});
export type AgentTurn = typeof AgentTurn.Type;

export const AgentResult = Schema.Struct({
  /**
   * How the turn ended. `stopped` is someone ending it on purpose, which is not a reason to try
   * again; `failed` is the turn dying underneath the agent.
   */
  ending: Schema.Literals(["completed", "failed", "stopped"]),
  detail: Schema.String,
  reply: Schema.String,
  /** What the agent submitted against the output schema, when it did. */
  output: Schema.optional(Schema.Json),
});
export type AgentResult = typeof AgentResult.Type;

/** What a continued thread says to options that only shape a new one. */
export const launchOnContinue = new WorkflowAgentError({
  reason:
    "`workspace`, `runtimeMode` and `interactionMode` shape a new thread. A continued `thread` keeps how it started.",
});

export const checkWorkflowBot = Effect.fn("WorkflowAgents.checkWorkflowBot")(function* (
  sql: SqlClient.SqlClient | undefined,
  botId: BotId,
  projectId: ProjectId | null,
) {
  if (sql === undefined) {
    return yield* new WorkflowAgentError({ reason: "Bot authorization is unavailable." });
  }
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const bot = yield* readBotById(botId);
        if (bot?.lifecycle !== "active" || bot.deletionBarrierAt !== null) {
          return yield* new WorkflowAgentError({ reason: `Bot ${botId} is no longer active.` });
        }
        if (projectId !== null && !(yield* hasActiveProjectGrantInTx(botId, projectId))) {
          return yield* new WorkflowAgentError({
            reason: `Bot ${botId} has no active grant for project ${projectId}.`,
          });
        }
      }),
    )
    .pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(SqlClient.SafeIntegers, false),
      Effect.catchTags({
        SqlError: () =>
          Effect.fail(new WorkflowAgentError({ reason: "Bot authorization is unavailable." })),
      }),
    );
});

/** Where agent steps run. The server implements it with threads; tests stand in for it. */
export class WorkflowAgents extends Context.Service<
  WorkflowAgents,
  {
    /** Start a turn. The same `key` is the same turn, however often it is asked for. */
    readonly start: (input: {
      readonly key: string;
      /** The run and step this turn is for, which a new thread is marked with. */
      readonly origin: { readonly runId: string; readonly workflow: string; readonly step: string };
      readonly title: string;
      readonly prompt: string;
      readonly outputSchema: Readonly<Record<string, Schema.Json>> | undefined;
      readonly model: AgentModel | undefined;
      /** Responsibility and project scope supplied by trusted workflow configuration. */
      readonly botId?: BotId | undefined;
      readonly ancestorBotIds?: ReadonlyArray<BotId> | undefined;
      readonly allowedProjectIds?: ReadonlyArray<ProjectId> | undefined;
      readonly assignedProjectId?: ProjectId | null | undefined;
      readonly remoteReadTarget?: WorkflowRemoteReadTarget | undefined;
      readonly remoteReadPlanDigest?: string | undefined;
      /** The project a new thread is made in: its id, or its folder. Not needed to continue `thread`. */
      readonly project: string | undefined;
      /** The linked environment to run in. Absent for this one. */
      readonly environment: string | undefined;
      /** Continue this thread instead of starting one. */
      readonly thread: string | undefined;
      /** An issue the thread is about, which it is linked to. */
      readonly issue?: IssueAddress | undefined;
      /** How a new thread starts. Refused with `thread`, which keeps how it started. */
      readonly launch?: AgentLaunch | undefined;
    }) => Effect.Effect<AgentTurn, WorkflowAgentError>;
    /**
     * Wait for the turn to end and return what it produced. With `quiet`, a turn that ended
     * without the output it owes is waited past: its agent may be waiting to be woken, and
     * submits from a later turn. Only once the thread has done nothing for `quiet` is the turn
     * returned without output.
     */
    readonly result: (
      turn: AgentTurn,
      options?: { readonly quiet?: Duration.Duration | undefined },
    ) => Effect.Effect<AgentResult, WorkflowAgentError>;
    /**
     * Stop whatever the thread is doing, when its run is cancelled. `ended` when there was nothing
     * to stop: the turn had already ended.
     */
    readonly interrupt: (thread: {
      readonly threadId: string;
      readonly environment?: string | undefined;
      /** The step's own turn. With it, a turn of someone else's on the same thread is left alone. */
      readonly turnId?: string | undefined;
      readonly remoteWorkAttemptId?: string | undefined;
    }) => Effect.Effect<"stopped" | "ended", WorkflowAgentError>;
  }
>()("@exodus/server/workflow/step/WorkflowAgents") {}

export const startAssignedAgent = Effect.fn("WorkflowAgents.startAssigned")(function* (
  agents: WorkflowAgents["Service"],
  input: Parameters<WorkflowAgents["Service"]["start"]>[0],
  scope: {
    readonly agent?: WorkflowAgentAssignment | undefined;
    readonly requiresBot: boolean;
    readonly ancestorBotIds?: ReadonlyArray<BotId> | undefined;
  },
) {
  if (scope.agent === undefined) {
    if (
      scope.requiresBot ||
      input.botId !== undefined ||
      input.ancestorBotIds !== undefined ||
      input.remoteReadTarget !== undefined ||
      input.remoteReadPlanDigest !== undefined
    ) {
      return yield* new WorkflowAgentError({
        reason: "A triggered workflow agent requires an explicitly assigned Bot.",
      });
    }
    return yield* agents.start(input);
  }
  const { botId, projectId, target, remoteReadTarget, remoteReadPlanDigest } = scope.agent;
  const assignedThread = target.kind === "main" ? target.threadId : undefined;
  const project = target.kind === "worker" ? (projectId ?? undefined) : undefined;
  const environment = target.kind === "worker" ? target.environment : undefined;
  if (
    (input.botId !== undefined && input.botId !== botId) ||
    input.ancestorBotIds !== undefined ||
    input.remoteReadTarget !== undefined ||
    input.remoteReadPlanDigest !== undefined ||
    (assignedThread !== undefined &&
      input.thread !== undefined &&
      input.thread !== assignedThread) ||
    (input.project !== undefined && input.project !== project) ||
    (input.environment !== undefined && input.environment !== environment)
  ) {
    return yield* new WorkflowAgentError({
      reason: "An agent step cannot override its workflow definition's Bot or target.",
    });
  }
  return yield* agents.start({
    ...input,
    botId,
    ...(scope.ancestorBotIds !== undefined && scope.ancestorBotIds.length > 0
      ? { ancestorBotIds: scope.ancestorBotIds }
      : {}),
    assignedProjectId: projectId,
    ...(remoteReadTarget === undefined ? {} : { remoteReadTarget, remoteReadPlanDigest }),
    project,
    thread: assignedThread ?? input.thread,
    environment,
  });
});

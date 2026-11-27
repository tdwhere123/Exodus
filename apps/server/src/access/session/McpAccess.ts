import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import {
  type ScheduledTask,
  type ScheduledTaskError,
} from "@exodus/contracts/legacy-ade";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import type { ObservationRule, ObservationSubscription } from "@exodus/contracts/observation";
import type { ThreadOrProjectTarget } from "@exodus/contracts/access";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { McpInvocationScope } from "../../protocol/command/McpInvocationContext.ts";
import * as SourceAuthorization from "../disclosure/SourceAuthorization.ts";

export type McpObservationRuleAuthorizerFn = (
  subscription: ObservationSubscription,
  rule: ObservationRule,
) => Effect.Effect<boolean, SqlError | Schema.SchemaError, SqlClient.SqlClient>;

export const McpObservationRuleAuthorizer = Context.Reference<McpObservationRuleAuthorizerFn>(
  "@exodus/server/access/session/McpAccess/McpObservationRuleAuthorizer",
  {
    defaultValue: () => () => Effect.succeed(false),
  },
);

const denied = (reason: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `This caller cannot access that thread or project (${reason}).`,
  });

const lookupFailed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Unable to authorize this thread or project.",
});

const scheduleManagementTools = new Set([
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
  "run_scheduled_task_now",
]);
const isScheduleManagementTool = (id: string) =>
  scheduleManagementTools.has(id.trim().replace(/^mcp__exodus__/, ""));

/** Keep the live credential's tool ceiling aligned with the schedule command boundary. */
export const fenceScheduledTaskTools = Effect.fn("ExodusMcpAccess.fenceScheduledTaskTools")(
  function* (
    authorization: SourceAuthorization.SourceAuthorization["Service"],
    credential: Parameters<
      SourceAuthorization.SourceAuthorization["Service"]["readAuthorizedToolIds"]
    >[0],
  ) {
    const tools = yield* authorization.readAuthorizedToolIds(credential);
    if (tools === undefined || !tools.some(isScheduleManagementTool)) return tools;
    const caller = yield* authorization.readLiveCallerByThread(credential.threadId);
    return caller !== undefined &&
      caller.kind !== "ephemeral_worker" &&
      caller.bindingId === credential.execution.bindingId &&
      caller.generation === credential.execution.bindingGeneration
      ? tools
      : tools.filter((id) => !isScheduleManagementTool(id));
  },
);

const checkTarget = Effect.fn("ExodusMcpAccess.checkTarget")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined) return undefined;
  const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  if (Option.isNone(authorization)) {
    if (scope.thread?.execution !== undefined) return yield* lookupFailed;
    return undefined;
  }
  return yield* authorization.value
    .authorizeThreadOrProjectTool(
      callerThreadId,
      target,
      scope.thread?.execution === undefined ? undefined : scope.thread,
    )
    .pipe(Effect.mapError(() => lookupFailed));
});

export const authorizeTarget = Effect.fn("ExodusMcpAccess.authorizeTarget")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  const decision = yield* checkTarget(scope, target);
  if (decision?.decision === "deny") return yield* denied(decision.reason);
  return decision;
});

export const targetVisible = Effect.fn("ExodusMcpAccess.targetVisible")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  return (yield* checkTarget(scope, target))?.decision !== "deny";
});

export const readScheduledTaskCaller = Effect.fn("ExodusMcpAccess.readScheduledTaskCaller")(
  function* (scope: McpInvocationScope) {
    if (scope.executionKind === "ephemeral_worker") return yield* denied("scheduled_task_caller");
    const thread = scope.thread;
    if (thread === undefined) return;
    const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
    if (Option.isNone(authorization)) {
      if (thread.execution !== undefined) return yield* denied("scheduled_task_caller");
      return;
    }
    const decision = yield* authorization.value
      .authorizeExecution(thread)
      .pipe(Effect.mapError(() => lookupFailed));
    if (decision.decision === "deny") return yield* denied(decision.reason);
    if (decision.subject !== "exodus") return;
    const caller = yield* authorization.value
      .readLiveCallerByThread(thread.threadId)
      .pipe(Effect.mapError(() => lookupFailed));
    if (
      caller === undefined ||
      caller.kind === "ephemeral_worker" ||
      (thread.execution !== undefined &&
        (caller.bindingId !== thread.execution.bindingId ||
          caller.generation !== thread.execution.bindingGeneration))
    )
      return yield* denied("scheduled_task_caller");
    return caller;
  },
);

export const authorizeScheduledTask = Effect.fn("ExodusMcpAccess.authorizeScheduledTask")(
  function* (
    scope: McpInvocationScope,
    task: ScheduledTask,
    readObservation:
      | ((task: ScheduledTask) => Effect.Effect<
          | {
              readonly subscription: ObservationSubscription;
              readonly rules: readonly ObservationRule[];
            }
          | undefined,
          ScheduledTaskError
        >)
      | undefined,
  ) {
    const caller = yield* readScheduledTaskCaller(scope);
    yield* authorizeTarget(scope, { projectId: task.projectId });
    if (caller === undefined) {
      if (readObservation !== undefined) {
        const observation = yield* readObservation(task).pipe(Effect.mapError(() => lookupFailed));
        if (
          observation !== undefined &&
          (observation.subscription.exclusiveBotId !== null ||
            observation.subscription.ownerKind === "bot_private" ||
            observation.rules.some((rule) => rule.executorKind === "bot_worker"))
        ) {
          return yield* denied("scheduled_task_owner");
        }
      }
      if (task.threadId !== null) {
        yield* authorizeTarget(scope, { projectId: task.projectId, threadId: task.threadId });
      }
      return;
    }
    if (readObservation === undefined || task.threadId !== null)
      return yield* denied("scheduled_task_owner");
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql === undefined) return yield* lookupFailed;
    const allowed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const observation = yield* readObservation(task);
          if (
            observation?.subscription.ownerKind !== "project" ||
            observation.subscription.projectId !== task.projectId ||
            observation.subscription.exclusiveBotId !== caller.botId
          )
            return false;
          const authorizeRuleTarget = yield* McpObservationRuleAuthorizer;
          for (const rule of observation.rules) {
            if (
              rule.status === "active" &&
              rule.executorKind === "bot_worker" &&
              rule.responsibleBotId === caller.botId &&
              rule.targetProjectId === task.projectId &&
              (yield* authorizeRuleTarget(observation.subscription, rule))
            )
              return true;
          }
          return false;
        }),
      )
      .pipe(
        NodeSqliteClient.readOnly,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => lookupFailed),
      );
    if (!allowed) return yield* denied("scheduled_task_owner");
    return caller;
  },
);

export const requireNativeScheduleThread = Effect.fn("ExodusMcpAccess.requireNativeScheduleThread")(
  function* (scope: McpInvocationScope, threadId: ThreadId | undefined, projectId: ProjectId) {
    const denyNativeSchedule = () =>
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This schedule mode requires a verified native coding thread.",
      });
    if (scope.thread !== undefined) {
      if (scope.thread.execution !== undefined) return yield* denyNativeSchedule();
      const decision = yield* authorizeTarget(scope, {
        threadId: threadId ?? scope.thread.threadId,
        projectId,
      });
      if (
        decision === undefined ||
        decision.decision !== "allow" ||
        decision.subject !== "native"
      ) {
        return yield* denyNativeSchedule();
      }
      return;
    }
    if (scope.client === undefined) return yield* denyNativeSchedule();
    if (threadId === undefined) return;
    const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
    if (sql === undefined) return yield* denyNativeSchedule();
    const [nativeThread] = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_threads AS thread
      WHERE thread.thread_id = ${threadId}
        AND thread.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM exodus_execution_bindings AS binding
          WHERE binding.thread_id = thread.thread_id
        )
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(() => lookupFailed),
    );
    if (nativeThread === undefined) return yield* denyNativeSchedule();
  },
);

export const requireNativeProjectCreation = Effect.fn(
  "ExodusMcpAccess.requireNativeProjectCreation",
)(function* (scope: McpInvocationScope) {
  if (scope.thread?.execution !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This caller cannot create or clone a project.",
    });
  }
});

export const assertAllProjectsList = Effect.fn("ExodusMcpAccess.assertAllProjectsList")(function* (
  scope: McpInvocationScope,
  projectId: ProjectId,
) {
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined) return;
  const decision = yield* authorizeTarget(scope, { threadId: callerThreadId, projectId });
  if (decision?.subject === "exodus") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Listing every project is not available to this caller.",
    });
  }
});

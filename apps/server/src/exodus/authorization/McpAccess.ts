import {
  OrchestratorMcpFailure,
  type ProjectId,
  type ScheduledTask,
  type ScheduledTaskError,
} from "@exodus/contracts";
import type {
  ObservationRule,
  ObservationSubscription,
  ThreadOrProjectTarget,
} from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as SourceAuthorization from "./SourceAuthorization.ts";

const denied = (reason: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `This caller cannot access that thread or project (${reason}).`,
  });

const lookupFailed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Unable to authorize this thread or project.",
});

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
    const thread = scope.thread;
    if (thread === undefined) return;
    const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
    if (Option.isNone(authorization)) {
      if (thread.execution !== undefined) return yield* lookupFailed;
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
    if (caller === undefined || caller.kind === "ephemeral_worker")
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
      if (task.threadId !== null) {
        yield* authorizeTarget(scope, { projectId: task.projectId, threadId: task.threadId });
      }
      return;
    }
    if (readObservation === undefined || task.threadId === null)
      return yield* denied("scheduled_task_owner");
    yield* authorizeTarget(scope, { projectId: task.projectId, threadId: task.threadId });
    const observation = yield* readObservation(task).pipe(Effect.mapError(() => lookupFailed));
    if (
      observation?.subscription.ownerKind !== "project" ||
      observation.subscription.projectId !== task.projectId ||
      observation.subscription.exclusiveBotId !== caller.botId ||
      observation.subscription.status !== "active" ||
      !observation.rules.some(
        (rule) =>
          rule.responsibleBotId === caller.botId &&
          rule.targetProjectId === task.projectId &&
          rule.status === "active",
      )
    )
      return yield* denied("scheduled_task_owner");
    return caller;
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

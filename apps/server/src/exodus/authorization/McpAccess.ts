import { OrchestratorMcpFailure, type ProjectId, type ScheduledTask } from "@t3tools/contracts";
import type { ThreadOrProjectTarget } from "@t3tools/contracts/exodus";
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

export const authorizeScheduledTask = Effect.fn("ExodusMcpAccess.authorizeScheduledTask")(
  function* (scope: McpInvocationScope, task: Pick<ScheduledTask, "projectId" | "threadId">) {
    yield* authorizeTarget(scope, { projectId: task.projectId });
    if (task.threadId !== null) {
      yield* authorizeTarget(scope, { projectId: task.projectId, threadId: task.threadId });
    }
  },
);

export const requireNativeScheduledTaskMutation = Effect.fn(
  "ExodusMcpAccess.requireNativeScheduledTaskMutation",
)(function* (scope: McpInvocationScope) {
  if (scope.thread?.execution !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Protected executions can only list scheduled tasks.",
    });
  }
});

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

import { OrchestratorMcpFailure, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as SourceAuthorization from "./SourceAuthorization.ts";
import type { ThreadOrProjectTarget } from "./SourceAuthorization.ts";

const denied = (reason: string) =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: `This caller cannot access that thread or project (${reason}).`,
  });

const lookupFailed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message: "Unable to authorize this thread or project.",
});

export const authorizeTarget = Effect.fn("ExodusMcpAccess.authorizeTarget")(function* (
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
  if (scope.thread?.execution !== undefined) {
    const caller = yield* authorization.value
      .authorizeExecution(scope.thread)
      .pipe(Effect.mapError(() => lookupFailed));
    if (caller.decision === "deny") return yield* denied(caller.reason);
  }
  const decision = yield* authorization.value
    .authorizeThreadOrProjectTool(callerThreadId, target)
    .pipe(Effect.mapError(() => lookupFailed));
  if (decision.decision === "deny") return yield* denied(decision.reason);
  return decision;
});

export const targetVisible = Effect.fn("ExodusMcpAccess.targetVisible")(function* (
  scope: McpInvocationScope,
  target: ThreadOrProjectTarget,
) {
  const callerThreadId = scope.thread?.threadId;
  if (callerThreadId === undefined) return true;
  const authorization = yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization);
  if (Option.isNone(authorization)) {
    if (scope.thread?.execution !== undefined) return yield* lookupFailed;
    return true;
  }
  const decision = yield* authorization.value
    .authorizeThreadOrProjectTool(callerThreadId, target)
    .pipe(Effect.mapError(() => lookupFailed));
  return decision.decision === "allow";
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

export const filterListedThreads = Effect.fn("ExodusMcpAccess.filterListedThreads")(function* <
  T extends { readonly id: ThreadId; readonly projectId: ProjectId },
>(scope: McpInvocationScope, threads: ReadonlyArray<T>) {
  const visible: T[] = [];
  for (const thread of threads) {
    if (yield* targetVisible(scope, { threadId: thread.id, projectId: thread.projectId })) {
      visible.push(thread);
    }
  }
  return visible;
});

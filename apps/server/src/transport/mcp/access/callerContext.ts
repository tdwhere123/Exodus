import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import { authorizeTarget } from "../../../access/session/McpAccess.ts";
import type {
  ProjectionRecordField,
  ProjectionRecordFilter,
} from "../../../execution/engine/projection/ProjectionStore.ts";
import * as ThreadManagement from "../../../execution/engine/threads/ThreadManagementService.ts";
import {
  clientModeCeiling,
  type McpInvocationScope,
  requireThreadScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import {
  errorMessage,
  failure,
  isLiveCallerShell,
  threadManagementFailure,
  threadNotFound,
} from "./threadAccess.ts";

// The service is shared across requests. Caller snapshots are acquired per operation.
export const makeCallerContext = (
  threadManagement: Pick<
    ThreadManagement.ThreadManagementService["Service"],
    "getThreadRecords" | "getThreadShell" | "getProjectThreadRecords"
  >,
) => {
  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("orchestration")
      ? Effect.void
      : Effect.fail(
          failure(
            "capability_denied",
            "This MCP credential does not grant orchestration capabilities.",
          ),
        );

  const loadThreadRecords = <K extends ProjectionRecordField>(
    threadId: ThreadId,
    fields: ReadonlyArray<K>,
    filter?: ProjectionRecordFilter,
  ) =>
    threadManagement
      .getThreadRecords(threadId, fields, filter)
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to read thread ${threadId}: ${errorMessage(error)}`,
          ),
        ),
      );

  // Runs on every MCP call, and long threads hold thousands of records; callers need only active runs.
  const loadCallerRecords = <K extends "runs">(threadId: ThreadId, fields: ReadonlyArray<K>) =>
    loadThreadRecords(threadId, fields, {
      runStatuses: ThreadManagement.ACTIVE_RUN_STATUSES,
    });

  const loadCaller = Effect.fn("OrchestratorMcpService.loadCaller")(function* <K extends "runs">(
    scope: McpInvocationScope,
    fields: ReadonlyArray<K>,
  ) {
    yield* requireCapability(scope);
    if (scope.thread === undefined) {
      return {
        parent: undefined,
        limits: clientModeCeiling(scope.client),
      } as const;
    }
    const parent = yield* loadCallerRecords(scope.thread.threadId, fields);
    return {
      parent,
      limits: {
        runtimeMode: parent.thread.runtimeMode,
        interactionMode: parent.thread.interactionMode,
      },
    } as const;
  });

  const loadThreadCaller = Effect.fn("OrchestratorMcpService.loadThreadCaller")(function* (
    scope: McpInvocationScope,
    operation: string,
  ) {
    yield* requireCapability(scope);
    const threadScope = yield* requireThreadScope(scope, operation);
    const parent = yield* loadCallerRecords(threadScope.thread.threadId, ["runs"]);
    return { scope: threadScope, parent } as const;
  });

  const resolveProjectTarget = (
    parent: Pick<OrchestrationV2ThreadProjection, "thread"> | undefined,
    projectId: ProjectId | undefined,
    missingMessage = "Pass projectId: this MCP client is not running inside an Exodus thread.",
  ) =>
    projectId !== undefined
      ? Effect.succeed(projectId)
      : parent !== undefined
        ? Effect.succeed(parent.thread.projectId)
        : Effect.fail(failure("target_required", missingMessage));

  const loadTargetThread = Effect.fn("OrchestratorMcpService.loadTargetThread")(function* (
    scope: McpInvocationScope,
    threadId: ThreadId,
  ) {
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError(threadManagementFailure));
    if (shell === null || shell.deletedAt !== null) {
      return yield* threadNotFound(
        threadManagement,
        scope,
        threadId,
        `Thread ${threadId} was not found.`,
      );
    }
    // Keeps legacy import and project validation; callers read only the thread row.
    return yield* threadManagement
      .getProjectThreadRecords({ projectId: shell.projectId, threadId }, [])
      .pipe(Effect.mapError(threadManagementFailure));
  });

  const loadScopedThread = Effect.fn("OrchestratorMcpService.loadScopedThread")(function* <
    K extends "runs",
  >(scope: McpInvocationScope, threadId: ThreadId, callerFields: ReadonlyArray<K>) {
    const caller = yield* loadCaller(scope, callerFields);
    // Only the thread row: the caller's own record holds just its active runs.
    const target: Pick<OrchestrationV2ThreadProjection, "thread"> =
      caller.parent !== undefined && threadId === caller.parent.thread.id
        ? caller.parent
        : yield* loadTargetThread(scope, threadId);
    yield* authorizeTarget(scope, {
      threadId,
      projectId: target.thread.projectId,
    });
    return { ...caller, target } as const;
  });

  /** Cross-thread writes require a live caller run; stale session credentials cannot authorize them. */
  const assertLiveCallerForOtherThread = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    target: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) =>
    parent === undefined || target.thread.id === parent.thread.id
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCallerForOtherProject = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs"> | undefined,
    projectId: ProjectId,
  ) =>
    parent === undefined || projectId === parent.thread.projectId
      ? Effect.void
      : assertLiveCaller(scope, parent);

  const assertLiveCaller = (
    scope: McpInvocationScope,
    parent: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
  ) => {
    const notActive = failure(
      "parent_not_active",
      "The calling provider no longer owns an active thread run.",
    );
    const activeRun = ThreadManagement.latestActiveRun(parent);
    if (parent.thread.archivedAt === null && activeRun === undefined) {
      // Decide from this one fresh snapshot: a run may have started since `parent` was read.
      return threadManagement.getThreadShell(parent.thread.id).pipe(
        Effect.mapError(threadManagementFailure),
        Effect.flatMap((shell) =>
          isLiveCallerShell(shell, scope.thread?.providerInstanceId)
            ? Effect.void
            : Effect.fail(notActive),
        ),
      );
    }
    return parent.thread.archivedAt !== null ||
      activeRun === undefined ||
      activeRun.providerInstanceId !== scope.thread?.providerInstanceId
      ? Effect.fail(notActive)
      : Effect.void;
  };

  return {
    requireCapability,
    loadThreadRecords,
    loadCallerRecords,
    loadCaller,
    loadThreadCaller,
    resolveProjectTarget,
    loadScopedThread,
    assertLiveCallerForOtherThread,
    assertLiveCallerForOtherProject,
    assertLiveCaller,
  };
};

import {
  StartValidationFailure,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type ExecutionSnapshot,
  type ExplicitPiModelSelection,
  type WorkspaceIdentity,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";

import * as RuntimePolicy from "../engine/projects/RuntimePolicy.ts";
import type { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProviderInstanceRegistry from "../provider/registry/ProviderInstanceRegistry.ts";

export function executionDispatchSelection(selection: ExplicitPiModelSelection): ModelSelection {
  return {
    instanceId: selection.instanceId,
    model: selection.model,
    options: [{ id: "thinking", value: selection.effort }],
  };
}

function samePaths(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((path, index) => path === right[index]);
}

export function sameWorkspace(left: WorkspaceIdentity, right: WorkspaceIdentity) {
  return (
    left.cwdSource === right.cwdSource &&
    left.cwd === right.cwd &&
    samePaths(left.trackedRoots, right.trackedRoots) &&
    samePaths(left.extraRoots, right.extraRoots)
  );
}

type ExecutionTarget = Pick<
  ExecutionSnapshot,
  "snapshotId" | "t3ThreadId" | "projectId" | "modelSelection"
> &
  Partial<Pick<ExecutionSnapshot, "bindingId">>;

export const resolveExecutionWorkspace = Effect.fn("ExodusExecution.resolveWorkspace")(function* (
  target: ExecutionTarget,
  thread: OrchestrationV2AppThread,
  isScratchProject?: ManagedProjectFolders["Service"]["isScratchProject"],
) {
  const { snapshotId, t3ThreadId, projectId } = target;
  const isolatedAttemptId = RuntimePolicy.isolatedWorkerAttemptId(thread.projectId);
  const matchesProject =
    isolatedAttemptId !== undefined
      ? projectId === null &&
        isolatedAttemptId.length > 0 &&
        target.bindingId === `worker-${isolatedAttemptId}`
      : projectId === null
        ? yield* isScratchProject?.(thread.projectId) ?? Effect.succeed(false)
        : thread.projectId === projectId;
  if (thread.id !== t3ThreadId || !matchesProject) {
    return yield* new StartValidationFailure({ snapshotId, reason: "thread_mismatch" });
  }
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const instance = yield* providers.getInstance(target.modelSelection.instanceId);
  if (instance?.driverKind !== "pi" || !instance.enabled) {
    return yield* new StartValidationFailure({ snapshotId, reason: "provider_unavailable" });
  }

  const modelSelection = executionDispatchSelection(target.modelSelection);
  const runtime = yield* RuntimePolicy.RuntimePolicyV2;
  const policy = yield* runtime.resolve({ thread, modelSelection }).pipe(
    Effect.catchTags({
      RuntimePolicyResolveError: () =>
        Effect.fail(new StartValidationFailure({ snapshotId, reason: "workspace_unavailable" })),
    }),
  );
  if (policy.workspaceResolution?.multiRootDegraded === true) {
    return yield* new StartValidationFailure({ snapshotId, reason: "multi_root_degraded" });
  }
  const workspaceIdentity = yield* RuntimePolicy.resolveWorkspaceIdentity(policy).pipe(
    Effect.mapError(
      () => new StartValidationFailure({ snapshotId, reason: "workspace_unavailable" }),
    ),
  );
  if (workspaceIdentity === undefined) {
    return yield* new StartValidationFailure({ snapshotId, reason: "workspace_unavailable" });
  }
  return { policy, workspaceIdentity, modelSelection };
});

export const validateExecutionStart = Effect.fn("ExodusExecution.validateStart")(function* (
  snapshot: ExecutionSnapshot,
  thread: OrchestrationV2AppThread,
  isScratchProject?: ManagedProjectFolders["Service"]["isScratchProject"],
) {
  const start = yield* resolveExecutionWorkspace(snapshot, thread, isScratchProject);
  if (!sameWorkspace(snapshot.workspaceIdentity, start.workspaceIdentity)) {
    return yield* new StartValidationFailure({
      snapshotId: snapshot.snapshotId,
      reason: "workspace_mismatch",
    });
  }
  return start;
});

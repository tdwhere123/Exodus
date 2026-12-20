import {
  StartValidationFailure,
  type RuntimeMode,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type ExecutionSnapshot,
  type ExplicitPiModelSelection,
  type WorkspaceIdentity,
} from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import type { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProviderInstanceRegistry from "../provider/registry/ProviderInstanceRegistry.ts";
import { ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ProviderRuntimePolicy } from "../provider/providerRuntimePolicy.ts";
import * as WorkspaceFolders from "../../workspace/files/fs/WorkspaceFolders.ts";
import { readAdmittedIsolatedCwd } from "./executionSnapshots.ts";
import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";

import {
  captureProjectScopeServices,
  isolatedWorkerAttemptId,
  resolveThreadWorkspace,
} from "../../workspace/project/store/WorkspaceRuntimePolicy.ts";

const RuntimePolicyFailureReason = Schema.Literals([
  "missing_record",
  "storage",
  "enumeration",
  "snapshot_read",
]);

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    reason: RuntimePolicyFailureReason,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

type WorkspaceResolution = {
  readonly cwdSource: WorkspaceIdentity["cwdSource"];
  readonly multiRootDegraded: boolean;
};

export type ResolvedRuntimePolicy = ProviderRuntimePolicy & {
  readonly workspaceResolution?: WorkspaceResolution;
};

export interface ExecutionPolicyShape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<ResolvedRuntimePolicy, RuntimePolicyResolveError>;
}

export class ExecutionPolicy extends Context.Service<ExecutionPolicy, ExecutionPolicyShape>()(
  "@exodus/server/execution/binding/executionStart/ExecutionPolicy",
) {}

function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

export const layer: Layer.Layer<
  ExecutionPolicy,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | WorkspaceFolders.WorkspaceFolders
> = Layer.effect(
  ExecutionPolicy,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scopeServices = yield* captureProjectScopeServices();
    return ExecutionPolicy.of({
      resolve: Effect.fn("ExecutionPolicy.resolve")(function* (input) {
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const { thread } = input;
        const projectId = thread.projectId;
        const providerInstanceId = input.modelSelection.instanceId;
        const { cwd, workspace, cwdSource, multiRootDegraded } = yield* readAdmittedIsolatedCwd(
          thread,
        ).pipe(
          Effect.flatMap((admittedCwd) =>
            resolveThreadWorkspace(thread, admittedCwd, projects, workspaceFolders, scopeServices),
          ),
          Effect.mapError(
            (failure) =>
              new RuntimePolicyResolveError({ projectId, providerInstanceId, ...failure }),
          ),
        );
        return {
          ...ProviderRuntimePolicy.make({
            runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
            interactionMode: input.thread.interactionMode,
            cwd,
            ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
          }),
          workspaceResolution: { cwdSource, multiRootDegraded },
        } satisfies ResolvedRuntimePolicy;
      }),
    });
  }),
);

export function executionDispatchSelection(selection: ExplicitPiModelSelection): ModelSelection {
  return {
    instanceId: selection.instanceId,
    model: selection.model,
    options: [{ id: "thinking", value: selection.effort }],
  };
}

export const resolveWorkspaceIdentity = Effect.fn("ExecutionPolicy.resolveWorkspaceIdentity")(
  function* (policy: ResolvedRuntimePolicy) {
    if (policy.cwd === null || policy.workspaceResolution === undefined) return undefined;
    const fs = yield* FileSystem.FileSystem;
    const canonicalRoots = (paths: ReadonlyArray<string>) =>
      Effect.forEach([...new Set(paths)], (path) => fs.realPath(path)).pipe(
        Effect.map((roots) => [...new Set(roots)].sort()),
      );
    const cwd = yield* fs.realPath(policy.cwd);
    if ((yield* fs.stat(cwd)).type !== "Directory") return undefined;
    return {
      cwdSource: policy.workspaceResolution.cwdSource,
      cwd,
      trackedRoots: yield* canonicalRoots(
        policy.workspace?.folders.map((folder) => folder.path) ?? [],
      ),
      extraRoots: yield* canonicalRoots(policy.workspace?.extraRoots ?? []),
    };
  },
);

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
  const isolatedAttemptId = isolatedWorkerAttemptId(thread.projectId);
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
  const runtime = yield* ExecutionPolicy;
  const policy = yield* runtime.resolve({ thread, modelSelection }).pipe(
    Effect.catchTags({
      RuntimePolicyResolveError: () =>
        Effect.fail(new StartValidationFailure({ snapshotId, reason: "workspace_unavailable" })),
    }),
  );
  if (policy.workspaceResolution?.multiRootDegraded === true) {
    return yield* new StartValidationFailure({ snapshotId, reason: "multi_root_degraded" });
  }
  const workspaceIdentity = yield* resolveWorkspaceIdentity(policy).pipe(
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

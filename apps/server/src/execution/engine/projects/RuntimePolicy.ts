import { ModelSelection, OrchestrationV2AppThread, RuntimeMode } from "@exodus/contracts/execution";
import { ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderInstanceRegistry from "../../provider/registry/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@exodus/provider-core/server/ProviderAdapter";
import * as WorkspaceFolders from "../../../workspace/files/fs/WorkspaceFolders.ts";
import {
  DispatchExecutionSnapshot,
  readExecutionSnapshot,
} from "../../binding/executionSnapshots.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";

import {
  captureProjectScopeServices,
  projectEnumerationUnavailable,
  isolatedWorkerAttemptId,
  resolveBusinessScope,
} from "../../../workspace/project/store/WorkspaceRuntimePolicy.ts";

export {
  type BusinessProjectScopeInput,
  type ProjectScopeServices,
  captureProjectScopeServices,
  isolatedWorkerAttemptId,
  resolveBusinessProjectId,
  isProjectlessSession,
  isProjectlessCwd,
  filterProjectScoped,
  scopedThreadReader,
  whenProjectScoped,
} from "../../../workspace/project/store/WorkspaceRuntimePolicy.ts";

export const RuntimePolicyFailureReason = Schema.Literals([
  "missing_record",
  "storage",
  "enumeration",
  "snapshot_read",
]);
export type RuntimePolicyFailureReason = typeof RuntimePolicyFailureReason.Type;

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

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

type WorkspaceResolution = {
  readonly cwdSource: "worktreePath" | "projectRoot" | "override";
  readonly multiRootDegraded: boolean;
};

type ResolvedRuntimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy & {
  readonly workspaceResolution?: WorkspaceResolution;
};

export const resolveWorkspaceIdentity = Effect.fn("RuntimePolicyV2.resolveWorkspaceIdentity")(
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

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<ResolvedRuntimePolicy, RuntimePolicyResolveError>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "@exodus/server/execution/engine/projects/RuntimePolicy/RuntimePolicyV2",
) {}

export const layer: Layer.Layer<RuntimePolicyV2> = Layer.succeed(RuntimePolicyV2, {
  resolve: Effect.fn("RuntimePolicyV2.resolve")(function (input) {
    return Effect.succeed({
      runtimeMode: input.thread.runtimeMode,
      interactionMode: input.thread.interactionMode,
      cwd: input.thread.worktreePath,
    });
  }),
});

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

export function isolatedWorkerWorkspaceCwd(input: {
  readonly projectId: ProjectId;
  readonly threadWorktreePath: string | null;
  readonly admittedCwd: string | null;
}): string | null {
  if (input.threadWorktreePath !== null) return input.threadWorktreePath;
  if (isolatedWorkerAttemptId(input.projectId) === undefined) return null;
  const cwd = input.admittedCwd?.trim() ?? "";
  return cwd.length > 0 ? cwd : null;
}

type AdmittedIsolatedLookup =
  | { readonly _tag: "skip" }
  | { readonly _tag: "cwd"; readonly cwd: string }
  | { readonly _tag: "missing_id" }
  | { readonly _tag: "missing_row" }
  | { readonly _tag: "empty" }
  | { readonly _tag: "read_failed"; readonly cause: unknown };

const readAdmittedIsolatedCwd = Effect.fn("RuntimePolicyV2.readAdmittedIsolatedCwd")(function* (
  projectId: ProjectId,
): Effect.fn.Return<AdmittedIsolatedLookup> {
  if (isolatedWorkerAttemptId(projectId) === undefined) return { _tag: "skip" };
  const snapshotId = yield* DispatchExecutionSnapshot;
  if (snapshotId === undefined) return { _tag: "missing_id" };
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return { _tag: "read_failed", cause: "Sql client unavailable." };
  const snapshot = yield* readExecutionSnapshot({ snapshotId }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql.value),
    Effect.map((value) => ({ ok: true as const, value })),
    Effect.catch((cause) => Effect.succeed({ ok: false as const, cause })),
  );
  if (!snapshot.ok) return { _tag: "read_failed", cause: snapshot.cause };
  if (snapshot.value === undefined) return { _tag: "missing_row" };
  const cwd = snapshot.value.workspaceIdentity.cwd;
  return typeof cwd === "string" && cwd.trim().length > 0
    ? { _tag: "cwd", cwd: cwd.trim() }
    : { _tag: "empty" };
});

const resolveCwd = Effect.fn("RuntimePolicyV2.resolveCwd")(function* (
  projects: ProjectStore.ProjectStoreV2["Service"],
  input: Parameters<RuntimePolicyV2Shape["resolve"]>[0],
) {
  const providerInstanceId = input.modelSelection.instanceId;
  const admitted = yield* readAdmittedIsolatedCwd(input.thread.projectId);
  const isolatedCwd = isolatedWorkerWorkspaceCwd({
    projectId: input.thread.projectId,
    threadWorktreePath: input.thread.worktreePath,
    admittedCwd: admitted._tag === "cwd" ? admitted.cwd : null,
  });
  if (isolatedCwd !== null) return isolatedCwd;
  if (admitted._tag === "read_failed") {
    return yield* new RuntimePolicyResolveError({
      projectId: input.thread.projectId,
      providerInstanceId,
      reason: "snapshot_read",
      cause: admitted.cause,
    });
  }
  const { projectId } = input.thread;
  if (isolatedWorkerAttemptId(projectId) !== undefined) {
    const cause =
      admitted._tag === "missing_id"
        ? "Isolated worker snapshot was not admitted."
        : admitted._tag === "missing_row"
          ? "Isolated worker snapshot was not found."
          : "Isolated worker snapshot has no workspace.";
    return yield* new RuntimePolicyResolveError({
      projectId,
      providerInstanceId,
      reason: "missing_record",
      cause,
    });
  }
  const project = yield* projects.get(projectId).pipe(
    Effect.mapError(
      (cause) =>
        new RuntimePolicyResolveError({
          projectId,
          providerInstanceId,
          reason: "storage",
          cause,
        }),
    ),
  );
  if (Option.isNone(project)) {
    return yield* new RuntimePolicyResolveError({
      projectId,
      providerInstanceId,
      reason: "missing_record",
      cause: "Project not found.",
    });
  }
  return project.value.workspaceRoot;
});

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | WorkspaceFolders.WorkspaceFolders
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const scopeServices = yield* captureProjectScopeServices();
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const cwd = yield* resolveCwd(projects, input);
        const businessScope = yield* resolveBusinessScope(
          {
            threadId: input.thread.id,
            projectId: input.thread.projectId,
            cwd,
          },
          scopeServices,
        );
        if (businessScope === projectEnumerationUnavailable) {
          return yield* new RuntimePolicyResolveError({
            projectId: input.thread.projectId,
            providerInstanceId: input.modelSelection.instanceId,
            reason: "enumeration",
            cause: "Active project enumeration failed.",
          });
        }
        const projectless = businessScope === null;
        // The turn can still run in its own cwd, as a single-folder thread does.
        const workspace = projectless
          ? undefined
          : yield* workspaceFolders
              .forThread({
                projectId: input.thread.projectId,
                worktreePath: input.thread.worktreePath,
              })
              .pipe(
                Effect.catch((cause) =>
                  Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                    Effect.as(undefined),
                  ),
                ),
              );
        return {
          ...ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
            runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
            interactionMode: input.thread.interactionMode,
            cwd,
            ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
          }),
          workspaceResolution: {
            cwdSource:
              isolatedWorkerAttemptId(input.thread.projectId) !== undefined
                ? "override"
                : input.thread.worktreePath === null
                  ? "projectRoot"
                  : "worktreePath",
            multiRootDegraded: projectless ? false : workspace === undefined,
          },
        } satisfies ResolvedRuntimePolicy;
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) => ({
              ...ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
              ...(policy.workspaceResolution === undefined
                ? {}
                : {
                    workspaceResolution: {
                      ...policy.workspaceResolution,
                      cwdSource:
                        override.cwd === undefined
                          ? policy.workspaceResolution.cwdSource
                          : "override",
                    },
                  }),
            })),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}

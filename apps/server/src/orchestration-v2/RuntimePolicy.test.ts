import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
  WorkspaceFoldersError,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ExecutionSnapshot, ExecutionSnapshotId } from "@t3tools/contracts/exodus";
import {
  resolveExecutionWorkspace,
  validateExecutionStart,
} from "../exodus/runtime/executionStart.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("pi");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: ProviderDriverKind.make(instanceId),
    enabled: true,
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = Layer.mock(WorkspaceFolders.WorkspaceFolders)({
  forThread: (input) =>
    Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace),
});

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  layerWorkspaceFolders: Layer.Layer<WorkspaceFolders.WorkspaceFolders> = layerWorkspaceFoldersTest,
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(ServerSettings.layerTest({}, policy)),
    Layer.provide(layerWorkspaceFolders),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({
            projectId,
            title: "Project",
            workspaceRoot: "/project-root",
            defaultModelSelection: null,
            defaultThreadEnvMode: null,
            hasCustomTitle: false,
            autoPull: false,
            faviconPath: null,
            projectIcon: null,
            scripts: [],
            trackedFolders: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-06-21T00:00:00.000Z",
            updatedAt: "2026-06-21T00:00:00.000Z",
            deletedAt: null,
          }),
      }),
    ),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);
const layerTaskFolderPolicy = layerWithPolicy(
  undefined,
  WorkspaceFolders.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerTaskFolderStore,
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () =>
            Effect.succeedSome({
              projectId,
              workspaceRoot: "/project-root",
              trackedFolders: [{ name: "api", path: "/tracked/api" }],
            } as never),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
).pipe(Layer.provideMerge(layerTaskFolderStore));

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("asks for Antigravity command approval when a stored Auto thread falls back", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: null, runtimeMode }),
          modelSelection: { instanceId: antigravityInstanceId, model: "test-model" },
        });
      const auto = yield* resolve("auto");
      assert.equal(auto.runtimeMode, "approval-required");
      assert.equal((yield* resolve("auto-accept-edits")).runtimeMode, "auto-accept-edits");
      assert.equal((yield* resolve("full-access")).runtimeMode, "full-access");
    }),
  );

  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );

  it.effect("carries tracked folders only for a thread in the project's own checkout", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (worktreePath: string | null) =>
        policy.resolve({ thread: makeThread({ now, worktreePath }), modelSelection });

      const project = yield* resolve(null);
      assert.deepEqual(project.workspace, trackedWorkspace);
      assert.deepEqual(project.workspaceResolution, {
        cwdSource: "projectRoot",
        multiRootDegraded: false,
      });
      const worktree = yield* resolve("/work");
      assert.notProperty(worktree, "workspace");
      assert.deepEqual(worktree.workspaceResolution, {
        cwdSource: "worktreePath",
        multiRootDegraded: false,
      });
    }),
  );
});

const layerPiRegistry = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
});

const frozenSnapshot = Schema.decodeSync(ExecutionSnapshot)({
  snapshotId: "accepted",
  bindingId: "binding",
  bindingGeneration: 1,
  conversationId: "main",
  projectId,
  t3ThreadId: "thread:runtime-policy",
  workspaceIdentity: {
    cwd: "/frozen",
    cwdSource: "worktreePath",
    trackedRoots: [],
    extraRoots: [],
  },
  modelSelection: { instanceId: providerInstanceId, model: "local/accepted", effort: "high" },
  allowedToolIds: [],
  toolPolicyRevision: 1,
  allowedSkillIds: [],
  personaVersionRefs: {
    publicBaselineVersion: null,
    aboutMeVersion: null,
    selfAgreementVersion: null,
    selfHabitsVersion: null,
  },
  createdAt: "2026-06-21T00:00:00.000Z",
});

it.layer(Layer.mergeAll(layerTest, layerPiRegistry, NodeServices.layer))(
  "frozen execution at runtime resolution",
  (it) => {
    it.effect("uses the frozen model and rejects a retargeted worktree symlink", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const original = yield* fs.makeTempDirectoryScoped();
        const other = yield* fs.makeTempDirectoryScoped();
        const worktreePath = path.join(other, "worktree-link");
        yield* fs.symlink(original, worktreePath);
        const thread = makeThread({ now: yield* DateTime.now, worktreePath });
        const selection = { ...frozenSnapshot.modelSelection, effort: "off" as const };
        const accepted = yield* resolveExecutionWorkspace(
          { ...frozenSnapshot, modelSelection: selection },
          thread,
        );
        assert.equal(accepted.workspaceIdentity.cwd, yield* fs.realPath(original));
        assert.deepEqual(accepted.modelSelection, {
          instanceId: providerInstanceId,
          model: "local/accepted",
          options: [{ id: "thinking", value: "off" }],
        });
        const snapshot = {
          ...frozenSnapshot,
          modelSelection: selection,
          workspaceIdentity: accepted.workspaceIdentity,
        };
        assert.deepEqual(yield* validateExecutionStart(snapshot, thread), accepted);
        yield* fs.remove(worktreePath);
        yield* fs.symlink(other, worktreePath);
        const refused = yield* Effect.flip(validateExecutionStart(snapshot, thread));
        assert.include(refused, { _tag: "StartValidationFailure", reason: "workspace_mismatch" });
      }),
    );

    it.effect("refuses another project's thread before using its workspace", () =>
      Effect.gen(function* () {
        const thread = {
          ...makeThread({ now: yield* DateTime.now, worktreePath: "/work" }),
          projectId: ProjectId.make("other-project"),
        };
        const refused = yield* Effect.flip(validateExecutionStart(frozenSnapshot, thread));
        assert.include(refused, { _tag: "StartValidationFailure", reason: "thread_mismatch" });
        const promoted = yield* Effect.flip(
          validateExecutionStart({ ...frozenSnapshot, projectId: null }, thread, () =>
            Effect.succeed(false),
          ),
        );
        assert.include(promoted, { _tag: "StartValidationFailure", reason: "thread_mismatch" });
      }),
    );
  },
);

const layerFolderFailure = layerWithPolicy(
  undefined,
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({
    forThread: () =>
      Effect.fail(new WorkspaceFoldersError({ operation: "list", detail: "Lookup failed" })),
  }),
);
it.layer(Layer.mergeAll(layerFolderFailure, layerPiRegistry, NodeServices.layer))(
  "frozen execution under workspace fallback",
  (it) => {
    it.effect("reports a failed multi-root query even when the single-directory cwd matches", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const worktreePath = yield* fs.makeTempDirectoryScoped();
        const thread = makeThread({ now: yield* DateTime.now, worktreePath });
        const runtime = yield* RuntimePolicy.RuntimePolicyV2;
        const fallback = yield* runtime.resolve({ thread, modelSelection });
        assert.equal(fallback.cwd, worktreePath);
        assert.isTrue(fallback.workspaceResolution?.multiRootDegraded);
        const snapshot = {
          ...frozenSnapshot,
          snapshotId: ExecutionSnapshotId.make("multi-root"),
          workspaceIdentity: {
            ...frozenSnapshot.workspaceIdentity,
            cwd: yield* fs.realPath(worktreePath),
            trackedRoots: ["/frozen/extra"],
          },
        };
        const refused = yield* Effect.flip(validateExecutionStart(snapshot, thread));
        assert.include(refused, { _tag: "StartValidationFailure", reason: "multi_root_degraded" });
      }),
    );
  },
);

it.layer(layerTaskFolderPolicy)("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});

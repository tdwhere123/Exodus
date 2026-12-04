import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ExecutionSnapshot,
  ExecutionSnapshotId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type RuntimeMode,
} from "@exodus/contracts/execution";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  BindingId,
} from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import { WorkspaceFoldersError } from "@exodus/contracts/workspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { seedMainBot } from "../../../access/session/Authorization.testkit.ts";
import { DispatchExecutionSnapshot } from "../../../../src/execution/binding/executionSnapshots.ts";
import {
  resolveExecutionWorkspace,
  validateExecutionStart,
} from "../../../../src/execution/binding/executionStart.ts";
import { dispatchFailureAction } from "../../../../src/work/attempt/workReconciler.ts";
import type { ProviderInstance } from "@exodus/provider-core/server/driver";
import * as ProviderInstanceRegistry from "../../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import * as RuntimePolicy from "../../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as WorkspaceFolders from "../../../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as TaskFolderStore from "../../../../src/workspace/files/fs/TaskFolderStore.ts";
import * as SqlitePersistence from "../../../../src/platform/sqlite/Sqlite.ts";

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

const layerRuntimePolicy = (
  layerWorkspaceFolders: Layer.Layer<WorkspaceFolders.WorkspaceFolders> = layerWorkspaceFoldersTest,
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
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

const layerTest = layerRuntimePolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);
const layerTaskFolderPolicy = layerRuntimePolicy(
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

const decodeExecutionSnapshot = Schema.decodeSync(ExecutionSnapshot);
const frozenSnapshot = decodeExecutionSnapshot({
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

it("uses the admitted isolated workspace when the worker thread has no worktree", () => {
  const projectId = ProjectId.make("exodus-isolated-worker:attempt");
  assert.equal(
    RuntimePolicy.isolatedWorkerWorkspaceCwd({
      projectId,
      threadWorktreePath: null,
      admittedCwd: "/tmp/exodus-isolated-workers/attempt",
    }),
    "/tmp/exodus-isolated-workers/attempt",
  );
  assert.equal(
    RuntimePolicy.isolatedWorkerWorkspaceCwd({
      projectId,
      threadWorktreePath: "/already/set",
      admittedCwd: "/tmp/exodus-isolated-workers/attempt",
    }),
    "/already/set",
  );
  assert.isNull(
    RuntimePolicy.isolatedWorkerWorkspaceCwd({
      projectId,
      threadWorktreePath: null,
      admittedCwd: "  ",
    }),
  );
  assert.isNull(
    RuntimePolicy.isolatedWorkerWorkspaceCwd({
      projectId: ProjectId.make("project-1"),
      threadWorktreePath: null,
      admittedCwd: "/tmp/exodus-isolated-workers/attempt",
    }),
  );
});

const layerFolderFailure = layerRuntimePolicy(
  Layer.mock(WorkspaceFolders.WorkspaceFolders)({
    forThread: () =>
      Effect.fail(new WorkspaceFoldersError({ operation: "list", detail: "Lookup failed" })),
  }),
);
it.layer(Layer.mergeAll(layerFolderFailure, layerPiRegistry, NodeServices.layer))(
  "frozen execution under workspace fallback",
  (it) => {
    it.effect(
      "starts a projectless worker only in the isolated workspace for its own attempt",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
          const thread = {
            ...makeThread({ now: yield* DateTime.now, worktreePath: cwd }),
            projectId: ProjectId.make("exodus-isolated-worker:attempt"),
          };
          const snapshot = {
            ...frozenSnapshot,
            bindingId: BindingId.make("worker-attempt"),
            projectId: null,
            workspaceIdentity: {
              cwdSource: "override" as const,
              cwd,
              trackedRoots: [],
              extraRoots: [],
            },
          };
          const scratchProbe = () => Effect.die("Isolated workers have no scratch project");
          const started = yield* validateExecutionStart(snapshot, thread, scratchProbe);
          assert.deepEqual(started.workspaceIdentity, snapshot.workspaceIdentity);
          const other = { ...thread, projectId: ProjectId.make("exodus-isolated-worker:other") };
          assert.equal(
            (yield* Effect.flip(validateExecutionStart(snapshot, other, scratchProbe))).reason,
            "thread_mismatch",
          );
          const missingCwd = { ...thread, worktreePath: null };
          assert.equal(
            (yield* Effect.flip(validateExecutionStart(snapshot, missingCwd, scratchProbe))).reason,
            "workspace_unavailable",
          );
        }),
    );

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

it.effect(
  "resolves managed scratch and projectless execution bindings to null while preserving scratch cwd",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const sql = yield* SqlClient.SqlClient;
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const scratchRoot = path.resolve(config.baseDir, "scratch");
      const scratchChatDir = path.join(scratchRoot, "chat-session");
      const promotedDir = path.join(scratchRoot, "promoted-project");
      yield* fs.makeDirectory(scratchChatDir, { recursive: true });
      yield* fs.makeDirectory(promotedDir, { recursive: true });

      const scratchProjectId = ProjectId.make("project:managed-scratch");
      const promotedProjectId = ProjectId.make("project:promoted");
      yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, has_custom_title, auto_pull,
        scripts_json, tracked_folders_json, created_at, updated_at
      ) VALUES (
        ${scratchProjectId}, 'Scratch', ${scratchRoot}, 0, 0,
        '[]', '[]', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
      ), (
        ${promotedProjectId}, 'Promoted', ${promotedDir}, 0, 0,
        '[]', '[]', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'
      )
    `;

      const now = yield* DateTime.now;
      const scratchThread: OrchestrationV2AppThread = {
        ...makeThread({ now, worktreePath: null }),
        projectId: scratchProjectId,
      };
      const resolved = yield* policy.resolve({ thread: scratchThread, modelSelection });
      assert.strictEqual(resolved.cwd, scratchRoot);
      assert.isUndefined(resolved.workspace);
      assert.isFalse(resolved.workspaceResolution?.multiRootDegraded);

      assert.isNull(
        yield* RuntimePolicy.resolveBusinessProjectId({
          threadId: scratchThread.id,
          projectId: scratchProjectId,
        }),
      );
      assert.isTrue(yield* RuntimePolicy.isProjectlessCwd(scratchRoot));
      assert.isTrue(yield* RuntimePolicy.isProjectlessCwd(scratchChatDir));
      assert.isFalse(yield* RuntimePolicy.isProjectlessCwd(promotedDir));

      yield* seedMainBot();
      const mainThread = ThreadId.make("thread:main-bot-runtime-test");
      const boundThread: OrchestrationV2AppThread = {
        ...scratchThread,
        id: mainThread,
      };
      const rows = yield* sql<{ readonly threadId: string }>`
      SELECT thread_id AS threadId FROM exodus_execution_bindings LIMIT 1
    `;
      const seededThreadId = ThreadId.make(rows[0]!.threadId);
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE thread_id = ${seededThreadId}`;
      assert.isNull(
        yield* RuntimePolicy.resolveBusinessProjectId({
          threadId: seededThreadId,
          projectId: promotedProjectId,
        }),
      );
      assert.strictEqual(
        yield* RuntimePolicy.resolveBusinessProjectId({
          threadId: boundThread.id,
          projectId: promotedProjectId,
          cwd: promotedDir,
        }),
        promotedProjectId,
      );
      yield* sql`ALTER TABLE projection_projects RENAME TO unavailable_projects`;
      assert.isUndefined(
        yield* RuntimePolicy.resolveBusinessProjectId({
          cwd: promotedDir,
          projectId: promotedProjectId,
        }),
      );
      assert.deepEqual(
        yield* RuntimePolicy.filterProjectScoped([promotedDir], (cwd) => ({ cwd })),
        [],
      );
      const refused = yield* Effect.flip(
        policy.resolve({
          thread: { ...boundThread, worktreePath: promotedDir },
          modelSelection,
        }),
      );
      assert.equal(refused._tag, "RuntimePolicyResolveError");
      assert.equal(refused.reason, "enumeration");
      assert.equal(dispatchFailureAction(refused, true).action, "retry");
      yield* sql`ALTER TABLE unavailable_projects RENAME TO projection_projects`;
      const recovered = yield* policy.resolve({
        thread: { ...boundThread, worktreePath: promotedDir },
        modelSelection,
      });
      assert.equal(recovered.cwd, yield* fs.realPath(promotedDir));

      const isolatedDir = yield* fs.makeTempDirectoryScoped();
      const isolatedCwd = yield* fs.realPath(isolatedDir);
      const [binding] = yield* sql<{
        readonly bindingId: string;
        readonly conversationId: string;
      }>`
        SELECT binding_id AS bindingId, conversation_id AS conversationId
        FROM exodus_execution_bindings LIMIT 1
      `;
      const snapshot = decodeExecutionSnapshot({
        ...frozenSnapshot,
        snapshotId: "snapshot-isolated",
        bindingId: binding!.bindingId,
        bindingGeneration: 1,
        conversationId: binding!.conversationId,
        projectId: null,
        t3ThreadId: "thread:isolated-worker",
        workspaceIdentity: {
          cwd: isolatedCwd,
          cwdSource: "override",
          trackedRoots: [],
          extraRoots: [],
        },
      });
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
        VALUES (${snapshot.snapshotId}, ${JSON.stringify(snapshot)})
      `;
      const admitted = yield* policy
        .resolve({
          thread: {
            ...makeThread({ now, worktreePath: null }),
            id: ThreadId.make("thread:isolated-worker"),
            projectId: ProjectId.make("exodus-isolated-worker:attempt-1"),
          },
          modelSelection,
        })
        .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshot.snapshotId));
      assert.equal(admitted.cwd, isolatedCwd);
      assert.equal(admitted.workspaceResolution?.cwdSource, "override");
      yield* sql`ALTER TABLE exodus_execution_snapshots RENAME TO unavailable_snapshots`;
      const keptWorktree = yield* policy
        .resolve({
          thread: {
            ...makeThread({ now, worktreePath: isolatedCwd }),
            id: ThreadId.make("thread:isolated-worker"),
            projectId: ProjectId.make("exodus-isolated-worker:attempt-1"),
          },
          modelSelection,
        })
        .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshot.snapshotId));
      assert.equal(keptWorktree.cwd, isolatedCwd);
      const snapshotRead = yield* Effect.flip(
        policy
          .resolve({
            thread: {
              ...makeThread({ now, worktreePath: null }),
              id: ThreadId.make("thread:isolated-worker"),
              projectId: ProjectId.make("exodus-isolated-worker:attempt-1"),
            },
            modelSelection,
          })
          .pipe(Effect.provideService(DispatchExecutionSnapshot, snapshot.snapshotId)),
      );
      assert.equal(snapshotRead.reason, "snapshot_read");
      assert.equal(dispatchFailureAction(snapshotRead, true).action, "retry");
      assert.notEqual(String(snapshotRead.cause).includes("Missing isolated worker cwd."), true);
      yield* sql`ALTER TABLE unavailable_snapshots RENAME TO exodus_execution_snapshots`;
      const missingRow = yield* Effect.flip(
        policy
          .resolve({
            thread: {
              ...makeThread({ now, worktreePath: null }),
              id: ThreadId.make("thread:isolated-worker"),
              projectId: ProjectId.make("exodus-isolated-worker:attempt-1"),
            },
            modelSelection,
          })
          .pipe(
            Effect.provideService(
              DispatchExecutionSnapshot,
              ExecutionSnapshotId.make("snapshot-absent"),
            ),
          ),
      );
      assert.equal(missingRow.reason, "missing_record");
      assert.equal(String(missingRow.cause).includes("not found"), true);
      const missingRecord = yield* Effect.flip(
        policy.resolve({
          thread: {
            ...makeThread({ now, worktreePath: null }),
            id: ThreadId.make("thread:isolated-worker"),
            projectId: ProjectId.make("exodus-isolated-worker:attempt-1"),
          },
          modelSelection,
        }),
      );
      assert.equal(missingRecord.reason, "missing_record");
      assert.equal(String(missingRecord.cause).includes("not admitted"), true);
      assert.notEqual(String(missingRecord.cause), String(missingRow.cause));
      assert.equal(dispatchFailureAction(missingRecord, true).action, "fail");
      assert.equal(dispatchFailureAction(missingRow, true).action, "fail");
      assert.equal(
        dispatchFailureAction(
          { reason: "missing_record", cause: "Missing isolated worker cwd." },
          true,
        ).action,
        "retry",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        RuntimePolicy.layerFromProjectStore.pipe(
          Layer.provide(
            Layer.mock(WorkspaceFolders.WorkspaceFolders)({
              forThread: () =>
                Effect.die("workspaceFolders.forThread must not run for scratch threads"),
            }),
          ),
          Layer.provide(
            Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
              getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
              listInstances: Effect.succeed([]),
              listUnavailable: Effect.succeed([]),
              streamChanges: Stream.empty,
              subscribeChanges: Effect.never,
            }),
          ),
          Layer.provideMerge(ProjectStore.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-runtime-policy-scratch-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
);

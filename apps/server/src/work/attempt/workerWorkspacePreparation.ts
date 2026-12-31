// @effect-diagnostics-next-line nodeBuiltinImport:off -- FileSystem.remove cannot release an empty directory without recursive deletion.
import * as NodeFSP from "node:fs/promises";
import {
  ProjectId,
  ThreadId,
  type Bot,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import type { BotModelReadiness } from "@exodus/contracts/bot";
import type { ServerProvider } from "@exodus/contracts/host";
import { ExplicitPiModelSelection } from "@exodus/contracts/execution";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import type { workerSnapshotId } from "../../execution/binding/DispatchEffect.ts";
import {
  executionDispatchSelection,
  resolveExecutionWorkspace,
} from "../../execution/binding/executionStart.ts";
import type { ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";
import { discoverExecutionSkills } from "../../execution/binding/skillResolution.ts";

export interface BotModelEvaluator {
  readonly evaluateBotModelReadiness: (
    bot: Pick<Bot, "botId" | "defaultModel">,
    providers: ReadonlyArray<ServerProvider>,
    cwd?: string | null,
    defaultEffort?: "medium" | "off",
  ) => BotModelReadiness;
}

const invalidated = { _tag: "target_invalidated" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;
const decodeModel = Schema.decodeUnknownEffect(ExplicitPiModelSelection);

const resolveReadyModelSelection = Effect.fn("WorkerAdmission.resolveModel")(function* (
  bot: Pick<Bot, "botId" | "defaultModel">,
  payloadModelSelection: StartWorkerPayload["modelSelection"],
  cwd: string,
  botEvaluator: BotModelEvaluator,
) {
  const providers = yield* ProviderRegistry;
  const providerInstances = yield* ProviderInstanceRegistry;
  const readiness = botEvaluator.evaluateBotModelReadiness(
    { ...bot, defaultModel: payloadModelSelection ?? bot.defaultModel },
    yield* providers.getProviders,
    cwd,
    "off",
  );
  if (readiness.status !== "ready") return yield* Effect.fail(unavailable);
  // Concrete model choices are identities, not fuzzy names to reinterpret after catalog changes.
  if (
    payloadModelSelection?.model.includes("/") &&
    readiness.model?.model !== payloadModelSelection.model
  )
    return yield* Effect.fail(unavailable);
  const modelSelection = yield* decodeModel(readiness.model).pipe(
    Effect.mapError(() => unavailable),
  );
  const instance = yield* providerInstances.getInstance(modelSelection.instanceId);
  return { modelSelection, instance };
});

export const prepareIsolatedWorkerWorkspace = Effect.fn("WorkerAdmission.prepareIsolatedWorkspace")(
  function* (
    attemptId: WorkAttemptId,
    bot: Pick<Bot, "botId" | "defaultModel">,
    payloadModelSelection: StartWorkerPayload["modelSelection"],
    botEvaluator: BotModelEvaluator,
  ) {
    const configOpt = yield* Effect.serviceOption(ServerConfig);
    const pathOpt = yield* Effect.serviceOption(Path.Path);
    const fsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
    const baseStateDir = Option.isSome(configOpt) ? configOpt.value.stateDir : "/tmp";
    const rawIsolatedCwd = Option.isSome(pathOpt)
      ? pathOpt.value.join(baseStateDir, "exodus-isolated-workers", attemptId)
      : `${baseStateDir}/exodus-isolated-workers/${attemptId}`;
    const cwd = Option.isSome(fsOpt)
      ? yield* Effect.gen(function* () {
          const fs = fsOpt.value;
          const sql = yield* SqlClient.SqlClient;
          yield* fs.makeDirectory(`${baseStateDir}/exodus-isolated-workers`, { recursive: true });
          yield* Effect.acquireRelease(
            fs.makeDirectory(rawIsolatedCwd).pipe(Effect.andThen(fs.lstat(rawIsolatedCwd))),
            (owned) =>
              Effect.gen(function* () {
                // Admission may have committed even when its response failed. Only a successful
                // database read proving absence permits release after the transaction has ended.
                const [attempt] = yield* sql`
                  SELECT 1 FROM exodus_work_attempts WHERE attempt_id = ${attemptId}
                `;
                if (attempt !== undefined || owned.type !== "Directory" || Option.isNone(owned.ino))
                  return;
                const current = yield* fs.lstat(rawIsolatedCwd);
                if (
                  current.type !== "Directory" ||
                  current.dev !== owned.dev ||
                  Option.isNone(current.ino) ||
                  current.ino.value !== owned.ino.value
                )
                  return;
                // FileSystem.remove uses node rm, which rejects directories without recursion.
                // rmdir only releases an empty directory and never removes files or symlinks.
                yield* Effect.tryPromise({
                  try: () => NodeFSP.rmdir(rawIsolatedCwd),
                  catch: () => unavailable,
                });
              }).pipe(Effect.ignore),
          );
          return yield* fs.realPath(rawIsolatedCwd);
        }).pipe(Effect.mapError(() => unavailable))
      : rawIsolatedCwd;
    const { modelSelection, instance } = yield* resolveReadyModelSelection(
      bot,
      payloadModelSelection,
      cwd,
      botEvaluator,
    );
    if (instance?.driverKind !== "pi" || !instance.enabled) return yield* Effect.fail(unavailable);
    return {
      nativeProjectId: ProjectId.make(`exodus-isolated-worker:${attemptId}`),
      cwd,
      projectRoot: null as string | null,
      modelSelection,
      model: executionDispatchSelection(modelSelection),
      workspaceIdentity: {
        cwdSource: "override" as const,
        cwd,
        trackedRoots: [],
        extraRoots: [],
      } satisfies ExecutionSnapshotAdmission["workspaceIdentity"],
      discovered: [] as Effect.Success<ReturnType<typeof discoverExecutionSkills>>,
    };
  },
);

export const requireActiveNonScratchProject = Effect.fn("WorkerAdmission.requireProject")(
  function* (projectId: ProjectId) {
    const projects = yield* ProjectStoreV2;
    const project = yield* projects.get(projectId).pipe(Effect.mapError(() => unavailable));
    if (Option.isNone(project) || project.value.archivedAt !== null)
      return yield* Effect.fail(invalidated);
    return project.value;
  },
);

export const prepareProjectWorkerWorkspace = Effect.fn("WorkerAdmission.prepareProjectWorkspace")(
  function* (input: {
    readonly projectId: ProjectId;
    readonly snapshotId: ReturnType<typeof workerSnapshotId>;
    readonly childThreadId: ThreadId;
    readonly title: string;
    readonly bot: Pick<Bot, "botId" | "defaultModel">;
    readonly payloadModelSelection: StartWorkerPayload["modelSelection"];
    readonly now: Effect.Success<typeof DateTime.now>;
    readonly botEvaluator: BotModelEvaluator;
  }) {
    const project = yield* requireActiveNonScratchProject(input.projectId);
    const { modelSelection, instance } = yield* resolveReadyModelSelection(
      input.bot,
      input.payloadModelSelection,
      project.workspaceRoot,
      input.botEvaluator,
    );
    const model = executionDispatchSelection(modelSelection);
    const workspace = yield* resolveExecutionWorkspace(
      {
        snapshotId: input.snapshotId,
        t3ThreadId: input.childThreadId,
        projectId: input.projectId,
        modelSelection,
      },
      {
        id: input.childThreadId,
        projectId: input.projectId,
        title: input.title,
        providerInstanceId: model.instanceId,
        modelSelection: model,
        createdBy: "agent",
        creationSource: "mcp",
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: input.childThreadId,
        },
        forkedFrom: null,
        createdAt: input.now,
        updatedAt: input.now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    ).pipe(Effect.mapError(() => unavailable));
    const cwd = workspace.workspaceIdentity.cwd;
    return {
      nativeProjectId: input.projectId,
      cwd,
      projectRoot: project.workspaceRoot as string | null,
      modelSelection,
      model,
      workspaceIdentity: workspace.workspaceIdentity,
      discovered: yield* discoverExecutionSkills(instance, input.projectId, cwd).pipe(
        Effect.mapError(() => unavailable),
      ),
    };
  },
);

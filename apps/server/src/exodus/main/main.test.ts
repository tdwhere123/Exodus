import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  PI_DRIVER_KIND,
  ProjectId,
  ProviderInstanceId,
  RunAttemptId,
  RunId,
  type ServerProvider,
} from "@exodus/contracts";
import { MainSendCommand, RequestId, SkillId } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../config.ts";
import * as RuntimePolicy from "../../orchestration-v2/projects/RuntimePolicy.ts";
import * as ThreadManagement from "../../orchestration-v2/threads/ThreadManagementService.ts";
import * as EventStore from "../../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { admissionLayer } from "../admission/Admission.testkit.ts";
import { layerCommandHandlers, makeCommandDispatch } from "../admission/CommandDispatch.ts";
import * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import * as BotService from "../bots/BotService.ts";
import * as PersonaDocuments from "../persona/PersonaDocuments.ts";
import { layer as runtimeAdapterLayer } from "../runtime/ExodusRuntimeAdapter.ts";
import { readExecutionSnapshot } from "../runtime/executionSnapshots.ts";
import {
  type CatalogSkill,
  catalogSkillsFromDiscovered,
  ExecutionSkillCatalog,
  mergeDiscoveredWithCatalog,
} from "../runtime/skillResolution.ts";
import { layer as mainServiceLayer, MainService } from "./MainService.ts";
import { readCurrentMainBindingInTx } from "./mainStore.ts";

const piInstance = ProviderInstanceId.make("pi-unit");
const nowIso = "2026-06-21T00:00:00.000Z";

const makeReadyProvider = (skills: ServerProvider["skills"] = []): ServerProvider => ({
  instanceId: piInstance,
  driver: PI_DRIVER_KIND,
  enabled: true,
  installed: true,
  version: "1.6.0",
  status: "ready",
  auth: { status: "authenticated", type: "pi" },
  checkedAt: nowIso,
  models: [
    { slug: "default", name: "Default", isCustom: false, capabilities: null },
    { slug: "local/model-a", name: "Model A", isCustom: false, capabilities: null },
    { slug: "local/model-b", name: "Model B", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills,
});

const makeUnitLayer = (options: {
  readonly cwd: string;
  readonly dbPath: string;
  readonly stateDir: string;
  readonly scratchDir: string;
  readonly scratchProjectId: ProjectId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly dispatchedCommands: Array<Record<string, unknown>>;
  readonly threadProjection: () => unknown;
  readonly catalog?: ReadonlyArray<CatalogSkill>;
}) => {
  const dbLayer = SqlitePersistence.layerFromPath(options.dbPath);
  const configLayer = ServerConfig.layerTest(options.cwd, options.stateDir);
  const baseDeps = configLayer.pipe(Layer.provideMerge(Layer.merge(dbLayer, NodeServices.layer)));
  const docsLayer = PersonaDocuments.layer.pipe(Layer.provideMerge(baseDeps));
  const managedFoldersLayer = Layer.mock(ManagedProjectFolders)({
    scratchRoot: Effect.succeedSome(options.scratchDir),
    ensureScratchProject: Effect.succeed({ projectId: options.scratchProjectId }),
    isScratchProject: (candidate) => Effect.succeed(candidate === options.scratchProjectId),
    folderForThread: ({ threadId }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const target = `${options.scratchDir}/${threadId}`;
        yield* fs.makeDirectory(target, { recursive: true });
        return target;
      }).pipe(Effect.provide(NodeServices.layer), Effect.asSome, Effect.orDie),
    namedProjectsRoot: options.scratchDir,
  });
  const authLayer = SourceAuthorization.layer.pipe(
    Layer.provide(managedFoldersLayer),
    Layer.provide(dbLayer),
  );
  const admitLayer = Layer.mergeAll(
    admissionLayer,
    EventStore.layer,
    layerCommandHandlers.pipe(Layer.provide(docsLayer)),
  ).pipe(Layer.provideMerge(Layer.merge(docsLayer, dbLayer)));
  const threadMgmtLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadProjection: () => {
      const projection = options.threadProjection();
      return projection === undefined
        ? Effect.fail({ _tag: "ThreadManagementThreadNotFoundError" } as never)
        : Effect.succeed(projection as never);
    },
    dispatch: (command) => {
      options.dispatchedCommands.push(command as unknown as Record<string, unknown>);
      return Effect.succeed({ eventSequence: 1 } as never);
    },
  });
  const providerInstancesLayer = Layer.mock(ProviderInstanceRegistry)({
    getInstance: (id) =>
      Effect.succeed(
        id === piInstance
          ? ({
              instanceId: piInstance,
              driverKind: PI_DRIVER_KIND,
              enabled: true,
              snapshot: {
                getSnapshot: Effect.succeed(options.providers[0] ?? makeReadyProvider()),
              },
            } as never)
          : undefined,
      ),
  });
  const runtimePolicyLayer = Layer.succeed(RuntimePolicy.RuntimePolicyV2, {
    resolve: ({
      thread,
    }: {
      readonly thread: { readonly runtimeMode: unknown; readonly worktreePath: string | null };
    }) =>
      Effect.succeed({
        runtimeMode: thread.runtimeMode,
        cwd: thread.worktreePath,
        workspaceResolution: {
          cwdSource: "worktreePath",
          multiRootDegraded: false,
        },
        workspace: {
          folders: [],
          extraRoots: [],
        },
      } as never),
  } as never);

  const shared = Layer.mergeAll(
    admitLayer,
    docsLayer,
    authLayer,
    baseDeps,
    Layer.mock(ProviderRegistry)({ getProviders: Effect.succeed(options.providers) }),
    providerInstancesLayer,
    runtimePolicyLayer,
    managedFoldersLayer,
    threadMgmtLayer,
    Layer.succeed(ExecutionSkillCatalog, options.catalog ?? []),
  );
  const adapterLayer = runtimeAdapterLayer.pipe(Layer.provideMerge(shared));
  return Layer.mergeAll(BotService.layer, mainServiceLayer).pipe(Layer.provideMerge(adapterLayer));
};

describe("main runtime unit and control contracts", () => {
  it("converts discovered skills preserving Pi collision order and custom catalog entries", () => {
    const projectA = ProjectId.make("proj-a");
    const discovered = [
      {
        name: "deploy",
        scope: "pi_global" as const,
        projectId: null,
        path: "/skills/global/deploy.md",
      },
      {
        name: "deploy",
        scope: "project" as const,
        projectId: projectA,
        path: "/skills/proj/deploy.md",
      },
      {
        name: "lint",
        scope: "pi_global" as const,
        projectId: null,
        path: "/skills/global/lint.md",
      },
    ];
    const catalog = catalogSkillsFromDiscovered(discovered, projectA);
    expect(catalog.map((s) => ({ name: s.name, path: s.path }))).toEqual([
      { name: "deploy", path: "/skills/proj/deploy.md" },
      { name: "lint", path: "/skills/global/lint.md" },
    ]);
    const extraCatalog = [
      ...catalog,
      {
        id: SkillId.make("catalog-only"),
        name: "audit",
        path: "/skills/global/audit.md",
        projectId: null,
        enabled: true,
      },
    ];
    const merged = mergeDiscoveredWithCatalog(discovered, extraCatalog);
    expect(merged.map((entry) => entry.name)).toEqual(["deploy", "deploy", "lint", "audit"]);
  });

  it.effect(
    "handles lazy scratch binding, idempotent replay, request conflict, heldQueueDisposition, steer, queue mutations, and model updates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped();
        const scratchDir = path.join(tempDir, "scratch");
        const stateDir = path.join(tempDir, "state");
        yield* fs.makeDirectory(scratchDir, { recursive: true });
        yield* fs.makeDirectory(stateDir, { recursive: true });
        const scratchProjectId = ProjectId.make("internal-scratch-id");
        const dispatchedCommands: Array<Record<string, unknown>> = [];
        let liveThreadProjection: Record<string, unknown> | undefined;

        const layer = makeUnitLayer({
          cwd: tempDir,
          dbPath: path.join(stateDir, "exodus.sqlite"),
          stateDir,
          scratchDir,
          scratchProjectId,
          providers: [makeReadyProvider()],
          dispatchedCommands,
          threadProjection: () => liveThreadProjection,
        });

        yield* Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const sql = yield* SqlClient.SqlClient;
          const dispatch = yield* makeCommandDispatch();

          const { bot, mainConversation } = yield* bots.createBot({
            name: "MainUnitBot",
            identityColor: "sage",
            defaultModel: { instanceId: piInstance, model: "local/model-a", effort: "off" },
          });
          expect((yield* main.getState(bot.botId))?.binding).toBeNull();

          const req1 = RequestId.make("req-send-1");
          const first = yield* main.send({
            requestId: req1,
            botId: bot.botId,
            text: "First prompt",
          });
          expect(first.result.bindingCreated).toBe(true);
          expect(first.result.projectId).toBeNull();
          expect(first.result.steeredTargetRunId).toBeNull();

          const replay = yield* main.send({
            requestId: req1,
            botId: bot.botId,
            text: "First prompt",
          });
          expect(replay.receipt.receiptId).toBe(first.receipt.receiptId);
          expect(replay.result).toEqual(first.result);

          const conflict = yield* Effect.flip(
            main.send({
              requestId: req1,
              botId: bot.botId,
              text: "Mutated prompt",
            }),
          );
          expect(conflict.commandError).toEqual({ _tag: "request_conflict", requestId: req1 });

          const bindingRow = yield* readCurrentMainBindingInTx(
            mainConversation.conversationId,
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
          expect(bindingRow?.projectId).toBeNull();

          const state = yield* main.getState(bot.botId);
          expect(state?.binding?.projectId).toBeNull();
          expect(state?.binding?.bindingId).toBe(first.result.bindingId);

          const activeRunId = RunId.make("run-active-1");
          const queuedRunId = RunId.make("run-queued-2");
          const activeAttemptId = RunAttemptId.make("attempt-1");
          liveThreadProjection = {
            thread: {
              id: first.result.threadId,
              projectId: scratchProjectId,
              worktreePath: bindingRow!.cwd,
              runtimeMode: "full-access",
              queuePause: { version: 1, hold: { reason: "user_stop", stoppedAt: nowIso } },
            },
            runs: [
              { id: activeRunId, status: "running", ordinal: 1, activeAttemptId, queueRevision: 0 },
              {
                id: queuedRunId,
                status: "queued",
                ordinal: 2,
                activeAttemptId: null,
                queueRevision: 0,
              },
            ],
            attempts: [{ id: activeAttemptId, runId: activeRunId, attemptOrdinal: 1 }],
          };

          const missingDisposition = yield* Effect.flip(
            main.send({ botId: bot.botId, text: "While held" }),
          );
          expect(missingDisposition.reason).toBe("held_queue_disposition_required");

          const withDisposition = yield* main.send({
            botId: bot.botId,
            text: "Resume then send",
            heldQueueDisposition: "resume_then_send",
          });
          expect(withDisposition.result.bindingCreated).toBe(false);

          const badSteer = yield* Effect.flip(
            main.send({
              botId: bot.botId,
              text: "Steer wrong",
              steerTargetRunId: RunId.make("nonexistent-run"),
            }),
          );
          expect(badSteer.reason).toBe("invalid_steer_target");

          yield* sql`
            UPDATE exodus_execution_snapshots
            SET run_id = ${activeRunId}
            WHERE snapshot_id = ${first.result.snapshotId}
          `;
          liveThreadProjection = {
            ...liveThreadProjection,
            thread: { ...(liveThreadProjection.thread as object), queuePause: null },
          };

          const updatedModel = yield* main.updateModel({
            botId: bot.botId,
            expectedVersion: bot.version,
            defaultModel: { instanceId: piInstance, model: "local/model-b", effort: "high" },
          });
          expect(updatedModel.result.defaultModel.model).toBe("local/model-b");

          const frozenSnap1 = yield* readExecutionSnapshot({ snapshotId: first.result.snapshotId });
          expect(frozenSnap1?.modelSelection.model).toBe("local/model-a");

          const steerSend = yield* main.send({
            botId: bot.botId,
            text: "Steer active",
            steerTargetRunId: activeRunId,
          });
          expect(steerSend.result.snapshotId).toBe(first.result.snapshotId);
          expect(steerSend.result.steeredTargetRunId).toBe(activeRunId);

          const badStop = yield* Effect.flip(
            main.stopRun({
              botId: bot.botId,
              runId: activeRunId,
              expectedVersion: RunAttemptId.make("stale-attempt"),
            }),
          );
          expect(badStop.commandError._tag).toBe("version_conflict");

          yield* main.stopRun({
            botId: bot.botId,
            runId: activeRunId,
            expectedVersion: activeAttemptId,
            reason: "User pause",
          });
          const badEdit = yield* Effect.flip(
            main.editQueuedItem({
              botId: bot.botId,
              runId: queuedRunId,
              expectedRevision: 99,
              text: "Stale edit",
            }),
          );
          expect(badEdit.commandError._tag).toBe("version_conflict");

          yield* main.editQueuedItem({
            botId: bot.botId,
            runId: queuedRunId,
            expectedRevision: 0,
            text: "Fresh edit",
          });
          yield* main.promoteQueuedItemToSteer({
            botId: bot.botId,
            queuedRunId,
            targetRunId: activeRunId,
            expectedRevision: 0,
          });
          yield* main.cancelQueuedItem({
            botId: bot.botId,
            runId: queuedRunId,
            expectedRevision: 0,
          });
          expect(dispatchedCommands.map((c) => c.type)).toEqual([
            "run.interrupt",
            "queued-run.edit",
            "queued-message.promote-to-steer",
            "queued-run.cancel",
          ]);

          const wsReceipt = yield* dispatch({
            requestId: RequestId.make("ws-main-send"),
            expectedVersion: null,
            command: MainSendCommand,
            payload: { botId: bot.botId, text: "Via command dispatch" },
          });
          expect(wsReceipt.outcome.kind).toBe("success");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

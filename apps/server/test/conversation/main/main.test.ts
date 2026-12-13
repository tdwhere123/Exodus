import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  MainCancelQueuedItemCommand,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainSendCommand,
} from "@exodus/contracts/conversation";
import type { ProviderRuntimeEntry } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Orchestrator from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as CommandReceiptStore from "../../../src/execution/engine/journal/CommandReceiptStore.ts";
import * as RuntimePolicy from "../../../src/execution/engine/projects/RuntimePolicy.ts";
import * as ProjectionStore from "../../../src/execution/engine/projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../../../src/execution/engine/sessions/ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../../testkit/provider/ProviderReplayHarness.ts";
import { CodexProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as EventStore from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import { layerAccessPorts } from "../../access/session/Authorization.testkit.ts";
import {
  layerCommandDispatcher,
  layerCommandHandlers,
  makeCommandDispatch,
} from "../../../src/composition/runtime/CommandDispatch.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import * as BotService from "../../../src/bot/identity/BotService.ts";
import * as PersonaDocuments from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { layer as runtimeAdapterLayer } from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { readExecutionSnapshot } from "../../../src/execution/binding/executionSnapshots.ts";
import {
  type CatalogSkill,
  ExecutionSkillCatalog,
} from "../../../src/execution/binding/skillResolution.ts";
import { makeMainControlHandlers } from "../../../src/conversation/main/mainControl.ts";
import {
  layer as mainServiceLayer,
  MainService,
} from "../../../src/conversation/main/MainService.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";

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
  readonly getProvidersAfterFirstCheck?: ProviderRegistry["Service"]["getProvidersAfterFirstCheck"];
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
  const admitLayer = Layer.mergeAll(
    admissionLayer,
    EventStore.layer,
    layerCommandHandlers.pipe(Layer.provide(docsLayer)),
  ).pipe(Layer.provideMerge(Layer.merge(docsLayer, dbLayer)));
  const accessPorts = layerAccessPorts.pipe(
    Layer.provide(Layer.merge(admitLayer, managedFoldersLayer)),
  );
  const authLayer = Layer.merge(
    SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
    accessPorts,
  ).pipe(Layer.provide(dbLayer));
  const threadMgmtLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadProjection: () => {
      const projection = options.threadProjection();
      return projection === undefined
        ? Effect.fail({ _tag: "ThreadManagementThreadNotFoundError" } as never)
        : Effect.succeed(projection as never);
    },
    dispatchBindingControl: (command) =>
      Effect.sync(() => {
        options.dispatchedCommands.push(command);
      }),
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
    Layer.mock(ProviderRegistry)({
      getProviders: Effect.succeed(options.providers),
      getProvidersAfterFirstCheck:
        options.getProvidersAfterFirstCheck ?? (() => Effect.succeed(options.providers)),
    }),
    providerInstancesLayer,
    runtimePolicyLayer,
    managedFoldersLayer,
    threadMgmtLayer,
    Layer.succeed(ExecutionSkillCatalog, options.catalog ?? []),
  );
  const adapterLayer = runtimeAdapterLayer.pipe(Layer.provideMerge(shared));
  const dispatcherLayer = layerCommandDispatcher.pipe(Layer.provide(adapterLayer));
  return Layer.mergeAll(
    BotService.layer,
    mainServiceLayer.pipe(Layer.provide(dispatcherLayer)),
  ).pipe(Layer.provideMerge(adapterLayer));
};

describe("main runtime unit and control contracts", () => {
  it.effect(
    "resolves a display name after cold Pi discovery, but does not substitute a missing model",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped();
        const scratchDir = path.join(cwd, "scratch");
        const stateDir = path.join(cwd, "state");
        yield* fs.makeDirectory(scratchDir, { recursive: true });
        yield* fs.makeDirectory(stateDir, { recursive: true });
        const probeCalled = yield* Deferred.make<ProviderInstanceId>();
        const finishCatalog = yield* Deferred.make<ReadonlyArray<ServerProvider>>();
        const ready = makeReadyProvider();
        const placeholder = {
          ...ready,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          models: ready.models.filter(({ slug }) => slug === "default"),
        } satisfies ServerProvider;

        const layer = makeUnitLayer({
          cwd,
          dbPath: path.join(stateDir, "exodus.sqlite"),
          scratchDir,
          stateDir,
          scratchProjectId: ProjectId.make("internal-scratch-id"),
          providers: [placeholder],
          dispatchedCommands: [],
          threadProjection: () => undefined,
          getProvidersAfterFirstCheck: (id) =>
            Deferred.succeed(probeCalled, id).pipe(Effect.andThen(Deferred.await(finishCatalog))),
        });
        yield* Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const sql = yield* SqlClient.SqlClient;
          const { bot } = yield* bots.createBot({
            name: "Cold Pi Main",
            identityColor: "sage",
            defaultModel: { instanceId: piInstance, model: "Model A", effort: "off" },
          });
          const send = yield* main
            .send({
              requestId: RequestId.make("cold-first"),
              botId: bot.botId,
              text: "One original send",
            })
            .pipe(Effect.forkScoped);
          expect(yield* Deferred.await(probeCalled)).toBe(piInstance);
          expect((yield* main.getState(bot.botId))?.binding).toBeNull();
          yield* Deferred.succeed(finishCatalog, [ready]);
          const accepted = yield* Fiber.join(send);
          expect(accepted.result.bindingCreated).toBe(true);
          expect(accepted.result.snapshotId).not.toBeNull();
          const snapshot = yield* readExecutionSnapshot({
            snapshotId: accepted.result.snapshotId!,
          });
          expect(snapshot?.modelSelection).toMatchObject({
            instanceId: piInstance,
            model: "local/model-a",
            effort: "off",
          });

          const { bot: missing } = yield* bots.createBot({
            name: "Missing Pi Model",
            identityColor: "amber",
            defaultModel: { instanceId: piInstance, model: "local/not-present", effort: "off" },
          });
          const rejected = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("cold-missing"),
              botId: missing.botId,
              text: "Cannot use a different model",
            }),
          );
          expect(rejected.commandError).toEqual({
            _tag: "configuration_unavailable",
            detail: { _tag: "model_readiness", reason: "model_unavailable" },
          });
          expect((yield* main.getState(missing.botId))?.binding).toBeNull();
          expect(
            yield* sql<{ message_id: string }>`
              SELECT json_extract(payload_json, '$.message.messageId') AS message_id
              FROM orchestration_v2_effect_outbox
              WHERE thread_id = ${accepted.result.threadId} AND effect_type = 'exodus.native.dispatch'
            `,
          ).toEqual([{ message_id: accepted.result.messageId }]);
          expect(
            yield* sql<{ snapshot_id: string }>`
              SELECT snapshot_id FROM exodus_execution_snapshots WHERE binding_id = ${accepted.result.bindingId}
            `,
          ).toEqual([{ snapshot_id: accepted.result.snapshotId }]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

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

          const empty = yield* Effect.flip(
            main.send({
              botId: bot.botId,
              text: "  /COMPACT keep decisions",
            }),
          );
          expect(empty.commandError._tag).toBe("target_invalidated");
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

          const compact = {
            botId: bot.botId,
            expectedVersion: state!.binding!.version,
            requestId: RequestId.make("manual-compact"),
            text: "/compact keep decisions",
          };
          const stale = yield* Effect.flip(
            main.send({
              ...compact,
              requestId: RequestId.make("stale-compact"),
              expectedVersion: compact.expectedVersion + 1,
            }),
          );
          expect(stale.commandError._tag).toBe("version_conflict");
          const cannotSteer = yield* Effect.flip(
            main.send({
              ...compact,
              requestId: RequestId.make("steer-compact"),
              steerTargetRunId: RunId.make("active"),
            }),
          );
          expect(cannotSteer.commandError._tag).toBe("target_invalidated");
          const accepted = yield* main.send(compact);
          expect(accepted.result.bindingCreated).toBe(false);
          expect(accepted.result.bindingId).toBe(first.result.bindingId);
          expect((yield* main.send(compact)).receipt.receiptId).toBe(accepted.receipt.receiptId);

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
            heldQueueDisposition: { action: "resume_then_send", expectedPauseVersion: 1 },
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

  it.effect(
    "allows steering a healthy active Run even when the Bot defaultModel is unavailable or cleared while rejecting new queued sends",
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
        let currentProviders: ReadonlyArray<ServerProvider> = [makeReadyProvider()];

        const dbLayer = SqlitePersistence.layerFromPath(path.join(stateDir, "exodus.sqlite"));
        const configLayer = ServerConfig.layerTest(tempDir, stateDir);
        const baseDeps = configLayer.pipe(
          Layer.provideMerge(Layer.merge(dbLayer, NodeServices.layer)),
        );
        const docsLayer = PersonaDocuments.layer.pipe(Layer.provideMerge(baseDeps));
        const managedFoldersLayer = Layer.mock(ManagedProjectFolders)({
          scratchRoot: Effect.succeedSome(scratchDir),
          ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
          isScratchProject: (candidate) => Effect.succeed(candidate === scratchProjectId),
          folderForThread: ({ threadId }) =>
            Effect.gen(function* () {
              const target = `${scratchDir}/${threadId}`;
              yield* fs.makeDirectory(target, { recursive: true });
              return target;
            }).pipe(Effect.asSome, Effect.orDie),
          namedProjectsRoot: scratchDir,
        });
        const admitLayer = Layer.mergeAll(
          admissionLayer,
          EventStore.layer,
          layerCommandHandlers.pipe(Layer.provide(docsLayer)),
        ).pipe(Layer.provideMerge(Layer.merge(docsLayer, dbLayer)));
        const accessPorts = layerAccessPorts.pipe(
          Layer.provide(Layer.merge(admitLayer, managedFoldersLayer)),
        );
        const authLayer = Layer.merge(
          SourceAuthorization.layer.pipe(Layer.provide(accessPorts)),
          accessPorts,
        ).pipe(Layer.provide(dbLayer));
        const threadMgmtLayer = Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadProjection: () =>
            liveThreadProjection === undefined
              ? Effect.fail({ _tag: "ThreadManagementThreadNotFoundError" } as never)
              : Effect.succeed(liveThreadProjection as never),
          dispatch: (command) => {
            dispatchedCommands.push(command as unknown as Record<string, unknown>);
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
                      getSnapshot: Effect.sync(() => currentProviders[0] ?? makeReadyProvider()),
                    },
                  } as never)
                : undefined,
            ),
        });
        const runtimePolicyLayer = Layer.succeed(RuntimePolicy.RuntimePolicyV2, {
          resolve: ({
            thread,
          }: {
            readonly thread: {
              readonly runtimeMode: unknown;
              readonly worktreePath: string | null;
            };
          }) =>
            Effect.succeed({
              runtimeMode: thread.runtimeMode,
              cwd: thread.worktreePath,
              workspaceResolution: { cwdSource: "worktreePath", multiRootDegraded: false },
              workspace: { folders: [], extraRoots: [] },
            } as never),
        } as never);
        const shared = Layer.mergeAll(
          admitLayer,
          docsLayer,
          authLayer,
          baseDeps,
          Layer.mock(ProviderRegistry)({
            getProviders: Effect.sync(() => currentProviders),
          }),
          providerInstancesLayer,
          runtimePolicyLayer,
          managedFoldersLayer,
          threadMgmtLayer,
          Layer.succeed(ExecutionSkillCatalog, []),
        );
        const runtimeAdapter = runtimeAdapterLayer.pipe(Layer.provideMerge(shared));
        const dispatcherLayer = layerCommandDispatcher.pipe(Layer.provide(runtimeAdapter));
        const layer = Layer.mergeAll(
          BotService.layer,
          mainServiceLayer.pipe(Layer.provide(dispatcherLayer)),
        ).pipe(Layer.provideMerge(runtimeAdapter));

        yield* Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const sql = yield* SqlClient.SqlClient;

          const { bot, mainConversation } = yield* bots.createBot({
            name: "SteerModelBot",
            identityColor: "sage",
            defaultModel: { instanceId: piInstance, model: "local/model-a", effort: "off" },
          });
          const first = yield* main.send({
            requestId: RequestId.make("req-steer-model-1"),
            botId: bot.botId,
            text: "Start healthy run",
          });
          const bindingRow = yield* readCurrentMainBindingInTx(
            mainConversation.conversationId,
          ).pipe(Effect.provideService(SqlClient.SqlClient, sql));

          const activeRunId = RunId.make("run-active-healthy");
          const activeAttemptId = RunAttemptId.make("attempt-healthy");
          yield* sql`
            UPDATE exodus_execution_snapshots
            SET run_id = ${activeRunId}
            WHERE snapshot_id = ${first.result.snapshotId}
          `;
          liveThreadProjection = {
            thread: {
              id: first.result.threadId,
              projectId: scratchProjectId,
              worktreePath: bindingRow!.cwd,
              runtimeMode: "full-access",
              queuePause: null,
            },
            runs: [
              { id: activeRunId, status: "running", ordinal: 1, activeAttemptId, queueRevision: 0 },
            ],
            attempts: [{ id: activeAttemptId, runId: activeRunId, attemptOrdinal: 1 }],
          };

          // 1. Switch Bot's future defaultModel to an unavailable model.
          yield* main.updateModel({
            botId: bot.botId,
            expectedVersion: bot.version,
            defaultModel: { instanceId: piInstance, model: "local/unavailable", effort: "off" },
          });
          const unreadyQueued = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("req-queued-unavailable"),
              botId: bot.botId,
              text: "Queue with unavailable defaultModel",
            }),
          );
          expect(unreadyQueued.reason).toBe("model_unready");
          expect(unreadyQueued.readiness?.reason).toBe("model_unavailable");

          const steerUnavailableDefault = yield* main.send({
            requestId: RequestId.make("req-steer-unavailable-default"),
            botId: bot.botId,
            text: "Steer while defaultModel is unavailable",
            steerTargetRunId: activeRunId,
          });
          expect(steerUnavailableDefault.result.snapshotId).toBe(first.result.snapshotId);
          expect(steerUnavailableDefault.result.steeredTargetRunId).toBe(activeRunId);

          // 2. Clear Bot's defaultModel completely (null).
          yield* sql`
            UPDATE exodus_bots
            SET default_provider_instance_id = NULL, default_model = NULL, default_effort = NULL
            WHERE bot_id = ${bot.botId}
          `;
          const unreadyCleared = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("req-queued-cleared"),
              botId: bot.botId,
              text: "Queue with cleared defaultModel",
            }),
          );
          expect(unreadyCleared.reason).toBe("model_unready");
          expect(unreadyCleared.readiness?.reason).toBe("unconfigured");

          const steerClearedDefault = yield* main.send({
            requestId: RequestId.make("req-steer-cleared-default"),
            botId: bot.botId,
            text: "Steer while defaultModel is cleared",
            steerTargetRunId: activeRunId,
          });
          expect(steerClearedDefault.result.snapshotId).toBe(first.result.snapshotId);
          expect(steerClearedDefault.result.steeredTargetRunId).toBe(activeRunId);

          // 3. Negative control: when the active Run's frozen model itself becomes unavailable, steering rejects.
          const baseReady = makeReadyProvider();
          currentProviders = [
            {
              ...baseReady,
              models: baseReady.models.filter((model) => model.slug !== "local/model-a"),
            },
          ];
          const steerFrozenUnavailable = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("req-steer-frozen-unavailable"),
              botId: bot.botId,
              text: "Steer when frozen model disappeared",
              steerTargetRunId: activeRunId,
            }),
          );
          expect(steerFrozenUnavailable.reason).toBe("model_unready");
          expect(steerFrozenUnavailable.readiness?.reason).toBe("model_unavailable");
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "recovers native-committed Main queue edit, cancel, and promote after crash before Main receipt without false rejection",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped();
        const dbPath = path.join(tempDir, "crash-replay.sqlite");
        const dbLayer = SqlitePersistence.layerFromPath(dbPath);
        const configLayer = ServerConfig.layerTest(tempDir, tempDir);
        const baseDeps = configLayer.pipe(
          Layer.provideMerge(Layer.merge(dbLayer, NodeServices.layer)),
        );
        const docsLayer = PersonaDocuments.layer.pipe(Layer.provideMerge(baseDeps));
        const projectId = ProjectId.make("proj-crash-replay");
        const threadId = ThreadId.make("thread-crash-replay");
        const modelSelection = { instanceId: piInstance, model: "local/model-a" };
        const ts = "2026-06-21T00:00:00.000Z";
        const now = DateTime.makeUnsafe(ts);

        const adapter = {
          instanceId: piInstance,
          driver: ProviderDriverKind.make(PI_DRIVER_KIND),
          getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
          openSession: (openInput: {
            readonly providerSessionId: never;
            readonly runtimePolicy: { readonly cwd: string };
          }) =>
            Effect.succeed({
              driver: ProviderDriverKind.make(PI_DRIVER_KIND),
              instanceId: piInstance,
              providerSession: {
                id: openInput.providerSessionId,
                driver: ProviderDriverKind.make(PI_DRIVER_KIND),
                providerInstanceId: piInstance,
                status: "running",
                cwd: openInput.runtimePolicy.cwd,
                model: null,
                capabilities: CodexProviderCapabilitiesV2,
                createdAt: now,
                updatedAt: now,
                lastError: null,
              },
              steerTurn: () => Effect.void,
              ensureThread: Effect.die("unused"),
              startTurn: Effect.die("unused"),
              interruptTurn: () => Effect.void,
              close: Effect.void,
              events: Stream.empty,
            } as never),
        } as unknown as ProviderRuntimeEntry;

        const replayRuntime = ProviderReplayHarness.layerWithRegistry(
          { name: "main-queue-crash-replay" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          {
            databaseLayer: dbLayer.pipe(Layer.provide(NodeServices.layer)),
            runEffectWorker: false,
          },
        );
        const admitLayer = Layer.mergeAll(
          admissionLayer,
          EventStore.layer,
          layerCommandHandlers.pipe(Layer.provide(docsLayer)),
        ).pipe(Layer.provideMerge(Layer.merge(docsLayer, dbLayer)));
        const fullLayer = Layer.mergeAll(
          baseDeps,
          docsLayer,
          admitLayer,
          ProjectionStore.layer.pipe(Layer.provide(dbLayer)),
          CommandReceiptStore.layer.pipe(Layer.provide(dbLayer)),
          replayRuntime,
          BotService.layer.pipe(Layer.provide(Layer.mergeAll(baseDeps, docsLayer, admitLayer))),
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const bots = yield* BotService.BotService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const baseAdmission = yield* CommandAdmission;
          const threadManagementContext = yield* Layer.build(
            ThreadManagement.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.succeed(Orchestrator.OrchestratorV2, orchestrator),
                  Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
                  Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, providerSessions),
                  Layer.succeed(
                    CommandReceiptStore.CommandReceiptStoreV2,
                    yield* CommandReceiptStore.CommandReceiptStoreV2,
                  ),
                  ServerSettings.layerTest(),
                ),
              ),
            ),
          );
          const threadManagement = Context.get(
            threadManagementContext,
            ThreadManagement.ThreadManagementService,
          );
          const { bot, mainConversation } = yield* bots.createBot({
            name: "CrashReplayBot",
            identityColor: "sage",
            defaultModel: { instanceId: piInstance, model: "local/model-a", effort: "off" },
          });
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
              thread_id, status, version, created_at, updated_at
            ) VALUES (
              'binding-crash', ${mainConversation.conversationId}, ${bot.botId}, 'bot_main',
              1, ${projectId}, ${tempDir}, ${threadId}, 'valid', 1, ${ts}, ${ts}
            )
          `;
          yield* sql`
            INSERT INTO exodus_current_bindings (
              binding_id, conversation_id, bot_id, binding_kind, scope_project_id, version, updated_at
            ) VALUES (
              'binding-crash', ${mainConversation.conversationId}, ${bot.botId},
              'bot_main', NULL, 1, ${ts}
            )
          `;
          yield* sql`
            INSERT INTO exodus_bot_project_grants (
              bot_id, project_id, status, revision, created_at, updated_at
            ) VALUES (
              ${bot.botId}, ${projectId}, 'active', 1, ${ts}, ${ts}
            )
          `;

          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd-create-crash-thread"),
            threadId,
            projectId,
            title: "Crash Replay Main",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd-active-run"),
            threadId,
            messageId: MessageId.make("msg-active-run"),
            text: "Active turn",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd-queued-edit"),
            threadId,
            messageId: MessageId.make("msg-queued-edit"),
            text: "Edit me",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd-queued-cancel"),
            threadId,
            messageId: MessageId.make("msg-queued-cancel"),
            text: "Cancel me",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd-queued-promote"),
            threadId,
            messageId: MessageId.make("msg-queued-promote"),
            text: "Promote me",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });

          const initialProjection = yield* projections.getThreadProjection(threadId);
          const activeRun = initialProjection.runs.find(
            (run) => run.userMessageId === MessageId.make("msg-active-run"),
          )!;
          const editRun = initialProjection.runs.find(
            (run) => run.userMessageId === MessageId.make("msg-queued-edit"),
          )!;
          const cancelRun = initialProjection.runs.find(
            (run) => run.userMessageId === MessageId.make("msg-queued-cancel"),
          )!;
          const promoteRun = initialProjection.runs.find(
            (run) => run.userMessageId === MessageId.make("msg-queued-promote"),
          )!;

          const activeAttempt = initialProjection.attempts.find(
            (attempt) => attempt.id === activeRun.activeAttemptId,
          )!;
          const activeProviderThread = initialProjection.providerThreads.find(
            (pt) => pt.id === activeRun.providerThreadId,
          )!;
          const sessionId = activeProviderThread.providerSessionId!;
          yield* providerSessions.open({
            threadId,
            providerSessionId: sessionId,
            modelSelection,
            runtimePolicy: {
              cwd: tempDir,
              runtimeMode: "full-access",
              interactionMode: "default",
            },
          });
          const turnId = ProviderTurnId.make("turn-active-crash");
          yield* projections.apply({
            id: EventId.make("ev-run-running"),
            type: "run.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: now,
            payload: { ...activeRun, status: "running", startedAt: now },
          });
          yield* projections.apply({
            id: EventId.make("ev-attempt-running"),
            type: "run-attempt.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: now,
            payload: { ...activeAttempt, status: "running", startedAt: now },
          });
          yield* projections.apply({
            id: EventId.make("ev-turn-running"),
            type: "provider-turn.updated",
            threadId,
            runId: activeRun.id,
            occurredAt: now,
            payload: {
              id: turnId,
              providerThreadId: activeProviderThread.id,
              nodeId: activeRun.rootNodeId!,
              runAttemptId: activeAttempt.id,
              nativeTurnRef: null,
              ordinal: 1,
              status: "running",
              startedAt: now,
              completedAt: null,
            },
          });

          let crashBeforeMainReceipt = false;
          const controls = makeMainControlHandlers({
            sql: Option.some(sql),
            admission: {
              admit: baseAdmission.admit,
              admitInternal: baseAdmission.admitInternal,
              admitWithNativeControl: (envelope, prepare, execute) =>
                baseAdmission.admitWithNativeControl!(envelope, prepare, (intent) =>
                  execute(intent).pipe(
                    Effect.tap(() =>
                      crashBeforeMainReceipt
                        ? Effect.die(
                            new Error("Simulated crash before settling the reserved Main receipt"),
                          )
                        : Effect.void,
                    ),
                  ),
                ),
            },
            threadManagement: Option.some(threadManagement),
          });

          const editEnvelope = {
            requestId: RequestId.make("req-crash-edit"),
            command: MainEditQueuedItemCommand,
            payload: {
              botId: bot.botId,
              runId: editRun.id,
              expectedRevision: 0,
              text: "Edited text before crash",
            },
          } as const;
          const cancelEnvelope = {
            requestId: RequestId.make("req-crash-cancel"),
            command: MainCancelQueuedItemCommand,
            payload: {
              botId: bot.botId,
              runId: cancelRun.id,
              expectedRevision: 0,
            },
          } as const;
          const promoteEnvelope = {
            requestId: RequestId.make("req-crash-promote"),
            command: MainPromoteQueuedItemToSteerCommand,
            payload: {
              botId: bot.botId,
              queuedRunId: promoteRun.id,
              targetRunId: activeRun.id,
              expectedRevision: 0,
            },
          } as const;

          // 1. Simulate crash after native commit and before Main receipt persistence for all 3 queue mutations.
          crashBeforeMainReceipt = true;
          expect(
            Exit.isFailure(yield* Effect.exit(controls.editMainQueuedItem(editEnvelope))),
          ).toBe(true);
          expect(
            Exit.isFailure(yield* Effect.exit(controls.cancelMainQueuedItem(cancelEnvelope))),
          ).toBe(true);
          expect(
            Exit.isFailure(
              yield* Effect.exit(controls.promoteMainQueuedItemToSteer(promoteEnvelope)),
            ),
          ).toBe(true);

          // Native mutations committed while the Main request reservations remain unresolved.
          const afterCrashProjection = yield* projections.getThreadProjection(threadId);
          expect(
            afterCrashProjection.runs.find((run) => run.id === editRun.id)?.queueRevision,
          ).toBe(1);
          expect(afterCrashProjection.runs.find((run) => run.id === cancelRun.id)?.status).toBe(
            "cancelled",
          );
          expect(afterCrashProjection.runs.find((run) => run.id === promoteRun.id)?.status).toBe(
            "cancelled",
          );
          expect(
            yield* sql`SELECT request_id FROM exodus_command_receipts
              WHERE request_id IN ('req-crash-edit', 'req-crash-cancel', 'req-crash-promote')
                AND json_extract(outcome_json, '$.error._tag') = 'unknown_outcome'`,
          ).toHaveLength(3);

          // 2. Mismatched payload replay with the same requestId must fail with request_conflict.
          crashBeforeMainReceipt = false;
          const editMismatch = yield* Effect.flip(
            controls.editMainQueuedItem({
              ...editEnvelope,
              payload: { ...editEnvelope.payload, text: "Different text" },
            }),
          );
          expect(editMismatch.commandError._tag).toBe("request_conflict");
          const cancelMismatch = yield* Effect.flip(
            controls.cancelMainQueuedItem({
              ...cancelEnvelope,
              payload: { ...cancelEnvelope.payload, expectedRevision: 99 },
            }),
          );
          expect(cancelMismatch.commandError._tag).toBe("request_conflict");
          const promoteMismatch = yield* Effect.flip(
            controls.promoteMainQueuedItemToSteer({
              ...promoteEnvelope,
              payload: { ...promoteEnvelope.payload, targetRunId: RunId.make("wrong-target") },
            }),
          );
          expect(promoteMismatch.commandError._tag).toBe("request_conflict");

          // 3. Exact replay recovers committed native receipts, persists Main success receipts, and stays idempotent.
          const replayedEdit = yield* controls.editMainQueuedItem(editEnvelope);
          expect(replayedEdit.receipt.outcome.kind).toBe("success");
          expect(replayedEdit.result).toEqual({
            botId: bot.botId,
            conversationId: mainConversation.conversationId,
            bindingId: "binding-crash",
            threadId,
          });
          expect((yield* controls.editMainQueuedItem(editEnvelope)).receipt.receiptId).toBe(
            replayedEdit.receipt.receiptId,
          );

          const replayedCancel = yield* controls.cancelMainQueuedItem(cancelEnvelope);
          expect(replayedCancel.receipt.outcome.kind).toBe("success");
          expect((yield* controls.cancelMainQueuedItem(cancelEnvelope)).receipt.receiptId).toBe(
            replayedCancel.receipt.receiptId,
          );

          const replayedPromote = yield* controls.promoteMainQueuedItemToSteer(promoteEnvelope);
          expect(replayedPromote.receipt.outcome.kind).toBe("success");
          expect(
            (yield* controls.promoteMainQueuedItemToSteer(promoteEnvelope)).receipt.receiptId,
          ).toBe(replayedPromote.receipt.receiptId);

          // 4. A fresh requestId with stale revision still fails honestly with version_conflict.
          const freshStaleEdit = yield* Effect.flip(
            controls.editMainQueuedItem({
              ...editEnvelope,
              requestId: RequestId.make("req-fresh-stale-edit"),
              payload: { ...editEnvelope.payload, expectedRevision: 0 },
            }),
          );
          expect(freshStaleEdit.commandError._tag).toBe("version_conflict");
        }).pipe(Effect.provide(fullLayer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps an automatic effort unset, resolves the bound snapshot, and names an incompatible effort",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped();
        const scratchDir = path.join(tempDir, "scratch");
        const stateDir = path.join(tempDir, "state");
        yield* fs.makeDirectory(scratchDir, { recursive: true });
        yield* fs.makeDirectory(stateDir, { recursive: true });
        const thinking = (ids: ReadonlyArray<string>) => ({
          optionDescriptors: [
            {
              id: "thinking",
              label: "Thinking",
              type: "select" as const,
              options: ids.map((id) => ({ id, label: id })),
            },
          ],
        });
        const providers: ServerProvider[] = [
          {
            ...makeReadyProvider(),
            models: [
              {
                slug: "deepseek/deepseek-flash",
                name: "DeepSeek Flash",
                isCustom: false,
                capabilities: thinking(["off", "medium", "high"]),
              },
            ],
          },
        ];
        const layer = makeUnitLayer({
          cwd: tempDir,
          dbPath: path.join(stateDir, "exodus.sqlite"),
          stateDir,
          scratchDir,
          scratchProjectId: ProjectId.make("internal-scratch-id"),
          providers,
          dispatchedCommands: [],
          threadProjection: () => undefined,
        });

        yield* Effect.gen(function* () {
          const bots = yield* BotService.BotService;
          const main = yield* MainService;
          const sql = yield* SqlClient.SqlClient;
          const { bot } = yield* bots.createBot({
            name: "Flash Companion",
            identityColor: "sage",
            defaultModel: {
              instanceId: piInstance,
              model: "deepseek/deepseek-flash",
              effort: null,
            },
          });
          expect(bot.defaultModel?.effort).toBeNull();
          const state = yield* main.getState(bot.botId);
          expect(state?.modelReadiness).toMatchObject({
            status: "ready",
            reason: null,
            model: { model: "deepseek/deepseek-flash", effort: "medium" },
          });
          const sent = yield* main.send({
            requestId: RequestId.make("req-nihao"),
            botId: bot.botId,
            text: "你好",
          });
          expect(sent.result.projectId).toBeNull();
          expect(sent.receipt.outcome.kind).toBe("success");

          const [binding] = yield* sql<{ readonly cwd: string }>`
            SELECT cwd FROM exodus_execution_bindings WHERE bot_id = ${bot.botId}
          `;
          expect(binding?.cwd.length).toBeGreaterThan(0);
          const current = providers[0];
          if (current === undefined) return yield* Effect.die("missing provider");
          providers[0] = {
            ...current,
            workspaceSnapshots: [
              {
                cwd: binding!.cwd,
                checkedAt: "2026-12-05T03:00:00.000Z",
                slashCommands: [],
                skills: [],
                models: [
                  {
                    slug: "deepseek/deepseek-flash",
                    name: "DeepSeek Flash",
                    isCustom: false,
                    capabilities: thinking(["off", "high"]),
                  },
                ],
              },
            ],
          };
          const [stored] = yield* sql<{ readonly effort: string | null }>`
            SELECT default_effort AS effort FROM exodus_bots WHERE bot_id = ${bot.botId}
          `;
          expect(stored?.effort).toBeNull();
          const bound = yield* main.getState(bot.botId);
          expect(bound?.modelReadiness).toMatchObject({
            status: "ready",
            reason: null,
            model: { model: "deepseek/deepseek-flash", effort: "off" },
          });
          const sentBound = yield* main.send({
            requestId: RequestId.make("req-nihao-bound"),
            botId: bot.botId,
            text: "你好",
          });
          expect(sentBound.receipt.outcome.kind).toBe("success");
          expect(sentBound.result.projectId).toBeNull();

          yield* bots.updateDefaultModel({
            botId: bot.botId,
            defaultModel: {
              instanceId: piInstance,
              model: "deepseek/deepseek-flash",
              effort: "medium",
            },
          });
          const rejectedEffort = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("req-effort"),
              botId: bot.botId,
              text: "你好",
            }),
          );
          expect(rejectedEffort.commandError).toEqual({
            _tag: "configuration_unavailable",
            message: "This effort is not supported for this model in the current workspace.",
            detail: { _tag: "model_readiness", reason: "effort_unavailable" },
          });

          const unavailable = yield* bots.createBot({
            name: "Missing Model",
            identityColor: "amber",
            defaultModel: { instanceId: piInstance, model: "missing/model", effort: null },
          });
          const rejected = yield* Effect.flip(
            main.send({
              requestId: RequestId.make("req-missing-model"),
              botId: unavailable.bot.botId,
              text: "你好",
            }),
          );
          expect(rejected.commandError).toEqual({
            _tag: "configuration_unavailable",
            detail: { _tag: "model_readiness", reason: "model_unavailable" },
          });
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});

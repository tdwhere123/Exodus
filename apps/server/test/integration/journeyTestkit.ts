import {
  AccessRequestWrites,
  DelegatedTaskRequests,
  InternalCommandWrites,
  RemoteTaskWrites,
} from "../../src/execution/engine/commands/router/commandWrites.ts";
import { DelegationRecovery } from "../../src/execution/recovery/DelegationRecovery.ts";
import {
  BindingExecution,
  makeBindingExecution,
  makeWorkOriginNoticeWrites,
  WorkOriginNoticeWrites,
} from "../../src/execution/kernel/BindingExecution.ts";
import {
  layerRichContentSources,
  layerSnapshotPersonaVersions,
} from "../../src/composition/runtime/runtimePorts.ts";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Deterministic digests and test identifiers require no network calls.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  BotId,
  RequestId,
  type PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import {
  PI_DRIVER_KIND,
  type CommandReceiptResultProof,
  type OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import {
  commandRequiresHumanPrincipal,
  type CommandEnvelope,
  type ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import type { OrchestratorV2DispatchResult } from "../../src/execution/kernel/commandPlan.ts";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../src/platform/config/ServerConfig.ts";
import * as EventSink from "../../src/execution/engine/commit/EventSink.ts";
import * as CommandReceiptStore from "../../src/execution/kernel/CommandReceiptStore.ts";
import * as EffectOutbox from "../../src/execution/outbox/EffectOutbox.ts";
import * as TurnItemPositionStore from "../../src/execution/kernel/TurnItemPositionStore.ts";
import * as ProjectStore from "../../src/workspace/project/store/ProjectStore.ts";
import * as TaskFolderStore from "../../src/workspace/files/fs/TaskFolderStore.ts";
import * as WorkspaceFolders from "../../src/workspace/files/fs/WorkspaceFolders.ts";
import * as RuntimePolicy from "../../src/execution/binding/executionStart.ts";
import * as ProjectionStore from "../../src/execution/engine/projection/ProjectionStore.ts";
import { ProviderRuntimeRecoveryService } from "../../src/execution/engine/reactions/ProviderRuntimeRecoveryService.ts";
import { ThreadManagementService } from "../../src/execution/engine/threads/ThreadManagementService.ts";
import * as OrchestrationEventStore from "../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { ManagedProjectFolders } from "../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../src/execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../src/execution/provider/registry/ProviderRegistry.ts";
import {
  HostResources,
  toHostResourcesSnapshot,
  type ResourceSample,
} from "../../src/host/perception/telemetry/HostResources.ts";
import * as PullRequestSharedObservation from "../../src/workspace/source-control/pull-request/observation/PullRequestSharedObservation.ts";
import * as ServerSettings from "../../src/host/settings/serverSettings.ts";
import * as CommandAdmission from "../../src/execution/binding/CommandAdmission.ts";
import {
  layerCommandDispatcher,
  layerCommandHandlers,
  layerRoomDeliveryDispatch,
  makeCommandDispatch,
} from "../../src/composition/runtime/CommandDispatch.ts";
import * as HumanPrincipal from "../../src/access/session/HumanPrincipal.ts";
import { layerAccessPorts, operatorPrincipal } from "../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../src/access/disclosure/SourceAuthorization.ts";
import * as BotService from "../../src/bot/identity/BotService.ts";
import * as ChapterService from "../../src/conversation/chapter/chapterService.ts";
import * as ContextAssembler from "../../src/execution/context/ContextAssembler.ts";
import * as PersonaLoader from "../../src/bot/persona/service/personaLoader.ts";
import * as ForkService from "../../src/conversation/fork/forkService.ts";
import * as LifecycleService from "../../src/bot/lifecycle/lifecycleService.ts";
import {
  layerBotLifecycleParticipants,
  layerWorkBotParticipant,
} from "../../src/composition/runtime/botLifecycleParticipants.ts";
import * as MainService from "../../src/conversation/main/MainService.ts";
import * as MilestoneDeepLink from "../../src/observation/awareness/milestoneDeepLink.ts";
import { layerAutomationGrants } from "../../src/automation/grant/automationGrants.ts";
import * as ObservationQuery from "../../src/observation/awareness/observationQuery.ts";
import * as PersonaDocuments from "../../src/bot/persona/storage/PersonaDocuments.ts";
import * as ExodusRecoveryService from "../../src/composition/startup/exodusRecoveryService.ts";
import * as StartupBarriers from "../../src/execution/recovery/startupBarriers.ts";
import { RichContentService } from "../../src/content/rich/richContentService.ts";
import { RoomContextProvider } from "../../src/conversation/room/context/roomContextProvider.ts";
import * as RoomCrudService from "../../src/conversation/room/crud/roomCrudService.ts";
import * as RoomRecoveryService from "../../src/conversation/room/recovery/roomRecoveryService.ts";
import * as ExodusRuntimeAdapter from "../../src/conversation/main/ExodusRuntimeAdapter.ts";
import {
  ExecutionSkillCatalog,
  type CatalogSkill,
} from "../../src/execution/binding/skillResolution.ts";
import * as CompactionSink from "../../src/conversation/segment/compactionSink.ts";
import * as WorkReconciler from "../../src/work/attempt/workReconciler.ts";
import * as WorkService from "../../src/work/item/workService.ts";

export const JOURNEY_TIME = "2026-11-26T12:00:00.000Z";
export const DEFAULT_PI_INSTANCE = ProviderInstanceId.make("pi-journey");
export const PROJECT_ALPHA = ProjectId.make("project:journey-alpha");
export const PROJECT_BETA = ProjectId.make("project:journey-beta");
export const SCRATCH_PROJECT_ID = ProjectId.make("project:journey-scratch");

const GiB = 1024 ** 3;

export const DEFAULT_MODEL_A: PiModelSelection = {
  instanceId: DEFAULT_PI_INSTANCE,
  model: "anthropic/sonnet-4",
  effort: "medium",
};

export const DEFAULT_MODEL_B: PiModelSelection = {
  instanceId: DEFAULT_PI_INSTANCE,
  model: "openai/gpt-5",
  effort: "high",
};

export function sha256Hex(value: string): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

const THINKING_OPT = (options: ReadonlyArray<{ readonly id: string; readonly label: string }>) => ({
  optionDescriptors: [
    {
      id: "thinking",
      label: "Thinking",
      type: "select" as const,
      role: "reasoning" as const,
      options,
    },
  ],
});

export function makeReadyProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: DEFAULT_PI_INSTANCE,
    driver: PI_DRIVER_KIND,
    enabled: true,
    installed: true,
    version: "1.6.0",
    status: "ready",
    auth: { status: "authenticated", type: "pi" },
    checkedAt: JOURNEY_TIME,
    models: [
      { slug: "default", name: "Pi default", isCustom: false, capabilities: null },
      {
        slug: "anthropic/sonnet-4",
        name: "Sonnet 4",
        isCustom: false,
        capabilities: THINKING_OPT([
          { id: "off", label: "Off" },
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ]),
      },
      {
        slug: "openai/gpt-5",
        name: "GPT 5",
        isCustom: false,
        capabilities: THINKING_OPT([
          { id: "off", label: "Off" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ]),
      },
      {
        slug: "local/no-thinking",
        name: "Non-Reasoning",
        isCustom: false,
        capabilities: { optionDescriptors: [] },
      },
      {
        slug: "custom/unannotated",
        name: "Unannotated Custom",
        isCustom: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeDefaultResourceSample(overrides: Partial<ResourceSample> = {}): ResourceSample {
  return {
    epoch: "journey-host-epoch",
    revision: 1,
    sampledAt: 0,
    freshness: "fresh",
    cpuUtilization: 0.15,
    cpuCount: 4,
    availableMemoryBytes: 6 * GiB,
    totalMemoryBytes: 8 * GiB,
    guestHeadroomBytes: 6 * GiB,
    guestTotalBytes: 8 * GiB,
    memoryDomains: [
      {
        path: "/sys/fs/cgroup/user.slice/exodus-workloads",
        limitBytes: 6 * GiB,
        headroomBytes: 5 * GiB,
      },
    ],
    cpuAllowance: 4,
    swapFreeBytes: null,
    memoryPressureAvg10: 0,
    oomKills: 0,
    provenance: { cpuUtilization: "os_sysinfo" },
    ...overrides,
  };
}

export interface JourneyPaths {
  readonly tempRoot: string;
  readonly stateDir: string;
  readonly scratchDir: string;
  readonly dbPath: string;
  readonly projectRootA: string;
  readonly projectRootB: string;
}

export type ThreadDispatchOverride = (
  command: OrchestrationV2ServerCommand,
  defaultHandle: () => Effect.Effect<OrchestratorV2DispatchResult, never>,
) => Effect.Effect<OrchestratorV2DispatchResult>;

export class JourneyHarness extends Context.Service<
  JourneyHarness,
  {
    readonly paths: JourneyPaths;
    readonly dispatchedCommands: Array<OrchestrationV2ServerCommand>;
    readonly setProviders: (next: ReadonlyArray<ServerProvider>) => void;
    readonly getProviders: () => ReadonlyArray<ServerProvider>;
    readonly setThreadProjection: (
      threadId: ThreadId,
      projection: Record<string, unknown> | undefined,
    ) => void;
    readonly getThreadProjection: (threadId: ThreadId) => Record<string, unknown> | undefined;
    readonly setDispatchOverride: (handler: ThreadDispatchOverride | undefined) => void;
    readonly onWorkerCompletion: (
      handler: BindingExecution["Service"]["reconcileWorkerCompletion"],
    ) => void;
    readonly setHostSample: (sample: ResourceSample) => void;
  }
>()("@exodus/server/test/integration/journeyTestkit/JourneyHarness") {}

export function makeHumanReadPrincipal(
  sessionId = "journey-human-session",
  subject = "human:local",
): HumanPrincipal.VerifiedHumanPrincipal {
  const principal = HumanPrincipal.verifyHumanReadPrincipal({
    sessionId,
    subject,
    scopes: [AuthOrchestrationReadScope],
  });
  if (principal === undefined) {
    throw new Error("Expected verified human read principal");
  }
  return principal;
}

export const dispatchAsHuman = <K extends ExodusCommandTag>(
  envelope: CommandEnvelope<K>,
  principal = commandRequiresHumanPrincipal(envelope.command)
    ? operatorPrincipal
    : makeHumanReadPrincipal(),
) => makeCommandDispatch(principal).pipe(Effect.flatMap((dispatch) => dispatch(envelope)));

export const seedProject = Effect.fn("JourneyTestkit.seedProject")(function* (input: {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly title?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const sql = yield* SqlClient.SqlClient;
  yield* fs.makeDirectory(input.workspaceRoot, { recursive: true });
  yield* sql`
    INSERT OR IGNORE INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${input.projectId}, ${input.title ?? input.projectId}, ${input.workspaceRoot}, '[]', ${JOURNEY_TIME}, ${JOURNEY_TIME})
  `;
});

export const grantBotProjectInTx = Effect.fn("JourneyTestkit.grantBotProject")(function* (input: {
  readonly botId: BotId;
  readonly projectId: ProjectId;
  readonly revision?: number;
  readonly status?: "active" | "revoked";
  readonly access?: "read" | "work";
  readonly now?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const at = input.now ?? JOURNEY_TIME;
  yield* sql`
    INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, access, revision, created_at, updated_at)
    VALUES (${input.botId}, ${input.projectId}, ${input.status ?? "active"}, ${input.access ?? "read"}, ${input.revision ?? 1}, ${at}, ${at})
    ON CONFLICT(bot_id, project_id) DO UPDATE SET
      status = excluded.status, access = COALESCE(${input.access ?? null}, access),
      revision = revision + 1, updated_at = excluded.updated_at
  `;
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const seedNativeThread = Effect.fn("JourneyTestkit.seedNativeThread")(function* (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly title?: string;
  readonly runtimeMode?: string;
  readonly interactionMode?: string;
  readonly activeProviderThreadId?: string | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  const payloadJson = yield* encodeJson({
    id: input.threadId,
    projectId: input.projectId,
    title: input.title ?? "Journey Thread",
    modelSelection: {
      provider: "pi",
      providerInstanceId: DEFAULT_PI_INSTANCE,
      model: DEFAULT_MODEL_A.model,
    },
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: input.interactionMode ?? "default",
    activeProviderThreadId: input.activeProviderThreadId ?? null,
    providerInstanceId: DEFAULT_PI_INSTANCE,
    branch: null,
    worktreePath: input.cwd,
    createdAt: JOURNEY_TIME,
    updatedAt: JOURNEY_TIME,
    archivedAt: null,
    deletedAt: null,
    session: null,
    latestTurn: null,
    messages: [],
    activities: [],
    checkpoints: [],
  });
  yield* sql`
    INSERT OR REPLACE INTO exodus_threads (thread_id, payload_json) VALUES (
      ${input.threadId}, ${payloadJson}
    )
  `;
});

export const recordNativeCommandReceipt = Effect.fn("JourneyTestkit.recordNativeReceipt")(
  function* (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly status: "accepted" | "rejected";
    readonly error?: string | null;
    readonly resultSequence?: number;
    readonly proof?: CommandReceiptResultProof | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR REPLACE INTO exodus_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type, result_proof_json
      ) VALUES (
        ${input.commandId}, 'thread', ${input.threadId}, ${JOURNEY_TIME}, ${input.resultSequence ?? 1},
        ${input.status}, ${input.error ?? null}, ${input.commandType}, ${input.proof == null ? null : yield* encodeJson(input.proof)}
      )
    `;
  },
);

export const makeRequestId = (prefix: string) =>
  RequestId.make(`${prefix}:${NodeCrypto.randomUUID()}`);

export interface JourneyLayerOptions {
  readonly initialProviders?: ReadonlyArray<ServerProvider>;
  readonly skillCatalog?: ReadonlyArray<CatalogSkill>;
  readonly initialSample?: ResourceSample;
}

export function makeJourneyLayer(options: JourneyLayerOptions = {}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempRoot = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-journey-" });
      const stateDir = path.join(tempRoot, "state");
      const scratchDir = path.join(tempRoot, "scratch");
      const projectRootA = path.join(tempRoot, "workspace-alpha");
      const projectRootB = path.join(tempRoot, "workspace-beta");
      const dbPath = path.join(stateDir, "exodus.sqlite");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.makeDirectory(scratchDir, { recursive: true });
      yield* fs.makeDirectory(projectRootA, { recursive: true });
      yield* fs.makeDirectory(projectRootB, { recursive: true });

      const paths: JourneyPaths = {
        tempRoot,
        stateDir,
        scratchDir,
        dbPath,
        projectRootA,
        projectRootB,
      };
      let currentProviders = options.initialProviders ?? [makeReadyProvider()];
      let currentSample = options.initialSample ?? makeDefaultResourceSample();
      let dispatchOverride: ThreadDispatchOverride | undefined;
      let recoverWorker: BindingExecution["Service"]["reconcileWorkerCompletion"] = () =>
        Effect.die("Unexpected Worker completion recovery");
      let eventSequence = 0;
      const dispatchedCommands: Array<OrchestrationV2ServerCommand> = [];
      const threadProjections = new Map<string, Record<string, unknown>>();

      const dbLayer = Sqlite.layerFromPath(dbPath);
      const configLayer = ServerConfig.layerTest(projectRootA, stateDir);
      const harnessLayer = Layer.succeed(JourneyHarness, {
        paths,
        dispatchedCommands,
        setProviders: (next) => {
          currentProviders = next;
        },
        getProviders: () => currentProviders,
        setThreadProjection: (threadId, projection) => {
          if (projection === undefined) threadProjections.delete(threadId);
          else threadProjections.set(threadId, projection);
        },
        getThreadProjection: (threadId) => threadProjections.get(threadId),
        setDispatchOverride: (handler) => {
          dispatchOverride = handler;
        },
        onWorkerCompletion: (handler) => {
          recoverWorker = handler;
        },
        setHostSample: (sample) => {
          currentSample = sample;
        },
      });

      const managedFoldersLayer = Layer.mock(ManagedProjectFolders)({
        scratchRoot: Effect.succeedSome(scratchDir),
        ensureScratchProject: Effect.succeed({ projectId: SCRATCH_PROJECT_ID }),
        isScratchProject: (id) => Effect.succeed(id === SCRATCH_PROJECT_ID),
        folderForThread: ({ threadId }) =>
          fs
            .makeDirectory(path.join(scratchDir, threadId), { recursive: true })
            .pipe(Effect.as(path.join(scratchDir, threadId)), Effect.asSome, Effect.orDie),
        namedProjectsRoot: scratchDir,
      });

      const providerRegistryLayer = Layer.succeed(ProviderRegistry, {
        getProviders: Effect.sync(() => currentProviders),
        getProvidersAfterFirstCheck: () => Effect.sync(() => currentProviders),
        refresh: () => Effect.sync(() => currentProviders),
        refreshInstance: () => Effect.sync(() => currentProviders),
        reloadSecretsAndRefresh: () => Effect.sync(() => currentProviders),
        applySecretAndRefresh: () => Effect.sync(() => currentProviders),
        refreshWorkspaceSnapshot: () => Effect.sync(() => currentProviders),
        invalidateModelCaches: () => Effect.void,
        refreshModelCatalog: Effect.void,
        streamChanges: Stream.empty,
      });

      const providerInstancesLayer = Layer.mock(ProviderInstanceRegistry)({
        getInstance: (id) =>
          Effect.sync(() => {
            const found = currentProviders.find((provider) => provider.instanceId === id);
            return found === undefined
              ? undefined
              : ({
                  instanceId: id,
                  driverKind: found.driver,
                  enabled: found.enabled,
                  snapshot: { getSnapshot: Effect.succeed(found) },
                } as never);
          }),
      });

      const dispatchThread = Effect.fn("JourneyTestkit.dispatchThread")((
        command: OrchestrationV2ServerCommand,
      ) => {
        const runDefault = Effect.sync(() => {
          dispatchedCommands.push(command);
          eventSequence += 1;
          return { sequence: eventSequence, storedEvents: [] };
        });
        return dispatchOverride === undefined
          ? runDefault
          : dispatchOverride(command, () => runDefault);
      });
      const threadMgmtLayer = Layer.mock(ThreadManagementService)({
        getThreadProjection: (threadId) => {
          const found = threadProjections.get(threadId);
          return found === undefined
            ? Effect.fail({ _tag: "ThreadManagementThreadNotFoundError" } as never)
            : Effect.succeed(found as never);
        },
        dispatch: dispatchThread,
      });
      const writeBinding = Effect.fn("JourneyTestkit.writeBinding")(
        (command: OrchestrationV2ServerCommand) =>
          dispatchThread(command).pipe(
            Effect.asVoid,
            Effect.mapError((error) => ({
              _tag: "BindingCommandFailed" as const,
              cause: String(error),
            })),
          ),
      );
      const bindingLayer = Layer.succeed(
        BindingExecution,
        makeBindingExecution(
          (threadId) => {
            const found = threadProjections.get(threadId);
            return found === undefined
              ? Effect.fail({ _tag: "BindingMissing" as const })
              : Effect.succeed(
                  found as Effect.Success<
                    ReturnType<BindingExecution["Service"]["readControlState"]>
                  >,
                );
          },
          writeBinding,
          writeBinding,
          writeBinding,
          () => Effect.die("Unexpected Worker delegation"),
          (threadId) => recoverWorker(threadId),
        ),
      );

      const hostResourcesLayer = Layer.succeed(HostResources, {
        read: Effect.sync(() => toHostResourcesSnapshot(currentSample)),
        perception: {
          epoch: currentSample.epoch,
          latest: Effect.sync(() => currentSample),
          refresh: Effect.sync(() => currentSample),
          history: Effect.sync(() => [currentSample]),
          setHeavyActivity: () => Effect.void,
        },
      });

      const baseEnv = Layer.mergeAll(dbLayer, configLayer, harnessLayer, managedFoldersLayer);
      const stores = Layer.mergeAll(
        OrchestrationEventStore.layer,
        EffectOutbox.layer,
        ProjectStore.layer,
        ProjectionStore.layer,
        CommandReceiptStore.layer,
        TurnItemPositionStore.layer,
        IdAllocator.layer,
        StartupBarriers.layer,
      ).pipe(Layer.provideMerge(baseEnv));

      const eventSinkLayer = EventSink.layer.pipe(Layer.provideMerge(stores));
      const personas = PersonaDocuments.initializedLayer.pipe(Layer.provideMerge(baseEnv));
      const personaVersions = layerSnapshotPersonaVersions.pipe(Layer.provideMerge(personas));
      const admission = CommandAdmission.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(eventSinkLayer, personaVersions)),
      );
      const accessPorts = layerAccessPorts.pipe(Layer.provideMerge(admission));
      const authorization = SourceAuthorization.layer.pipe(Layer.provideMerge(accessPorts));
      const mocks = Layer.mergeAll(
        providerRegistryLayer,
        providerInstancesLayer,
        threadMgmtLayer,
        bindingLayer,
        Layer.succeed(WorkOriginNoticeWrites, makeWorkOriginNoticeWrites(writeBinding)),
        hostResourcesLayer,
        Layer.mergeAll(
          Layer.succeed(InternalCommandWrites, () =>
            Effect.die("Unexpected InternalCommandWrites call"),
          ),
          Layer.succeed(DelegatedTaskRequests, () =>
            Effect.die("Unexpected DelegatedTaskRequests call"),
          ),
          Layer.succeed(RemoteTaskWrites, () => Effect.die("Unexpected RemoteTaskWrites call")),
          Layer.succeed(AccessRequestWrites, () =>
            Effect.die("Unexpected AccessRequestWrites call"),
          ),
          Layer.mock(DelegationRecovery)({}),
        ),
        Layer.succeed(ExecutionSkillCatalog, options.skillCatalog ?? []),
        Layer.mock(ProviderRuntimeRecoveryService)({
          recover: Effect.succeed({
            repairedRuns: 0,
            terminalizedRuns: 0,
            stoppedSessions: 0,
            closedRequests: 0,
            retiredEffects: 0,
            requeuedEffects: 0,
          }),
          reconcile: () =>
            Effect.succeed({ recoveredRuns: 0, interruptedRuns: 0, cleanedThreads: 0 } as never),
          prepareForShutdown: Effect.void,
        }),
      );

      const workspace = WorkspaceFolders.layer.pipe(
        Layer.provideMerge(TaskFolderStore.layer),
        Layer.provideMerge(stores),
      );
      const policy = RuntimePolicy.layer.pipe(
        Layer.provideMerge(workspace),
        Layer.provideMerge(providerInstancesLayer),
      );
      const foundation = ChapterService.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(policy, mocks, authorization)),
      );
      const domain = Layer.mergeAll(
        PersonaLoader.layer,
        RichContentService.layer.pipe(Layer.provide(layerRichContentSources)),
        MilestoneDeepLink.layer,
        ObservationQuery.layer,
        layerAutomationGrants,
        RoomContextProvider.layer,
        RoomRecoveryService.layer,
        ExodusRuntimeAdapter.layer,
        PullRequestSharedObservation.layer,
        CompactionSink.layer,
        layerCommandHandlers,
      ).pipe(Layer.provideMerge(foundation));
      const services = Layer.mergeAll(
        ContextAssembler.layer,
        BotService.layer,
        LifecycleService.layer,
        RoomCrudService.layer,
        layerRoomDeliveryDispatch,
        WorkService.layer,
        ForkService.layer,
      ).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            domain,
            layerBotLifecycleParticipants,
            layerWorkBotParticipant,
            ServerSettings.layerTest(),
          ),
        ),
      );
      const dispatchLayer = layerCommandDispatcher.pipe(Layer.provide(services));
      return Layer.mergeAll(
        MainService.layer.pipe(Layer.provide(dispatchLayer)),
        WorkReconciler.layer,
        ExodusRecoveryService.layer,
      ).pipe(Layer.provideMerge(services));
    }),
  ).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto)));
}

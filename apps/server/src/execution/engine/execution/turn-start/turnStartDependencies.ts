import { ContextHandoffPort } from "../../continuity/ContextHandoffPort.ts";
import { loadSegmentHandoffCompatibility } from "../../continuity/segmentHandoffCompatibility.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import {
  TurnStartContextParticipant,
  TurnStartSettlementParticipant,
} from "./turnStartParticipants.ts";
import { getExodusTurnServices } from "../../../context/turnSession.ts";
import { ExecutionSkillCatalog } from "../../../binding/skillResolution.ts";
import * as ProviderInstanceRegistry from "../../../provider/registry/ProviderInstanceRegistry.ts";
import * as ProjectService from "../../../../workspace/project/store/ProjectService.ts";
import * as ManagedProjectFolders from "../../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProviderAuthService from "../../../provider/credentials/ProviderAuthService.ts";
import { makeRestoreMissingWorktree } from "../../../../workspace/files/leases/restoreMissingWorktree.ts";
import * as EventSink from "../../commit/EventSink.ts";
import * as ContextHandoffService from "../../continuity/ContextHandoffService.ts";
import * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as ProjectionStore from "../../projection/ProjectionStore.ts";
import * as ProviderSessionManager from "../../sessions/ProviderSessionManager.ts";
import * as RunExecutionService from "../RunExecutionService.ts";
import * as RuntimePolicy from "../../projects/RuntimePolicy.ts";
import * as TurnItemPositionStore from "../../journal/TurnItemPositionStore.ts";
import {
  makeSettleRunBeforeStart,
  makeResolveStartExecutionSkills,
} from "../turnStartPreparation.ts";

export const captureTurnStartDependencies = Effect.fnUntraced(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const managedFolders = Option.getOrUndefined(
    yield* Effect.serviceOption(ManagedProjectFolders.ManagedProjectFolders),
  );
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const settlement = yield* Effect.serviceOption(TurnStartSettlementParticipant);
  // Existing standalone layers still supply SQLite and the conversation services directly.
  const settleNativeFork: TurnStartSettlementParticipant["Service"]["settleNativeFork"] =
    Option.isSome(settlement)
      ? settlement.value.settleNativeFork
      : sql === undefined
        ? () => (write) => write
        : (yield* (yield* Effect.promise(
            () => import("../../../../conversation/fork/forkNativeSettlement.ts"),
          )).makeNativeForkSettlement(eventSink)).settleNativeFork;
  const instances = yield* Effect.serviceOption(ProviderInstanceRegistry.ProviderInstanceRegistry);
  const skillCatalog = yield* ExecutionSkillCatalog;
  const exodusTurnServices = yield* getExodusTurnServices();
  const suppliedHandoffs = yield* Effect.serviceOption(ContextHandoffPort);
  const contextHandoff = Option.isSome(suppliedHandoffs)
    ? suppliedHandoffs.value
    : yield* loadSegmentHandoffCompatibility(exodusTurnServices);
  const roomReferences = yield* Effect.serviceOption(TurnStartContextParticipant);
  const roomContext: TurnStartContextParticipant["Service"] | undefined = Option.isSome(
    roomReferences,
  )
    ? roomReferences.value
    : sql === undefined
      ? undefined
      : Option.getOrUndefined(
          yield* Effect.serviceOption(
            (yield* Effect.promise(
              () => import("../../../../conversation/room/context/roomContextProvider.ts"),
            )).RoomContextProvider,
          ),
        );
  const contextHandoffService = yield* ContextHandoffService.ContextHandoffServiceV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const providerAuth = yield* ProviderAuthService.ProviderAuthService;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
  const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
  const restoreMissingWorktree = yield* makeRestoreMissingWorktree;
  const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;

  const settleRunBeforeStart = makeSettleRunBeforeStart(idAllocator, eventSink);
  const resolveStartExecutionSkills = makeResolveStartExecutionSkills(
    skillCatalog,
    instances,
    fileSystem,
    path,
  );
  return {
    eventSink,
    managedFolders,
    settleNativeFork,
    sql,
    instances,
    exodusTurnServices,
    contextHandoff,
    roomContext,
    contextHandoffService,
    idAllocator,
    fileSystem,
    path,
    projects,
    providerAuth,
    projectionStore,
    providerSessions,
    runExecution,
    runtimePolicy,
    restoreMissingWorktree,
    turnItemPositions,
    settleRunBeforeStart,
    resolveStartExecutionSkills,
  };
});

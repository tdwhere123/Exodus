import {
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  ForkUserCommands,
  RemoveRoomMemberResult,
  RoomRemoveMemberCommand,
  WorkUserCommands,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ProjectStoreV2 } from "../../orchestration-v2/projects/ProjectStore.ts";
import { RuntimePolicyV2 } from "../../orchestration-v2/projects/RuntimePolicy.ts";
import { ThreadManagementService } from "../../orchestration-v2/threads/ThreadManagementService.ts";
import { OrchestrationEventStore } from "../../persistence/OrchestrationEventStore.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { projectGrantCommandHandlers } from "../authorization/ProjectGrants.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { makeBotCommandHandlers } from "../bots/botCommands.ts";
import { chapterCommandHandlers } from "../chapters/chapterService.ts";
import { forkCommandHandlers } from "../fork/forkCommands.ts";
import { ForkService } from "../fork/forkService.ts";
import { mainCommandHandlers } from "../main/mainCommands.ts";
import { makePersonaCommandHandlers } from "../persona/PersonaCommands.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { roomCrudCommandHandlers } from "../rooms/crud/roomCrudCommands.ts";
import { dispatchStopForRemovedMember } from "../rooms/crud/roomCrudService.ts";
import { roomDeliveryCommandHandlers } from "../rooms/delivery/roomDeliveryCommands.ts";
import type { RoomRoutingError } from "../rooms/routing/roomRouting.ts";
import { interruptRemovedMemberReplies } from "../rooms/timeline/roomMemberInterrupt.ts";
import { ExodusRuntimeAdapter, MAIN_RUNTIME_COMMANDS } from "../runtime/ExodusRuntimeAdapter.ts";
import { ExecutionSkillCatalog } from "../runtime/skillResolution.ts";
import { isSegmentCommand, makeSegmentDispatch } from "../segments/segmentService.ts";
import { WorkService } from "../work/workService.ts";
import { CommandAdmission } from "./CommandAdmission.ts";

const forkCommands = new Set<string>(ForkUserCommands);
const workCommands = new Set<string>(WorkUserCommands);
const decodeRemovedRoomMember = Schema.decodeUnknownEffect(RemoveRoomMemberResult);

type CommandHandler = (
  envelope: CommandEnvelope,
) => Parameters<CommandAdmission["Service"]["admit"]>[1];

export class CommandHandlers extends Context.Reference<ReadonlyMap<string, CommandHandler>>(
  "@exodus/server/exodus/admission/CommandHandlers",
  { defaultValue: () => projectGrantCommandHandlers },
) {}

export class RoomDeliveryDispatch extends Context.Service<
  RoomDeliveryDispatch,
  {
    readonly dispatch: (envelope: CommandEnvelope) => Effect.Effect<CommandReceipt, CommandError>;
  }
>()("@exodus/server/exodus/admission/CommandDispatch/RoomDeliveryDispatch") {}

const buildRoomDeliveryRuntime = (deps: {
  readonly admission: CommandAdmission["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly threads: ThreadManagementService["Service"];
  readonly managedFolders: ManagedProjectFolders["Service"];
  readonly projectStore: ProjectStoreV2["Service"];
  readonly runtimePolicy: RuntimePolicyV2["Service"];
  readonly providerInstances: ProviderInstanceRegistry["Service"];
  readonly providerRegistry: ProviderRegistry["Service"];
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}) =>
  Layer.mergeAll(
    Layer.succeed(CommandAdmission, deps.admission),
    Layer.succeed(SqlClient.SqlClient, deps.sql),
    Layer.succeed(ThreadManagementService, deps.threads),
    Layer.succeed(ManagedProjectFolders, deps.managedFolders),
    Layer.succeed(ProjectStoreV2, deps.projectStore),
    Layer.succeed(RuntimePolicyV2, deps.runtimePolicy),
    Layer.succeed(ProviderInstanceRegistry, deps.providerInstances),
    Layer.succeed(ProviderRegistry, deps.providerRegistry),
    Layer.succeed(FileSystem.FileSystem, deps.fileSystem),
    Layer.succeed(Path.Path, deps.path),
  );

type RoomDeliveryHandler =
  typeof roomDeliveryCommandHandlers extends ReadonlyMap<string, infer H> ? H : never;

const mapRoomDispatchError = (
  error: CommandError | RoomRoutingError | { readonly _tag: "SqlError" },
): CommandError => {
  if (error._tag === "SqlError") return { _tag: "internal_fault" } as const;
  if (error._tag === "room_coordinator_unavailable") {
    return { _tag: "target_invalidated", detail: error };
  }
  if (error._tag === "room_recipient_unavailable") {
    return { _tag: "target_invalidated" } as const;
  }
  return error;
};

export const layerRoomDeliveryDispatch = Layer.effect(
  RoomDeliveryDispatch,
  Effect.gen(function* () {
    const runtime = buildRoomDeliveryRuntime({
      admission: yield* CommandAdmission,
      sql: yield* SqlClient.SqlClient,
      threads: yield* ThreadManagementService,
      managedFolders: yield* ManagedProjectFolders,
      projectStore: yield* ProjectStoreV2,
      runtimePolicy: yield* RuntimePolicyV2,
      providerInstances: yield* ProviderInstanceRegistry,
      providerRegistry: yield* ProviderRegistry,
      fileSystem: yield* FileSystem.FileSystem,
      path: yield* Path.Path,
    });
    return RoomDeliveryDispatch.of({
      dispatch: Effect.fn("ExodusCommandDispatch.roomDelivery")(function* (
        envelope: CommandEnvelope,
      ) {
        const handler = roomDeliveryCommandHandlers.get(envelope.command);
        if (handler === undefined) {
          return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
        }
        return yield* handler(envelope).pipe(
          Effect.provide(runtime),
          Effect.mapError(mapRoomDispatchError),
        );
      }),
    });
  }),
);

export const layerCommandHandlers = Layer.effect(
  CommandHandlers,
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    return new Map<string, CommandHandler>([
      ...projectGrantCommandHandlers,
      ...makePersonaCommandHandlers(documents),
      ...makeBotCommandHandlers(documents),
      ...mainCommandHandlers,
      ...chapterCommandHandlers,
      ...roomCrudCommandHandlers,
      ...forkCommandHandlers,
    ]);
  }),
);

const captureRoomRuntimeServices = Effect.gen(function* () {
  return {
    sql: Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient)),
    events: Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore)),
    threads: Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService)),
    managedFolders: Option.getOrUndefined(yield* Effect.serviceOption(ManagedProjectFolders)),
    projectStore: Option.getOrUndefined(yield* Effect.serviceOption(ProjectStoreV2)),
    runtimePolicy: Option.getOrUndefined(yield* Effect.serviceOption(RuntimePolicyV2)),
    providerInstances: Option.getOrUndefined(yield* Effect.serviceOption(ProviderInstanceRegistry)),
    providerRegistry: Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry)),
    fileSystem: Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem)),
    path: Option.getOrUndefined(yield* Effect.serviceOption(Path.Path)),
  };
});

type CapturedRoomRuntime = Effect.Success<typeof captureRoomRuntimeServices>;

const dispatchRoomDeliveryWithRuntime = (
  admission: CommandAdmission["Service"],
  roomRuntime: CapturedRoomRuntime,
  handler: RoomDeliveryHandler,
  envelope: CommandEnvelope,
): Effect.Effect<CommandReceipt, CommandError> => {
  const {
    sql,
    threads,
    managedFolders,
    projectStore,
    runtimePolicy,
    providerInstances,
    providerRegistry,
    fileSystem,
    path,
  } = roomRuntime;
  if (
    sql === undefined ||
    threads === undefined ||
    managedFolders === undefined ||
    projectStore === undefined ||
    runtimePolicy === undefined ||
    providerInstances === undefined ||
    providerRegistry === undefined ||
    fileSystem === undefined ||
    path === undefined
  ) {
    return Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const runtime = buildRoomDeliveryRuntime({
    admission,
    sql,
    threads,
    managedFolders,
    projectStore,
    runtimePolicy,
    providerInstances,
    providerRegistry,
    fileSystem,
    path,
  });
  return handler(envelope).pipe(Effect.provide(runtime), Effect.mapError(mapRoomDispatchError));
};

const interruptRemovedMemberWithRuntime = Effect.fn(
  "ExodusCommandDispatch.interruptRemovedRoomMember",
)(function* (
  roomRuntime: CapturedRoomRuntime,
  receipt: CommandReceipt & { outcome: { kind: "success" } },
) {
  const result = yield* decodeRemovedRoomMember(receipt.outcome.value).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  if (result.invalidatedBindingIds.length === 0) return;
  const { threads, events, sql } = roomRuntime;
  if (sql === undefined) return yield* Effect.fail({ _tag: "internal_fault" } as const);
  const cleanup = interruptRemovedMemberReplies({
    roomId: result.room.roomId,
    botId: result.member.botId,
    bindingIds: result.invalidatedBindingIds,
    requestId: receipt.requestId,
    ...(threads === undefined
      ? {}
      : { stopRun: (target) => dispatchStopForRemovedMember(threads, sql, target) }),
  }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
  yield* (
    events === undefined
      ? cleanup
      : cleanup.pipe(Effect.provideService(OrchestrationEventStore, events))
  ).pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const));
});

const captureForkRuntimeServices = Effect.gen(function* () {
  return {
    authorization: Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization)),
    skillCatalog: Option.getOrUndefined(yield* Effect.serviceOption(ExecutionSkillCatalog)),
  };
});

const provideForkFallbackRuntime = Effect.fn("ExodusCommandDispatch.provideForkFallbackRuntime")((
  write: Parameters<CommandAdmission["Service"]["admit"]>[1],
  roomRuntime: CapturedRoomRuntime,
  forkRuntime: Effect.Success<typeof captureForkRuntimeServices>,
) => {
  let next = write;
  if (forkRuntime.authorization !== undefined) {
    next = next.pipe(Effect.provideService(SourceAuthorization, forkRuntime.authorization));
  }
  if (roomRuntime.providerRegistry !== undefined) {
    next = next.pipe(Effect.provideService(ProviderRegistry, roomRuntime.providerRegistry));
  }
  if (roomRuntime.providerInstances !== undefined) {
    next = next.pipe(
      Effect.provideService(ProviderInstanceRegistry, roomRuntime.providerInstances),
    );
  }
  if (roomRuntime.runtimePolicy !== undefined) {
    next = next.pipe(Effect.provideService(RuntimePolicyV2, roomRuntime.runtimePolicy));
  }
  if (roomRuntime.managedFolders !== undefined) {
    next = next.pipe(Effect.provideService(ManagedProjectFolders, roomRuntime.managedFolders));
  }
  if (roomRuntime.fileSystem !== undefined) {
    next = next.pipe(Effect.provideService(FileSystem.FileSystem, roomRuntime.fileSystem));
  }
  if (roomRuntime.path !== undefined) {
    next = next.pipe(Effect.provideService(Path.Path, roomRuntime.path));
  }
  if (forkRuntime.skillCatalog !== undefined) {
    next = next.pipe(Effect.provideService(ExecutionSkillCatalog, forkRuntime.skillCatalog));
  }
  return next;
});

export const makeCommandDispatch = Effect.fn("ExodusCommandDispatch.make")(function* () {
  const handlers = yield* CommandHandlers;
  const admission = yield* CommandAdmission;
  const adapter = Option.getOrUndefined(yield* Effect.serviceOption(ExodusRuntimeAdapter));
  const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkService));
  const fork = Option.getOrUndefined(yield* Effect.serviceOption(ForkService));
  const roomDelivery = Option.getOrUndefined(yield* Effect.serviceOption(RoomDeliveryDispatch));
  const dispatchSegment = yield* makeSegmentDispatch();
  const roomRuntime = yield* captureRoomRuntimeServices;
  const forkRuntime = yield* captureForkRuntimeServices;

  return Effect.fn("ExodusCommandDispatch.dispatch")(function* (envelope: CommandEnvelope) {
    if (fork !== undefined && forkCommands.has(envelope.command)) {
      return yield* fork.dispatch(envelope);
    }
    if (work !== undefined && workCommands.has(envelope.command)) {
      return yield* work.dispatch(envelope);
    }
    if (isSegmentCommand(envelope.command)) {
      return yield* dispatchSegment(envelope);
    }
    const roomDeliveryHandler = roomDeliveryCommandHandlers.get(envelope.command);
    if (roomDeliveryHandler !== undefined) {
      if (roomDelivery !== undefined) {
        return yield* roomDelivery.dispatch(envelope);
      }
      return yield* dispatchRoomDeliveryWithRuntime(
        admission,
        roomRuntime,
        roomDeliveryHandler,
        envelope,
      );
    }
    if (forkCommands.has(envelope.command)) {
      const forkHandler =
        handlers.get(envelope.command) ?? forkCommandHandlers.get(envelope.command);
      if (forkHandler === undefined) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
      return yield* admission.admit(
        envelope,
        Effect.suspend(() =>
          provideForkFallbackRuntime(forkHandler(envelope), roomRuntime, forkRuntime),
        ),
      );
    }
    const handler = handlers.get(envelope.command);
    if (handler !== undefined) {
      const receipt = yield* admission.admit(
        envelope,
        Effect.suspend(() => handler(envelope)),
      );
      if (envelope.command === RoomRemoveMemberCommand && receipt.outcome.kind === "success") {
        yield* interruptRemovedMemberWithRuntime(roomRuntime, {
          ...receipt,
          outcome: receipt.outcome,
        });
      }
      return receipt;
    }
    if (adapter !== undefined && MAIN_RUNTIME_COMMANDS.has(envelope.command)) {
      return yield* adapter.dispatchMainCommand(envelope);
    }
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  });
});

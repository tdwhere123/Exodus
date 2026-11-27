import {
  AutomationHumanCommands,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  DisclosureHumanCommands,
  ForkUserCommands,
  LifecycleUserCommands,
  ObservationHumanCommands,
  ReceiptId,
  RemoveRoomMemberResult,
  type RequestId,
  RichViewActionCommand,
  RichViewActionCommandPayload,
  type RichViewActionError,
  RichViewActionReceipt,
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
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../authorization/HumanPrincipal.ts";
import { dispatchDisclosureCommand } from "../authorization/sourceDisclosureStore.ts";
import { makeBotCommandHandlers } from "../bots/botCommands.ts";
import { chapterCommandHandlers } from "../chapters/chapterService.ts";
import { ForkService } from "../fork/forkService.ts";
import { LifecycleService } from "../lifecycle/lifecycleService.ts";
import { AutomationGrants } from "../observation/automationGrants.ts";
import { makePersonaCommandHandlers } from "../persona/PersonaCommands.ts";
import { PersonaDocuments } from "../persona/PersonaDocuments.ts";
import { RichContentService } from "../rich-content/richContentService.ts";
import { roomCrudCommandHandlers } from "../rooms/crud/roomCrudCommands.ts";
import { dispatchStopForRemovedMember } from "../rooms/crud/roomCrudService.ts";
import { roomDeliveryCommandHandlers } from "../rooms/delivery/roomDeliveryCommands.ts";
import type { RoomRoutingError } from "../rooms/routing/roomRouting.ts";
import { interruptRemovedMemberReplies } from "../rooms/timeline/roomMemberInterrupt.ts";
import { ExodusRuntimeAdapter, MAIN_RUNTIME_COMMANDS } from "../runtime/ExodusRuntimeAdapter.ts";
import { isSegmentCommand, makeSegmentDispatch } from "../segments/segmentService.ts";
import { WorkService } from "../work/workService.ts";
import { CommandAdmission } from "./CommandAdmission.ts";

const forkCommands = new Set<string>(ForkUserCommands);
const lifecycleCommands = new Set<string>(LifecycleUserCommands);
const workCommands = new Set<string>(WorkUserCommands);
const automationHumanCommands = new Set<string>(AutomationHumanCommands);
const disclosureHumanCommands = new Set<string>(DisclosureHumanCommands);
const observationHumanCommands = new Set<string>(ObservationHumanCommands);
const decodeRemovedRoomMember = Schema.decodeUnknownEffect(RemoveRoomMemberResult);
const decodeRichViewActionPayload = Schema.decodeUnknownEffect(RichViewActionCommandPayload, {
  onExcessProperty: "error",
});
const encodeRichViewActionReceipt = Schema.encodeSync(RichViewActionReceipt);

const mapRichViewActionError =
  (requestId: RequestId) =>
  (error: RichViewActionError): CommandError => {
    switch (error._tag) {
      case "version_conflict":
        return {
          _tag: "version_conflict",
          expectedVersion: error.expectedVersion,
          actualVersion: error.actualVersion,
        };
      case "view_invalidated":
        return {
          _tag: "target_invalidated",
          detail: {
            _tag: "rich_view_invalidated",
            viewId: error.viewId,
            reason: error.reason,
          },
        };
      case "permission_denied":
        return {
          _tag: "permission_denied",
          detail: {
            _tag: "rich_view_permission_denied",
            viewId: error.viewId,
            reason: error.reason,
          },
        };
      case "duplicate_action":
      case "action_payload_conflict":
        return {
          _tag: "request_conflict",
          requestId,
          detail: {
            _tag: "rich_view_action_conflict",
            actionId: error.actionId,
            viewId: error.viewId,
          },
        };
      case "invalid_action":
        return {
          _tag: "configuration_unavailable",
          detail: {
            _tag: "rich_view_invalid_action",
            viewId: error.viewId,
            componentId: error.componentId,
            reason: error.reason,
          },
        };
      case "internal_fault":
        return error;
    }
  };

type Admission = Effect.Effect<CommandReceipt, CommandError>;
type CommandHandler = ((
  envelope: CommandEnvelope,
) => Parameters<CommandAdmission["Service"]["admit"]>[1]) & {
  readonly prepare?: (
    envelope: CommandEnvelope,
    use: Admission,
  ) => Effect.Effect<CommandReceipt, CommandError, SqlClient.SqlClient>;
};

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
    const runtime = Layer.mergeAll(
      Layer.succeed(CommandAdmission, yield* CommandAdmission),
      Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient),
      Layer.succeed(ThreadManagementService, yield* ThreadManagementService),
      Layer.succeed(ManagedProjectFolders, yield* ManagedProjectFolders),
      Layer.succeed(ProjectStoreV2, yield* ProjectStoreV2),
      Layer.succeed(RuntimePolicyV2, yield* RuntimePolicyV2),
      Layer.succeed(ProviderInstanceRegistry, yield* ProviderInstanceRegistry),
      Layer.succeed(ProviderRegistry, yield* ProviderRegistry),
      Layer.succeed(FileSystem.FileSystem, yield* FileSystem.FileSystem),
      Layer.succeed(Path.Path, yield* Path.Path),
    );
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
      ...chapterCommandHandlers,
      ...roomCrudCommandHandlers,
    ]);
  }),
);

interface RemovalCleanupServices {
  readonly sql: SqlClient.SqlClient | undefined;
  readonly events: OrchestrationEventStore["Service"] | undefined;
  readonly threads: ThreadManagementService["Service"] | undefined;
}

const interruptRemovedMemberWithRuntime = Effect.fn(
  "ExodusCommandDispatch.interruptRemovedRoomMember",
)(function* (
  cleanupServices: RemovalCleanupServices,
  receipt: CommandReceipt & { outcome: { kind: "success" } },
) {
  const result = yield* decodeRemovedRoomMember(receipt.outcome.value).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  if (result.invalidatedBindingIds.length === 0) return;
  const { threads, events, sql } = cleanupServices;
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

const dispatchObservationHumanCommand = Effect.fn("ExodusCommandDispatch.observationHuman")(
  function* (input: {
    readonly envelope: CommandEnvelope;
    readonly principal: VerifiedHumanPrincipal | undefined;
    readonly admission: CommandAdmission["Service"];
    readonly automationGrants: AutomationGrants["Service"] | undefined;
    readonly sql: SqlClient.SqlClient | undefined;
    readonly events: OrchestrationEventStore["Service"] | undefined;
  }): Effect.fn.Return<CommandReceipt, CommandError> {
    if (!isVerifiedHumanOperatePrincipal(input.principal)) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (automationHumanCommands.has(input.envelope.command)) {
      return yield* input.automationGrants === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : input.automationGrants.dispatchCommand(input.envelope);
    }
    if (disclosureHumanCommands.has(input.envelope.command)) {
      if (input.sql === undefined) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
      const dispatched = dispatchDisclosureCommand(input.envelope).pipe(
        Effect.provideService(CommandAdmission, input.admission),
        Effect.provideService(SqlClient.SqlClient, input.sql),
      );
      return yield* input.events === undefined
        ? dispatched
        : dispatched.pipe(Effect.provideService(OrchestrationEventStore, input.events));
    }
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  },
);

export const makeCommandDispatch = Effect.fn("ExodusCommandDispatch.make")(function* (
  principal?: VerifiedHumanPrincipal,
) {
  const handlers = yield* CommandHandlers;
  const admission = yield* CommandAdmission;
  const adapter = Option.getOrUndefined(yield* Effect.serviceOption(ExodusRuntimeAdapter));
  const work = Option.getOrUndefined(yield* Effect.serviceOption(WorkService));
  const fork = Option.getOrUndefined(yield* Effect.serviceOption(ForkService));
  const lifecycle = Option.getOrUndefined(yield* Effect.serviceOption(LifecycleService));
  const automationGrants = Option.getOrUndefined(yield* Effect.serviceOption(AutomationGrants));
  const roomDelivery = Option.getOrUndefined(yield* Effect.serviceOption(RoomDeliveryDispatch));
  const richContent = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
  const dispatchSegment = yield* makeSegmentDispatch();
  const removalCleanup: RemovalCleanupServices = {
    sql: Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient)),
    events: Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore)),
    threads: Option.getOrUndefined(yield* Effect.serviceOption(ThreadManagementService)),
  };

  return Effect.fn("ExodusCommandDispatch.dispatch")(function* (
    envelope: CommandEnvelope,
    callOptions?: { readonly principal?: VerifiedHumanPrincipal },
  ) {
    const effectivePrincipal = callOptions?.principal ?? principal;
    if (lifecycleCommands.has(envelope.command)) {
      return yield* lifecycle === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : lifecycle.dispatch(envelope);
    }
    if (forkCommands.has(envelope.command)) {
      return yield* fork === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : fork.dispatch(envelope);
    }
    if (work !== undefined && workCommands.has(envelope.command)) {
      return yield* work.dispatch(envelope);
    }
    if (observationHumanCommands.has(envelope.command)) {
      return yield* dispatchObservationHumanCommand({
        envelope,
        principal: effectivePrincipal,
        admission,
        automationGrants,
        sql: removalCleanup.sql,
        events: removalCleanup.events,
      });
    }
    if (isSegmentCommand(envelope.command)) {
      return yield* dispatchSegment(envelope);
    }
    if (envelope.command === RichViewActionCommand) {
      if (richContent === undefined) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
      const payload = yield* decodeRichViewActionPayload(envelope.payload).pipe(
        Effect.mapError(() => ({ _tag: "configuration_unavailable" }) as const),
      );
      if (
        envelope.expectedVersion !== null &&
        envelope.expectedVersion !== payload.envelope.sourceVersion
      ) {
        return yield* Effect.fail({
          _tag: "version_conflict",
          expectedVersion: envelope.expectedVersion,
          actualVersion: payload.envelope.sourceVersion,
        } as const);
      }
      const actionReceipt = yield* richContent
        .submitAction({
          envelope: payload.envelope,
          ...(effectivePrincipal === undefined ? {} : { principal: effectivePrincipal }),
        })
        .pipe(Effect.mapError(mapRichViewActionError(envelope.requestId)));
      return {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make(actionReceipt.actionId),
        outcome: {
          kind: "success",
          value: encodeRichViewActionReceipt(actionReceipt) as CommandEnvelope["payload"],
        },
        createdAt: actionReceipt.acceptedAt,
      } satisfies CommandReceipt;
    }
    if (roomDeliveryCommandHandlers.has(envelope.command)) {
      return yield* roomDelivery === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : roomDelivery.dispatch(envelope);
    }
    const handler = handlers.get(envelope.command);
    if (handler !== undefined) {
      const { prepare } = handler;
      const receipt = yield* admission.admit(
        envelope,
        Effect.suspend(() => handler(envelope)),
        undefined,
        prepare === undefined ? undefined : (use) => prepare(envelope, use),
      );
      if (envelope.command === RoomRemoveMemberCommand && receipt.outcome.kind === "success") {
        yield* interruptRemovedMemberWithRuntime(removalCleanup, {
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

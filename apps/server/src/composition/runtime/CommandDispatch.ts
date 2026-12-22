import { AutomationHumanCommands, DisclosureHumanCommands } from "@exodus/contracts/automation";
import {
  BotUserCommands,
  ManageSkillPackageCommand,
  EditAboutMeCommand,
  LifecycleUserCommands,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
} from "@exodus/contracts/bot";
import {
  ChapterCreateMarkCommand,
  ChapterDeleteMarkCommand,
  ChapterRenameMarkCommand,
  ConversationReadCursorUserCommands,
  ForkUserCommands,
  MainSendCommand,
  RemoveRoomMemberResult,
  RoomCancelDeliveryCommand,
  RoomClearMemberQueueCommand,
  RoomCrudCommands,
  RoomRemoveMemberCommand,
  RoomResumeMemberQueueCommand,
  RoomRetryDeliveryCommand,
  RoomSendMessageCommand,
  RoomStopMemberRunCommand,
} from "@exodus/contracts/conversation";
import {
  commandRequiresHumanPrincipal,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import { CommandDispatcher } from "../../protocol/command/CommandDispatcher.ts";
import {
  ApproveProjectGrantRequestCommand,
  AuthSettingsWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  GrantBotProjectCommand,
  RevokeBotProjectCommand,
  type ApproveProjectGrantRequestResult,
} from "@exodus/contracts/access";
import { ObservationHumanCommands } from "@exodus/contracts/observation";
import { ReceiptId, RequestId } from "@exodus/contracts/protocol/identity";
import {
  RichViewActionCommand,
  RichViewActionCommandPayload,
  type RichViewActionError,
} from "@exodus/contracts/content";
import { WorkUserCommands } from "@exodus/contracts/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ProjectStoreV2 } from "../../workspace/project/store/ProjectStore.ts";
import { ExecutionPolicy } from "../../execution/binding/executionStart.ts";
import { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import { OrchestrationEventStore } from "../../platform/sqlite/OrchestrationEventStore.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import {
  buildProjectGrantCommandWrite,
  type ProjectGrantCommandTag,
} from "../../access/project-grants/ProjectGrants.ts";
import {
  isProjectGrantRequestCommand,
  makeProjectGrantRequestDispatch,
  type ProjectGrantRequestCommandTag,
} from "./projectGrantRequestCommands.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { dispatchDisclosureCommand } from "../../access/disclosure/sourceDisclosureStore.ts";
import {
  buildBotCommandWrite,
  prepareBotCommand,
  type BotCommandTag,
} from "../../bot/identity/botCommands.ts";
import {
  buildChapterCommandWrite,
  type ChapterCommandTag,
} from "../../conversation/chapter/chapterService.ts";
import {
  buildReadCursorCommandWrite,
  type ReadCursorCommandTag,
} from "../../conversation/read-cursor/readCursorCommands.ts";
import { ForkService, type ForkCommandTag } from "../../conversation/fork/forkService.ts";
import {
  LifecycleService,
  type LifecycleCommandTag,
} from "../../bot/lifecycle/lifecycleService.ts";
import {
  AutomationGrants,
  type AutomationGrantCommandTag,
} from "../../automation/grant/automationGrants.ts";
import {
  ObservationCrud,
  ObservationCrudCommands,
  type ObservationCrudCommandTag,
} from "../../automation/rule/observationCrudService.ts";
import {
  buildPersonaCommandWrite,
  preparePersonaCommand,
  type PersonaCommandTag,
} from "../../bot/persona/service/PersonaCommands.ts";
import { PersonaDocuments } from "../../bot/persona/storage/PersonaDocuments.ts";
import { RichContentService } from "../../content/rich/richContentService.ts";
import { ExecutionOutbox } from "../../execution/outbox/EffectOutbox.ts";
import {
  buildRoomCrudCommandWrite,
  type RoomCrudCommandTag,
} from "../../conversation/room/crud/roomCrudCommands.ts";
import { dispatchStopForRemovedMember } from "../../conversation/room/crud/roomCrudService.ts";
import {
  dispatchRoomDeliveryCommand,
  type RoomDeliveryCommandTag,
} from "../../conversation/room/delivery/roomDeliveryCommands.ts";
import type { RoomRoutingError } from "../../conversation/room/routing/roomRouting.ts";
import { interruptRemovedMemberReplies } from "../../conversation/room/timeline/roomMemberInterrupt.ts";
import {
  ExodusRuntimeAdapter,
  MAIN_RUNTIME_COMMANDS,
  type MainRuntimeCommandTag,
} from "../../conversation/main/ExodusRuntimeAdapter.ts";
import {
  isSegmentCommand,
  makeSegmentDispatch,
  type SegmentDispatchCommandTag,
} from "../../conversation/segment/segmentService.ts";
import { WorkService, type WorkCommandTag } from "../../work/item/workService.ts";
import { CommandAdmission, type CommandWrite } from "../../execution/binding/CommandAdmission.ts";

const forkCommands = new Set<string>(ForkUserCommands);
const readCursorCommands = new Set<string>(ConversationReadCursorUserCommands);
const lifecycleCommands = new Set<string>(LifecycleUserCommands);
const workCommands = new Set<string>(WorkUserCommands);
type ObservationHumanCommandTag = (typeof ObservationHumanCommands)[number];
const observationCrudCommands = new Set<string>(ObservationCrudCommands);
const automationHumanCommands = new Set<string>(AutomationHumanCommands);
const disclosureHumanCommands = new Set<string>(DisclosureHumanCommands);
const observationHumanCommands = new Set<string>(ObservationHumanCommands);
const roomDeliveryCommands = new Set<string>([
  RoomSendMessageCommand,
  RoomRetryDeliveryCommand,
  RoomCancelDeliveryCommand,
  RoomStopMemberRunCommand,
  RoomResumeMemberQueueCommand,
  RoomClearMemberQueueCommand,
]);

const isForkCommand = (command: ExodusCommandTag): command is ForkCommandTag =>
  forkCommands.has(command);
const isReadCursorCommand = (command: ExodusCommandTag): command is ReadCursorCommandTag =>
  readCursorCommands.has(command);
const isLifecycleCommand = (command: ExodusCommandTag): command is LifecycleCommandTag =>
  lifecycleCommands.has(command);
const isWorkCommand = (command: ExodusCommandTag): command is WorkCommandTag =>
  workCommands.has(command);
const isAutomationHumanCommand = (
  command: ExodusCommandTag,
): command is AutomationGrantCommandTag => automationHumanCommands.has(command);
const isDisclosureHumanCommand = (
  command: ExodusCommandTag,
): command is (typeof DisclosureHumanCommands)[number] => disclosureHumanCommands.has(command);
const isObservationHumanCommand = (
  command: ExodusCommandTag,
): command is ObservationHumanCommandTag => observationHumanCommands.has(command);
const isRoomDeliveryCommand = (command: ExodusCommandTag): command is RoomDeliveryCommandTag =>
  roomDeliveryCommands.has(command);
const isMainRuntimeCommand = (command: ExodusCommandTag): command is MainRuntimeCommandTag =>
  MAIN_RUNTIME_COMMANDS.has(command);

const decodeRemovedRoomMember = Schema.decodeUnknownEffect(RemoveRoomMemberResult);
const decodeRichViewActionPayload = Schema.decodeUnknownEffect(RichViewActionCommandPayload);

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

type Admission<K extends ExodusCommandTag = ExodusCommandTag> = Effect.Effect<
  CommandReceipt<K>,
  CommandError
>;
type CommandHandler = ((envelope: CommandEnvelope) => CommandWrite<ExodusCommandTag>) & {
  readonly prepare?: (
    envelope: CommandEnvelope,
    use: Admission,
  ) => Effect.Effect<CommandReceipt, CommandError, SqlClient.SqlClient>;
};

const bindCommandHandler = <K extends ExodusCommandTag>(
  command: K,
  handle: (envelope: CommandEnvelope<K>) => CommandWrite<K>,
  prepare?: (
    envelope: CommandEnvelope<K>,
    commit: Effect.Effect<CommandReceipt<K>, CommandError>,
  ) => Effect.Effect<CommandReceipt<K>, CommandError, SqlClient.SqlClient>,
): readonly [string, CommandHandler] => [
  command,
  Object.assign(
    (envelope: CommandEnvelope) => handle(envelope as CommandEnvelope<K>) as CommandWrite,
    prepare === undefined
      ? {}
      : {
          prepare: (envelope: CommandEnvelope, use: Admission) =>
            prepare(
              envelope as CommandEnvelope<K>,
              use as Effect.Effect<CommandReceipt<K>, CommandError>,
            ) as Effect.Effect<CommandReceipt, CommandError, SqlClient.SqlClient>,
        },
  ),
];

const buildProjectGrantHandlerEntries = (): ReadonlyArray<readonly [string, CommandHandler]> =>
  (
    [
      GrantBotProjectCommand,
      RevokeBotProjectCommand,
    ] satisfies ReadonlyArray<ProjectGrantCommandTag>
  ).map((command) =>
    bindCommandHandler(command, (envelope) => buildProjectGrantCommandWrite(envelope)),
  );

export class CommandHandlers extends Context.Reference<ReadonlyMap<string, CommandHandler>>(
  "@exodus/server/composition/runtime/CommandDispatch/CommandHandlers",
  { defaultValue: () => new Map(buildProjectGrantHandlerEntries()) },
) {}

export class RoomDeliveryDispatch extends Context.Service<
  RoomDeliveryDispatch,
  {
    readonly dispatch: <K extends RoomDeliveryCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
  }
>()("@exodus/server/composition/runtime/CommandDispatch/RoomDeliveryDispatch") {}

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
      Layer.succeed(ServerSettingsService, yield* ServerSettingsService),
      Layer.succeed(CommandAdmission, yield* CommandAdmission),
      Layer.succeed(SqlClient.SqlClient, yield* SqlClient.SqlClient),
      Layer.succeed(BindingExecution, yield* BindingExecution),
      Layer.succeed(ManagedProjectFolders, yield* ManagedProjectFolders),
      Layer.succeed(ProjectStoreV2, yield* ProjectStoreV2),
      Layer.succeed(ExecutionPolicy, yield* ExecutionPolicy),
      Layer.succeed(ProviderInstanceRegistry, yield* ProviderInstanceRegistry),
      Layer.succeed(ProviderRegistry, yield* ProviderRegistry),
      Layer.succeed(FileSystem.FileSystem, yield* FileSystem.FileSystem),
      Layer.succeed(Path.Path, yield* Path.Path),
    );
    const dispatchRoomImpl = Effect.fn("ExodusCommandDispatch.roomDelivery")(function* (
      envelope: CommandEnvelope<RoomDeliveryCommandTag>,
    ): Effect.fn.Return<CommandReceipt<RoomDeliveryCommandTag>, CommandError> {
      return yield* dispatchRoomDeliveryCommand(envelope).pipe(
        Effect.provide(runtime),
        Effect.mapError(mapRoomDispatchError),
      );
    });
    function dispatchRoom<K extends RoomDeliveryCommandTag>(
      envelope: CommandEnvelope<K>,
    ): Effect.Effect<CommandReceipt<K>, CommandError>;
    function dispatchRoom(envelope: CommandEnvelope<RoomDeliveryCommandTag>) {
      return dispatchRoomImpl(envelope);
    }
    return RoomDeliveryDispatch.of({
      dispatch: dispatchRoom,
    });
  }),
);

export const layerCommandHandlers = Layer.effect(
  CommandHandlers,
  Effect.gen(function* () {
    const documents = yield* PersonaDocuments;
    const prepareBot = prepareBotCommand(documents);
    const preparePersona = preparePersonaCommand(documents);
    return new Map<string, CommandHandler>([
      ...buildProjectGrantHandlerEntries(),
      ...(
        [
          EditAboutMeCommand,
          RevertPersonaDocumentCommand,
          ResetPersonaDocumentCommand,
        ] satisfies ReadonlyArray<PersonaCommandTag>
      ).map((command) =>
        bindCommandHandler(
          command,
          (envelope) => buildPersonaCommandWrite(documents, envelope),
          command === RevertPersonaDocumentCommand
            ? undefined
            : (envelope, commit) => preparePersona(envelope, commit),
        ),
      ),
      ...(BotUserCommands as ReadonlyArray<BotCommandTag>).map((command) =>
        bindCommandHandler(
          command,
          (envelope) => buildBotCommandWrite(documents, envelope),
          command === "bot.create" || command === "bot.batchRetryFailed"
            ? (envelope, commit) => prepareBot(envelope, commit)
            : undefined,
        ),
      ),
      ...(
        [
          ChapterCreateMarkCommand,
          ChapterRenameMarkCommand,
          ChapterDeleteMarkCommand,
        ] satisfies ReadonlyArray<ChapterCommandTag>
      ).map((command) =>
        bindCommandHandler(command, (envelope) => buildChapterCommandWrite(envelope)),
      ),
      ...(RoomCrudCommands as ReadonlyArray<RoomCrudCommandTag>).map((command) =>
        bindCommandHandler(command, (envelope) => buildRoomCrudCommandWrite(envelope)),
      ),
    ]);
  }),
);

interface RemovalCleanupServices {
  readonly sql: SqlClient.SqlClient | undefined;
  readonly events: OrchestrationEventStore["Service"] | undefined;
  readonly threads: BindingExecution["Service"] | undefined;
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
    readonly envelope: CommandEnvelope<ObservationHumanCommandTag>;
    readonly admission: CommandAdmission["Service"];
    readonly automationGrants: AutomationGrants["Service"] | undefined;
    readonly observationCrud: ObservationCrud["Service"] | undefined;
    readonly sql: SqlClient.SqlClient | undefined;
    readonly events: OrchestrationEventStore["Service"] | undefined;
  }): Effect.fn.Return<CommandReceipt<ObservationHumanCommandTag>, CommandError> {
    if (observationCrudCommands.has(input.envelope.command)) {
      return yield* input.observationCrud === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : input.observationCrud.dispatchCommand(
            input.envelope as CommandEnvelope<ObservationCrudCommandTag>,
          );
    }
    if (isAutomationHumanCommand(input.envelope.command)) {
      return yield* input.automationGrants === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : input.automationGrants.dispatchCommand(
            input.envelope as CommandEnvelope<AutomationGrantCommandTag>,
          );
    }
    if (isDisclosureHumanCommand(input.envelope.command)) {
      if (input.sql === undefined) {
        return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
      const dispatched = dispatchDisclosureCommand(
        input.envelope as CommandEnvelope<(typeof DisclosureHumanCommands)[number]>,
      ).pipe(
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

const dispatchRichViewAction = Effect.fn("ExodusCommandDispatch.richViewAction")(function* (
  richContent: RichContentService["Service"] | undefined,
  envelope: CommandEnvelope<typeof RichViewActionCommand>,
  continuationOutbox: ExecutionOutbox["Service"] | undefined,
  principal: VerifiedHumanPrincipal | undefined,
): Effect.fn.Return<CommandReceipt<typeof RichViewActionCommand>, CommandError> {
  if (richContent === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const payload = yield* decodeRichViewActionPayload(envelope.payload).pipe(
    Effect.mapError(() => ({ _tag: "configuration_unavailable" }) as const),
  );
  if (payload.envelope.actionKind === "continue" && !isVerifiedHumanOperatePrincipal(principal)) {
    return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  if (payload.envelope.actionKind === "continue" && continuationOutbox === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  }
  const actionReceipt = yield* richContent
    .submitAction({
      ...(continuationOutbox === undefined
        ? {}
        : {
            scheduleContinuation: (entry) =>
              continuationOutbox
                .enqueue([entry])
                .pipe(Effect.mapError(() => ({ _tag: "internal_fault" }) as const)),
          }),
      envelope: payload.envelope,
      ...(principal === undefined ? {} : { principal }),
    })
    .pipe(Effect.mapError(mapRichViewActionError(envelope.requestId)));
  if (actionReceipt.continuation !== null && continuationOutbox !== undefined) {
    yield* continuationOutbox.notifyAvailable();
  }
  return {
    requestId: envelope.requestId,
    receiptId: ReceiptId.make(actionReceipt.actionId),
    command: RichViewActionCommand,
    outcome: { kind: "success", value: actionReceipt },
    createdAt: actionReceipt.acceptedAt,
  };
});

const triggerApprovedProjectAccessContinuation = Effect.fn(
  "ExodusCommandDispatch.continueApprovedProjectAccess",
)(function* (adapter: ExodusRuntimeAdapter["Service"], approved: ApproveProjectGrantRequestResult) {
  const requestedPath = approved.request.requestedWorkspaceRoot?.trim() ?? "";
  const folder = requestedPath
    ? requestedPath
        .replace(/[/\\]+$/, "")
        .split(/[/\\]/)
        .pop() || requestedPath
    : "the requested folder";
  const level = approved.grant.access === "work" ? "read & write" : "read-only";
  const reason = approved.request.reason?.trim() ?? "";
  const reasonNote = reason.length > 0 ? ` (${reason.slice(0, 240)})` : "";
  yield* adapter
    .dispatchMainCommand({
      requestId: RequestId.make(`project-access-continue:${approved.request.requestId}`),
      expectedVersion: null,
      command: MainSendCommand,
      payload: {
        botId: approved.request.botId,
        text: `Approved ${level} access to ${folder}${reasonNote}. Please continue.`,
      },
    })
    .pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Approved project access continuation could not start automatically", {
          requestId: approved.request.requestId,
          cause,
        }),
      ),
    );
});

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
  const observationCrud = Option.getOrUndefined(yield* Effect.serviceOption(ObservationCrud));
  const roomDelivery = Option.getOrUndefined(yield* Effect.serviceOption(RoomDeliveryDispatch));
  const richContent = Option.getOrUndefined(yield* Effect.serviceOption(RichContentService));
  const continuationOutbox = Option.getOrUndefined(yield* Effect.serviceOption(ExecutionOutbox));
  const dispatchSegment = yield* makeSegmentDispatch();
  const dispatchProjectGrantRequest = yield* makeProjectGrantRequestDispatch();
  const removalCleanup: RemovalCleanupServices = {
    sql: Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient)),
    events: Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore)),
    threads: Option.getOrUndefined(yield* Effect.serviceOption(BindingExecution)),
  };

  const dispatchImpl = Effect.fn("ExodusCommandDispatch.dispatch")(function* (
    envelope: CommandEnvelope,
    callOptions?: { readonly principal?: VerifiedHumanPrincipal },
  ): Effect.fn.Return<CommandReceipt, CommandError> {
    const effectivePrincipal = callOptions?.principal ?? principal;
    if (
      envelope.command === MainSendCommand &&
      "editorDisclosure" in envelope.payload &&
      (!isVerifiedHumanOperatePrincipal(effectivePrincipal) ||
        !effectivePrincipal.scopes.includes(AuthFilesystemReadScope) ||
        (envelope.payload.editorDisclosure &&
          typeof envelope.payload.editorDisclosure === "object" &&
          "replaceSelection" in envelope.payload.editorDisclosure &&
          !effectivePrincipal.scopes.includes(AuthFilesystemWriteScope)))
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (
      commandRequiresHumanPrincipal(envelope.command) &&
      !isVerifiedHumanOperatePrincipal(effectivePrincipal)
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (
      envelope.command === ManageSkillPackageCommand &&
      !effectivePrincipal?.scopes.includes(AuthSettingsWriteScope)
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (isProjectGrantRequestCommand(envelope.command)) {
      const receipt = yield* dispatchProjectGrantRequest(
        envelope as CommandEnvelope<ProjectGrantRequestCommandTag>,
      );
      if (
        adapter !== undefined &&
        receipt.command === ApproveProjectGrantRequestCommand &&
        receipt.outcome.kind === "success" &&
        "grant" in receipt.outcome.value &&
        receipt.outcome.value.request.targetKind === "project_access" &&
        receipt.outcome.value.resumedSegmentBindingId !== null &&
        receipt.outcome.value.request.conversationId !== null
      ) {
        yield* triggerApprovedProjectAccessContinuation(adapter, receipt.outcome.value);
      }
      return receipt;
    }
    if (isLifecycleCommand(envelope.command)) {
      return yield* lifecycle === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : lifecycle.dispatch(envelope as CommandEnvelope<LifecycleCommandTag>);
    }
    if (isForkCommand(envelope.command)) {
      return yield* fork === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : fork.dispatch(envelope as CommandEnvelope<ForkCommandTag>);
    }
    if (work !== undefined && isWorkCommand(envelope.command)) {
      return yield* work.dispatch(envelope as CommandEnvelope<WorkCommandTag>);
    }
    if (isObservationHumanCommand(envelope.command)) {
      return yield* dispatchObservationHumanCommand({
        envelope: envelope as CommandEnvelope<ObservationHumanCommandTag>,
        admission,
        automationGrants,
        observationCrud,
        sql: removalCleanup.sql,
        events: removalCleanup.events,
      });
    }
    if (isSegmentCommand(envelope.command)) {
      return yield* dispatchSegment(envelope as CommandEnvelope<SegmentDispatchCommandTag>);
    }
    if (envelope.command === RichViewActionCommand) {
      return yield* dispatchRichViewAction(
        richContent,
        envelope,
        continuationOutbox,
        effectivePrincipal,
      );
    }
    if (isRoomDeliveryCommand(envelope.command)) {
      return yield* roomDelivery === undefined
        ? Effect.fail({ _tag: "configuration_unavailable" } as const)
        : roomDelivery.dispatch(envelope as CommandEnvelope<RoomDeliveryCommandTag>);
    }
    if (isReadCursorCommand(envelope.command)) {
      return yield* admission.admit(
        envelope,
        buildReadCursorCommandWrite(envelope as CommandEnvelope<ReadCursorCommandTag>, {
          fallbackDeviceSource: effectivePrincipal?.sessionId,
        }),
      );
    }
    const handler = handlers.get(envelope.command);
    if (handler !== undefined) {
      const { prepare } = handler;
      const receipt = yield* admission.admit(
        envelope as CommandEnvelope,
        Effect.suspend(() => handler(envelope)),
        undefined,
        prepare === undefined ? undefined : (use) => prepare(envelope, use as Admission),
      );
      if (receipt.command === RoomRemoveMemberCommand && receipt.outcome.kind === "success") {
        yield* interruptRemovedMemberWithRuntime(removalCleanup, {
          ...receipt,
          outcome: receipt.outcome,
        });
      }
      return receipt;
    }
    if (adapter !== undefined && isMainRuntimeCommand(envelope.command)) {
      return yield* adapter.dispatchMainCommand(envelope as CommandEnvelope<MainRuntimeCommandTag>);
    }
    return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
  });

  function dispatch<K extends ExodusCommandTag>(
    envelope: CommandEnvelope<K>,
    callOptions?: { readonly principal?: VerifiedHumanPrincipal },
  ): Effect.Effect<CommandReceipt<K>, CommandError>;
  function dispatch(
    envelope: CommandEnvelope,
    callOptions?: { readonly principal?: VerifiedHumanPrincipal },
  ) {
    return dispatchImpl(envelope, callOptions);
  }
  return dispatch;
});

export const layerCommandDispatcher = Layer.effect(
  CommandDispatcher,
  Effect.map(makeCommandDispatch(), (dispatch) => CommandDispatcher.of({ dispatch })),
);

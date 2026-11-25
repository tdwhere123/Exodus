import { MessageId as NativeMessageId } from "@exodus/contracts";
import {
  type BotId,
  type CommandEnvelope,
  type CommandError,
  type CommandReceipt,
  type DomainProjectionChange,
  ExecutionSnapshotId,
  MainCancelQueuedItemCommand,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  type MainQueueMutationResult,
  MainSendCommand,
  MainSendPayload,
  MainSendResult,
  MainStopRunCommand,
  type MainStopRunResult,
  type Revision,
} from "@exodus/contracts/exodus";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../../orchestration-v2/projects/ProjectStore.ts";
import * as RuntimePolicy from "../../orchestration-v2/projects/RuntimePolicy.ts";
import * as ThreadManagement from "../../orchestration-v2/threads/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../project/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../provider/registry/ProviderRegistry.ts";
import { WorkspaceFolders } from "../../workspace/WorkspaceFolders.ts";
import { CommandAdmission } from "../admission/CommandAdmission.ts";
import { readBotById } from "../bots/botStore.ts";
import {
  checkExistingMainReceipt,
  type MainCommandError,
  type MainControlDeps,
  mainError,
  makeMainControlHandlers,
  reasonFromCommandError,
  recordRejectedMainReceipt,
  toPreconditionError,
} from "../main/mainControl.ts";
import {
  type AmbientRuntimeServices,
  cleanupMainScratchFolder,
  type PreparedMainSend,
  prepareMainSend,
  resolveMainAllowedToolIds,
} from "../main/mainSendPreflight.ts";
import {
  hasActiveProjectGrantInTx,
  insertLazyMainBindingInTx,
  readCurrentMainBindingInTx,
} from "../main/mainStore.ts";
import { publishMainUserMessage } from "../sources/mainMessageSources.ts";
import { type ExecutionSnapshotAdmission } from "./executionSnapshots.ts";
import { executionDispatchSelection } from "./executionStart.ts";
import { ExecutionSkillCatalog } from "./skillResolution.ts";

const decodeSendPayload = Schema.decodeUnknownEffect(MainSendPayload);
const encodeSendResult = Schema.encodeEffect(MainSendResult);
const decodeSendResult = Schema.decodeUnknownEffect(MainSendResult);

export const MAIN_RUNTIME_COMMANDS = new Set<string>([
  MainSendCommand,
  MainStopRunCommand,
  MainEditQueuedItemCommand,
  MainCancelQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
]);

const collectAmbientServices = Effect.fnUntraced(function* () {
  return {
    sql: yield* Effect.serviceOption(SqlClient.SqlClient),
    admission: yield* CommandAdmission,
    managedFolders: yield* Effect.serviceOption(ManagedProjectFolders),
    providerRegistry: yield* Effect.serviceOption(ProviderRegistry),
    providerInstances: yield* Effect.serviceOption(ProviderInstanceRegistry),
    runtimePolicy: yield* Effect.serviceOption(RuntimePolicy.RuntimePolicyV2),
    projectStore: yield* Effect.serviceOption(ProjectStore.ProjectStoreV2),
    workspaceFolders: yield* Effect.serviceOption(WorkspaceFolders),
    threadManagement: yield* Effect.serviceOption(ThreadManagement.ThreadManagementService),
    fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
    path: yield* Effect.serviceOption(Path.Path),
    skillCatalog: yield* ExecutionSkillCatalog,
  } satisfies AmbientRuntimeServices;
});

export class ExodusRuntimeAdapter extends Context.Service<
  ExodusRuntimeAdapter,
  {
    readonly admitMainSend: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainSendResult },
      MainCommandError
    >;
    readonly stopMainRun: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainStopRunResult },
      MainCommandError
    >;
    readonly editMainQueuedItem: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly cancelMainQueuedItem: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly promoteMainQueuedItemToSteer: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt; readonly result: MainQueueMutationResult },
      MainCommandError
    >;
    readonly dispatchMainCommand: (
      envelope: CommandEnvelope,
    ) => Effect.Effect<CommandReceipt, CommandError>;
  }
>()("@exodus/server/exodus/runtime/ExodusRuntimeAdapter") {}

function buildMainSendDispatchEffect(input: {
  readonly prep: PreparedMainSend;
  readonly payload: MainSendPayload;
  readonly messageId: NativeMessageId;
  readonly bindingCreated: boolean;
  readonly snapshot: ExecutionSnapshotAdmission | undefined;
}) {
  const { prep, payload, messageId, bindingCreated, snapshot } = input;
  const effectiveModel = prep.steeredTargetSnapshot?.modelSelection ?? prep.modelSelection;
  return {
    threadId: prep.targetThreadId,
    request: {
      type: "exodus.native.dispatch" as const,
      create: !bindingCreated
        ? null
        : {
            type: "thread.create" as const,
            projectId: prep.threadProjectId,
            title: prep.bot.name,
            modelSelection: executionDispatchSelection(prep.modelSelection),
            runtimeMode: prep.runtimeMode,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: prep.targetCwd,
            createdBy: "user" as const,
            creationSource: "web" as const,
          },
      message: {
        type: "message.dispatch" as const,
        messageId,
        text: payload.text,
        attachments: payload.attachments ? [...payload.attachments] : [],
        ...(payload.composerContext === undefined ? {} : { context: payload.composerContext }),
        modelSelection: executionDispatchSelection(effectiveModel),
        dispatchMode:
          payload.steerTargetRunId !== undefined
            ? { type: "steer_active" as const, targetRunId: payload.steerTargetRunId }
            : { type: "start_immediately" as const },
        ...(prep.heldQueueDisposition === undefined
          ? {}
          : { heldQueueDisposition: prep.heldQueueDisposition }),
        createdBy: "user" as const,
        creationSource: "web" as const,
      },
    },
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}

const executeMainSendWriteInTx = Effect.fn("ExodusRuntimeAdapter.writeTx")(function* (
  prep: PreparedMainSend,
  payload: MainSendPayload,
  messageId: NativeMessageId,
) {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const bot = yield* readBotById(prep.bot.botId);
  if (bot === undefined || bot.lifecycle !== "active") {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const currentBinding = yield* readCurrentMainBindingInTx(prep.conversationId);
  if (prep.existingBinding === undefined) {
    if (currentBinding !== undefined)
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  } else {
    if (
      currentBinding === undefined ||
      currentBinding.bindingId !== prep.existingBinding.bindingId ||
      currentBinding.projectId !== prep.targetProjectId
    ) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    if (
      prep.targetProjectId !== null &&
      !(yield* hasActiveProjectGrantInTx(prep.bot.botId, prep.targetProjectId))
    ) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (currentBinding.status !== "valid") {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
  }

  let changes: ReadonlyArray<DomainProjectionChange> = [];
  let bindingCreated = false;
  if (currentBinding === undefined) {
    const inserted = yield* insertLazyMainBindingInTx({
      bindingId: prep.targetBindingId,
      conversationId: prep.conversationId,
      botId: prep.bot.botId,
      cwd: prep.targetCwd,
      threadId: prep.targetThreadId,
      now: nowIso,
    });
    changes = inserted.changes;
    bindingCreated = true;
  }

  yield* publishMainUserMessage({
    botId: bot.botId,
    threadId: prep.targetThreadId,
    messageId,
    text: payload.text,
    createdAt: nowIso,
  });

  const snapshotId =
    prep.steeredTargetSnapshot?.snapshotId ?? ExecutionSnapshotId.make(`snap-${uuidV4Unsafe()}`);
  const snapshot: ExecutionSnapshotAdmission | undefined =
    prep.steeredTargetSnapshot !== undefined
      ? undefined
      : {
          snapshotId,
          bindingId: prep.targetBindingId,
          bindingGeneration: prep.targetGeneration,
          conversationId: prep.conversationId,
          projectId: prep.targetProjectId,
          t3ThreadId: prep.targetThreadId,
          workspaceIdentity: prep.workspaceIdentity,
          modelSelection: prep.modelSelection,
          allowedToolIds: resolveMainAllowedToolIds(prep.targetProjectId, bot.isMain),
          toolPolicyRevision: 1 as Revision,
          allowedSkillIds: [...prep.allowedSkillIds],
          createdAt: nowIso,
        };
  const resultValue: MainSendResult = {
    botId: prep.bot.botId,
    conversationId: prep.conversationId,
    bindingId: prep.targetBindingId,
    bindingGeneration: prep.targetGeneration,
    projectId: prep.targetProjectId,
    threadId: prep.targetThreadId,
    messageId,
    snapshotId,
    steeredTargetRunId: prep.steeredTargetSnapshot ? payload.steerTargetRunId! : null,
    bindingCreated,
  };
  const encodedValue = yield* encodeSendResult(resultValue).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  return {
    value: encodedValue as Schema.Json,
    changes,
    effects: [buildMainSendDispatchEffect({ prep, payload, messageId, bindingCreated, snapshot })],
  };
});

const performAdmitMainSend = Effect.fn("ExodusRuntimeAdapter.admitMainSend")(function* (
  services: AmbientRuntimeServices,
  controlDeps: MainControlDeps,
  withBotLock: <A, E>(botId: BotId, effect: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  envelope: CommandEnvelope,
) {
  const payload = yield* decodeSendPayload(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  const existingReceipt = yield* checkExistingMainReceipt(controlDeps, envelope, decodeSendResult);
  if (Option.isSome(existingReceipt)) return existingReceipt.value;

  return yield* withBotLock(
    payload.botId,
    Effect.gen(function* () {
      const replay = yield* checkExistingMainReceipt(controlDeps, envelope, decodeSendResult);
      if (Option.isSome(replay)) return replay.value;

      const prepResult = yield* Effect.result(prepareMainSend(services, envelope, payload));
      if (Result.isFailure(prepResult)) {
        return yield* recordRejectedMainReceipt(controlDeps, envelope, prepResult.failure);
      }
      const prep = prepResult.success;
      const messageId = NativeMessageId.make(`msg-${uuidV4Unsafe()}`);
      const admitResult = yield* Effect.result(
        services.admission.admit(envelope, executeMainSendWriteInTx(prep, payload, messageId)),
      );
      if (Result.isFailure(admitResult)) {
        yield* cleanupMainScratchFolder(services, prep.allocatedScratchDir);
        return yield* mainError(reasonFromCommandError(admitResult.failure), admitResult.failure);
      }
      const receipt = admitResult.success;
      if (receipt.outcome.kind === "error") {
        yield* cleanupMainScratchFolder(services, prep.allocatedScratchDir);
        return yield* mainError(
          reasonFromCommandError(receipt.outcome.error),
          receipt.outcome.error,
        );
      }
      const decoded = yield* decodeSendResult(receipt.outcome.value).pipe(
        Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
      );
      return { receipt, result: decoded };
    }),
  );
});

export const layer = Layer.effect(
  ExodusRuntimeAdapter,
  Effect.gen(function* () {
    const services = yield* collectAmbientServices();
    const controlDeps: MainControlDeps = {
      sql: services.sql,
      admission: services.admission,
      threadManagement: services.threadManagement,
    };
    const controls = makeMainControlHandlers(controlDeps);
    const botLocks = new Map<string, Semaphore.Semaphore>();

    const withBotLock = <A, E>(botId: BotId, effect: Effect.Effect<A, E>) => {
      let lock = botLocks.get(botId);
      if (lock === undefined) {
        lock = Semaphore.makeUnsafe(1);
        botLocks.set(botId, lock);
      }
      return lock.withPermits(1)(effect);
    };

    const admitMainSend: ExodusRuntimeAdapter["Service"]["admitMainSend"] = (envelope) =>
      performAdmitMainSend(services, controlDeps, withBotLock, envelope);

    const dispatchMainCommand: ExodusRuntimeAdapter["Service"]["dispatchMainCommand"] = (
      envelope,
    ) => {
      const dispatch = (
        run: Effect.Effect<{ readonly receipt: CommandReceipt }, MainCommandError>,
      ): Effect.Effect<CommandReceipt, CommandError> =>
        run.pipe(
          Effect.map(({ receipt }) => receipt),
          Effect.catch((error) =>
            error.commandError._tag === "request_conflict"
              ? Effect.fail(error.commandError)
              : services.admission.admit(
                  envelope,
                  Effect.fail(toPreconditionError(error.commandError)),
                ),
          ),
        );
      switch (envelope.command) {
        case MainSendCommand:
          return dispatch(admitMainSend(envelope));
        case MainStopRunCommand:
          return dispatch(controls.stopMainRun(envelope));
        case MainEditQueuedItemCommand:
          return dispatch(controls.editMainQueuedItem(envelope));
        case MainCancelQueuedItemCommand:
          return dispatch(controls.cancelMainQueuedItem(envelope));
        case MainPromoteQueuedItemToSteerCommand:
          return dispatch(controls.promoteMainQueuedItemToSteer(envelope));
        default:
          return Effect.fail({ _tag: "configuration_unavailable" } as const);
      }
    };

    return ExodusRuntimeAdapter.of({
      admitMainSend,
      stopMainRun: controls.stopMainRun,
      editMainQueuedItem: controls.editMainQueuedItem,
      cancelMainQueuedItem: controls.cancelMainQueuedItem,
      promoteMainQueuedItemToSteer: controls.promoteMainQueuedItemToSteer,
      dispatchMainCommand,
    });
  }).pipe(Effect.withSpan("ExodusRuntimeAdapter.make")),
);

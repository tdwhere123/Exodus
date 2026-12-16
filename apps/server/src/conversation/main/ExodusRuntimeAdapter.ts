import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import {
  MessageId as NativeMessageId,
  type BotId,
  type Revision,
} from "@exodus/contracts/protocol/identity";
import * as KeyedLock from "@exodus/shared/KeyedLock";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
} from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { ExecutionSnapshotId, hasLeadingProviderCommand } from "@exodus/contracts/execution";
import {
  MainCancelQueuedItemCommand,
  MainClearQueueCommand,
  MainResumeQueueCommand,
  MainEditQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainSendCommand,
  MainSendPayload,
  MainSendResult,
  MainStopRunCommand,
  type MainClearQueueResult,
  type MainResumeQueueResult,
  type MainQueueMutationResult,
  type MainStopRunResult,
} from "@exodus/contracts/conversation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import * as RuntimePolicy from "../../execution/engine/projects/RuntimePolicy.ts";
import * as ThreadManagement from "../../execution/engine/threads/ThreadManagementService.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { WorkspaceFolders } from "../../workspace/files/fs/WorkspaceFolders.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { resolveFrozenToolIds } from "../../execution/context/frozenToolAdmission.ts";
import { readEditorGrantRevision } from "../../execution/context/editorDisclosure.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { hasUnsafeHandoffReplay, persistHandoffIntentInTx } from "../handoff/handoffEvidence.ts";
import {
  checkExistingMainReceipt,
  type MainCommandError,
  type MainControlDeps,
  mainError,
  makeMainControlHandlers,
  reasonFromCommandError,
  recordRejectedMainReceipt,
  toPreconditionError,
} from "./mainControl.ts";
import {
  type AmbientRuntimeServices,
  cleanupMainScratchFolder,
  type PreparedMainSend,
  prepareMainSend,
} from "./mainSendPreflight.ts";
import {
  hasActiveProjectGrantInTx,
  insertMainBindingInTx,
  invalidateMainReplayInTx,
  nextMainGenerationInTx,
  readCurrentMainBindingInTx,
  switchMainPointerInTx,
} from "./mainStore.ts";
import { publishMainUserMessage } from "../../source/reader/mainMessageSources.ts";
import { MainQuestionContinuationBinding } from "../../execution/binding/continuation/mainQuestionContinuation.ts";
import { type ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";
import { executionDispatchSelection } from "../../execution/binding/executionStart.ts";
import { ExecutionSkillCatalog } from "../../execution/binding/skillResolution.ts";

const decodeSendPayload = Schema.decodeUnknownEffect(MainSendPayload);
const decodeSendResult = Schema.decodeUnknownEffect(MainSendResult);

export const MAIN_RUNTIME_COMMANDS = new Set<string>([
  MainSendCommand,
  MainStopRunCommand,
  MainEditQueuedItemCommand,
  MainCancelQueuedItemCommand,
  MainPromoteQueuedItemToSteerCommand,
  MainResumeQueueCommand,
  MainClearQueueCommand,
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

export type MainRuntimeCommandTag =
  | typeof MainSendCommand
  | typeof MainStopRunCommand
  | typeof MainEditQueuedItemCommand
  | typeof MainCancelQueuedItemCommand
  | typeof MainPromoteQueuedItemToSteerCommand
  | typeof MainResumeQueueCommand
  | typeof MainClearQueueCommand;

export class ExodusRuntimeAdapter extends Context.Service<
  ExodusRuntimeAdapter,
  {
    readonly admitMainSend: (
      envelope: CommandEnvelope<typeof MainSendCommand>,
    ) => Effect.Effect<
      { readonly receipt: CommandReceipt<typeof MainSendCommand>; readonly result: MainSendResult },
      MainCommandError
    >;
    readonly stopMainRun: (envelope: CommandEnvelope<typeof MainStopRunCommand>) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainStopRunCommand>;
        readonly result: MainStopRunResult;
      },
      MainCommandError
    >;
    readonly editMainQueuedItem: (
      envelope: CommandEnvelope<typeof MainEditQueuedItemCommand>,
    ) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainEditQueuedItemCommand>;
        readonly result: MainQueueMutationResult;
      },
      MainCommandError
    >;
    readonly cancelMainQueuedItem: (
      envelope: CommandEnvelope<typeof MainCancelQueuedItemCommand>,
    ) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainCancelQueuedItemCommand>;
        readonly result: MainQueueMutationResult;
      },
      MainCommandError
    >;
    readonly promoteMainQueuedItemToSteer: (
      envelope: CommandEnvelope<typeof MainPromoteQueuedItemToSteerCommand>,
    ) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainPromoteQueuedItemToSteerCommand>;
        readonly result: MainQueueMutationResult;
      },
      MainCommandError
    >;
    readonly dispatchMainCommand: <K extends MainRuntimeCommandTag>(
      envelope: CommandEnvelope<K>,
    ) => Effect.Effect<CommandReceipt<K>, CommandError>;
    readonly resumeMainQueue: (
      envelope: CommandEnvelope<typeof MainResumeQueueCommand>,
    ) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainResumeQueueCommand>;
        readonly result: MainResumeQueueResult;
      },
      MainCommandError
    >;
    readonly clearMainQueue: (
      envelope: CommandEnvelope<typeof MainClearQueueCommand>,
    ) => Effect.Effect<
      {
        readonly receipt: CommandReceipt<typeof MainClearQueueCommand>;
        readonly result: MainClearQueueResult;
      },
      MainCommandError
    >;
  }
>()("@exodus/server/conversation/main/ExodusRuntimeAdapter") {}

function buildMainSendDispatchEffect(input: {
  readonly prep: PreparedMainSend;
  readonly payload: MainSendPayload;
  readonly messageId: NativeMessageId;
  readonly createNativeThread: boolean;
  readonly ordinaryMainReturn: boolean;
  readonly snapshot: ExecutionSnapshotAdmission | undefined;
}) {
  const { prep, payload, messageId, createNativeThread, snapshot } = input;
  const { heldQueueDisposition } = prep;
  const effectiveModel = prep.steeredTargetSnapshot?.modelSelection ?? prep.modelSelection;
  return {
    threadId: prep.targetThreadId,
    request: {
      type: "exodus.native.dispatch" as const,
      ...(input.ordinaryMainReturn ? { ordinaryMainReturn: true as const } : {}),
      create: !createNativeThread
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
        ...(heldQueueDisposition === undefined ? {} : { heldQueueDisposition }),
        createdBy: "user" as const,
        creationSource: "web" as const,
      },
    },
    ...(snapshot === undefined ? {} : { snapshot }),
  };
}

const commitMainSendBinding = Effect.fn("ExodusRuntimeAdapter.commitSendBinding")(function* (
  prep: PreparedMainSend,
  nowIso: string,
) {
  const currentBinding = yield* readCurrentMainBindingInTx(prep.conversationId);
  if (prep.existingBinding === undefined) {
    if (currentBinding !== undefined)
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  } else {
    if (
      currentBinding === undefined ||
      currentBinding.bindingId !== prep.existingBinding.bindingId ||
      currentBinding.pointerVersion !== prep.existingBinding.pointerVersion ||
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
    if (currentBinding.status !== prep.existingBinding.status) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
  }

  const changes: DomainProjectionChange[] = [];
  const replaceBinding =
    currentBinding !== undefined &&
    (currentBinding.status === "invalidated" ||
      (yield* hasUnsafeHandoffReplay(currentBinding.bindingId)));
  if (replaceBinding !== prep.replaceBinding)
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const bindingCreated = currentBinding === undefined || replaceBinding;
  if (bindingCreated) {
    const generation = yield* nextMainGenerationInTx(prep.conversationId);
    if (generation !== prep.targetGeneration) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    const inserted = yield* insertMainBindingInTx({
      bindingId: prep.targetBindingId,
      conversationId: prep.conversationId,
      botId: prep.bot.botId,
      cwd: prep.targetCwd,
      threadId: prep.targetThreadId,
      projectId: prep.targetProjectId,
      generation,
      now: nowIso,
    });
    const pointer = yield* switchMainPointerInTx(inserted.binding, currentBinding, nowIso);
    changes.push(...inserted.changes, pointer);
    if (currentBinding !== undefined) {
      if (currentBinding.status === "valid") {
        changes.push(yield* invalidateMainReplayInTx(currentBinding, nowIso));
      }
      yield* persistHandoffIntentInTx({
        conversationId: prep.conversationId,
        sourceBindingId: currentBinding.bindingId,
        targetBindingId: inserted.binding.bindingId,
        reason: "invalidation_replacement",
        now: nowIso,
        selection: {
          compaction: null,
          plan: { constituentSources: [], references: [] },
          excluded: [],
          summaryDroppedReason: null,
        },
      });
    }
  }
  const sql = yield* SqlClient.SqlClient;
  // A pending send is not proof of creation. If its first turn fails, the next
  // delivery must still be able to open this exact binding under the thread lock.
  const [nativeThread] = yield* sql`
    SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ${prep.targetThreadId}
    LIMIT 1
  `;
  return { changes, bindingCreated, createNativeThread: nativeThread === undefined };
});

// Document questions and drafting are single text-only requests. No steer
// may inherit the originating permissions or add a second material source.
function acceptsDocumentRequest(
  prep: PreparedMainSend,
  payload: MainSendPayload,
  continuation: boolean,
) {
  if (prep.steeredTargetSnapshot?.editorDisclosure || prep.steeredTargetSnapshot?.documentDraft)
    return false;
  if (!payload.editorDisclosure && !payload.documentDraft) return true;
  return (
    !continuation &&
    !(payload.documentDraft && payload.editorDisclosure) &&
    payload.steerTargetRunId === undefined &&
    payload.composerContext === undefined &&
    !payload.attachments?.length &&
    !hasLeadingProviderCommand(payload.text) &&
    payload.heldQueueDisposition === undefined
  );
}

const executeMainSendWriteInTx = Effect.fn("ExodusRuntimeAdapter.writeTx")(function* (
  prep: PreparedMainSend,
  payload: MainSendPayload,
  messageId: NativeMessageId,
) {
  const nowIso = DateTime.formatIso(yield* DateTime.now);
  const questionBinding = yield* MainQuestionContinuationBinding;
  if (
    questionBinding !== undefined &&
    (prep.targetBindingId !== questionBinding.bindingId ||
      prep.targetGeneration !== questionBinding.generation ||
      prep.targetThreadId !== questionBinding.threadId)
  )
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  const bot = yield* readBotById(prep.bot.botId);
  if (bot === undefined || bot.lifecycle !== "active") {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  if (!acceptsDocumentRequest(prep, payload, questionBinding !== undefined)) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  let editorDisclosure: ExecutionSnapshotAdmission["editorDisclosure"];
  const textOnly = payload.editorDisclosure !== undefined || payload.documentDraft;
  if (payload.editorDisclosure !== undefined) {
    const target = payload.editorDisclosure;
    if ("documentId" in target) {
      if (
        target.ownerBotId !== bot.botId ||
        !(yield* personalDocumentTitle(target.documentId, bot.botId))
      )
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      editorDisclosure = { target, botId: bot.botId, messageId, grantRevision: null };
    } else {
      if (prep.targetProjectId !== null && prep.targetProjectId !== target.projectId) {
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
      const grantRevision = yield* readEditorGrantRevision(bot.botId, target.projectId);
      if (grantRevision === undefined)
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      editorDisclosure = { target, botId: bot.botId, messageId, grantRevision };
    }
  }
  const { changes, bindingCreated, createNativeThread } = yield* commitMainSendBinding(
    prep,
    nowIso,
  );
  yield* publishMainUserMessage({
    botId: bot.botId,
    projectId: prep.targetProjectId,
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
          ...(payload.documentDraft ? { documentDraft: true as const } : {}),
          ...(editorDisclosure === undefined ? {} : { editorDisclosure }),
          allowedToolIds: textOnly
            ? []
            : yield* resolveFrozenToolIds({
                kind: "bot_main",
                botId: bot.botId,
                grantedProjectId: prep.targetProjectId,
                isMainBot: bot.isMain,
              }),
          toolPolicyRevision: 1 as Revision,
          allowedSkillIds: textOnly ? [] : [...prep.allowedSkillIds],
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
  return {
    value: resultValue,
    changes,
    effects: [
      buildMainSendDispatchEffect({
        prep,
        payload,
        messageId,
        createNativeThread,
        ordinaryMainReturn:
          questionBinding === undefined &&
          !bindingCreated &&
          !createNativeThread &&
          payload.steerTargetRunId === undefined &&
          prep.heldQueueDisposition === undefined &&
          !payload.text.trimStart().startsWith("/"),
        snapshot,
      }),
    ],
  };
});

const performAdmitMainSend = Effect.fn("ExodusRuntimeAdapter.admitMainSend")(function* (
  services: AmbientRuntimeServices,
  controlDeps: MainControlDeps,
  withBotLock: <A, E>(botId: BotId, effect: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  envelope: CommandEnvelope<typeof MainSendCommand>,
) {
  const payload = yield* decodeSendPayload(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  const existingReceipt = yield* checkExistingMainReceipt(controlDeps, envelope, decodeSendResult);
  if (Option.isSome(existingReceipt)) return existingReceipt.value;

  const prepResult = yield* Effect.result(prepareMainSend(services, envelope, payload));
  if (Result.isFailure(prepResult)) {
    return yield* recordRejectedMainReceipt(controlDeps, envelope, prepResult.failure);
  }
  const prep = prepResult.success;
  const messageId = NativeMessageId.make(`msg-${uuidV4Unsafe()}`);
  const admitResult = yield* withBotLock(
    payload.botId,
    Effect.result(
      services.admission.admit(envelope, executeMainSendWriteInTx(prep, payload, messageId)),
    ),
  );
  if (Result.isFailure(admitResult)) {
    yield* cleanupMainScratchFolder(services, prep.allocatedScratchDir);
    return yield* mainError(reasonFromCommandError(admitResult.failure), admitResult.failure);
  }
  const receipt = admitResult.success;
  if (receipt.outcome.kind === "error") {
    yield* cleanupMainScratchFolder(services, prep.allocatedScratchDir);
    return yield* mainError(reasonFromCommandError(receipt.outcome.error), receipt.outcome.error);
  }
  const decoded = yield* decodeSendResult(receipt.outcome.value).pipe(
    Effect.mapError(() => mainError("internal_fault", { _tag: "internal_fault" })),
  );
  if (decoded.messageId !== messageId) {
    yield* cleanupMainScratchFolder(services, prep.allocatedScratchDir);
  }
  return { receipt, result: decoded };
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
    const botLocks = yield* KeyedLock.make<BotId>();

    const admitMainSend: ExodusRuntimeAdapter["Service"]["admitMainSend"] = (envelope) =>
      performAdmitMainSend(services, controlDeps, botLocks.withLock, envelope);

    const dispatchMainCommandImpl = (
      envelope: CommandEnvelope<MainRuntimeCommandTag>,
    ): Effect.Effect<CommandReceipt<MainRuntimeCommandTag>, CommandError> => {
      const dispatch = (
        targetEnvelope: CommandEnvelope<MainRuntimeCommandTag>,
        run: Effect.Effect<{ readonly receipt: CommandReceipt }, MainCommandError>,
      ): Effect.Effect<CommandReceipt<MainRuntimeCommandTag>, CommandError> =>
        run.pipe(
          Effect.map(({ receipt }) => receipt as CommandReceipt<MainRuntimeCommandTag>),
          Effect.catch((error) =>
            error.commandError._tag === "request_conflict"
              ? Effect.fail(error.commandError)
              : services.admission.admit(
                  targetEnvelope,
                  Effect.fail(toPreconditionError(error.commandError)),
                ),
          ),
        );
      switch (envelope.command) {
        case MainSendCommand:
          return dispatch(envelope, admitMainSend(envelope));
        case MainStopRunCommand:
          return dispatch(envelope, controls.stopMainRun(envelope));
        case MainEditQueuedItemCommand:
          return dispatch(envelope, controls.editMainQueuedItem(envelope));
        case MainCancelQueuedItemCommand:
          return dispatch(envelope, controls.cancelMainQueuedItem(envelope));
        case MainPromoteQueuedItemToSteerCommand:
          return dispatch(envelope, controls.promoteMainQueuedItemToSteer(envelope));
        case MainResumeQueueCommand:
          return dispatch(envelope, controls.resumeMainQueue(envelope));
        case MainClearQueueCommand:
          return dispatch(envelope, controls.clearMainQueue(envelope));
      }
    };

    function dispatchMainCommand<K extends MainRuntimeCommandTag>(
      envelope: CommandEnvelope<K>,
    ): Effect.Effect<CommandReceipt<K>, CommandError>;
    function dispatchMainCommand(envelope: CommandEnvelope<MainRuntimeCommandTag>) {
      return dispatchMainCommandImpl(envelope);
    }

    return ExodusRuntimeAdapter.of({
      admitMainSend,
      stopMainRun: controls.stopMainRun,
      editMainQueuedItem: controls.editMainQueuedItem,
      cancelMainQueuedItem: controls.cancelMainQueuedItem,
      promoteMainQueuedItemToSteer: controls.promoteMainQueuedItemToSteer,
      resumeMainQueue: controls.resumeMainQueue,
      clearMainQueue: controls.clearMainQueue,
      dispatchMainCommand,
    });
  }).pipe(Effect.withSpan("ExodusRuntimeAdapter.make")),
);

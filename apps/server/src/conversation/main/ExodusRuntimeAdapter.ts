import { forkParked } from "../../platform/lifecycle/serverActivation.ts";
import { canonicalJsonDigest } from "../../protocol/command/UnifiedCommandReceiptStore.ts";
import { EventSinkV2 } from "../../execution/commit/EventSink.ts";
import {
  type MainContextTransfer,
  claimMainContextTransfer,
  followMainContextTransfers,
} from "./mainContextTransfer.ts";
import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import { publicFeedTarget } from "@exodus/contracts/observation";
import { readPublicFeedGrant } from "../../access/disclosure/publicFeedGrant.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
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
import * as Schedule from "effect/Schedule";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../../workspace/project/store/ProjectStore.ts";
import { BindingExecution } from "../../execution/kernel/BindingExecution.ts";
import { ManagedProjectFolders } from "../../workspace/project/store/ManagedProjectFolders.ts";
import { ProviderInstanceRegistry } from "../../execution/provider/registry/ProviderInstanceRegistry.ts";
import { ProviderRegistry } from "../../execution/provider/registry/ProviderRegistry.ts";
import { WorkspaceFolders } from "../../workspace/files/fs/WorkspaceFolders.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import { resolveFrozenToolIds } from "../../execution/context/frozenToolAdmission.ts";
import { readEditorGrantRevision } from "../../execution/context/editorDisclosure.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { persistHandoffIntentInTx } from "../handoff/handoffEvidence.ts";
import {
  checkExistingMainReceipt,
  MainCommandError,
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
import { resolveMainSendTargetInTx } from "./mainContext.ts";
import {
  clearNextMatterFocusInTx,
  closedOwnMatterInTx,
  resolveNextMatterFocusInTx,
} from "./mainNextMatterFocus.ts";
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
import {
  hasMessageBoundPermission,
  type ExecutionSnapshotAdmission,
} from "../../execution/binding/executionSnapshots.ts";
import {
  ExecutionPolicy,
  executionDispatchSelection,
} from "../../execution/binding/executionStart.ts";
import { ExecutionSkillCatalog } from "../../execution/binding/skillResolution.ts";
import {
  prepareRequestMatterWork,
  requestMatterWorkInTx,
  type PreparedMatterWork,
} from "../../work/matter/matterWork.ts";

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
    runtimePolicy: yield* Effect.serviceOption(ExecutionPolicy),
    projectStore: yield* Effect.serviceOption(ProjectStore.ProjectStoreV2),
    workspaceFolders: yield* Effect.serviceOption(WorkspaceFolders),
    bindingExecution: yield* Effect.serviceOption(BindingExecution),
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
    readonly prepareContextTransfer: (
      transfer: MainContextTransfer,
      botId: BotId,
      text: string,
    ) => Effect.Effect<void, MainCommandError>;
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
      principal?: VerifiedHumanPrincipal,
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
            projectId: prep.targetProjectId,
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

const validatePreparedMatterFocus = Effect.fn("ExodusRuntimeAdapter.validateMatterFocus")(
  function* (
    prep: PreparedMainSend,
    currentBinding: Effect.Success<ReturnType<typeof readCurrentMainBindingInTx>>,
  ) {
    if (prep.nextMatterFocus) {
      const live = yield* resolveNextMatterFocusInTx(currentBinding);
      if (!live || canonicalJsonDigest(live) !== canonicalJsonDigest(prep.nextMatterFocus))
        return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    } else if (prep.returnToDaily && !(yield* closedOwnMatterInTx(currentBinding))) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
  },
);

const commitMainSendBinding = Effect.fn("ExodusRuntimeAdapter.commitSendBinding")(function* (
  prep: PreparedMainSend,
  payload: MainSendPayload,
  nowIso: string,
  snapshotId: ExecutionSnapshotId,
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
      currentBinding.projectId !== prep.existingBinding.projectId ||
      currentBinding.matterId !== prep.existingBinding.matterId ||
      currentBinding.environmentId !== prep.existingBinding.environmentId ||
      currentBinding.cwd !== prep.existingBinding.cwd ||
      currentBinding.threadId !== prep.existingBinding.threadId ||
      currentBinding.generation !== prep.existingBinding.generation ||
      currentBinding.version !== prep.existingBinding.version
    ) {
      return yield* Effect.fail({ _tag: "target_invalidated" } as const);
    }
    if (
      prep.transfer &&
      currentBinding.projectId !== null &&
      !(yield* hasActiveProjectGrantInTx(prep.bot.botId, currentBinding.projectId))
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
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

  yield* validatePreparedMatterFocus(prep, currentBinding);
  const { selectedBinding, replaceBinding, targetMatterId } = yield* resolveMainSendTargetInTx(
    prep.conversationId,
    prep.bot.botId,
    currentBinding,
    prep.nextMatterFocus?.matterId ?? (prep.returnToDaily ? null : payload.matterId),
    prep.transfer,
  );
  if (
    replaceBinding !== prep.replaceBinding ||
    targetMatterId !== prep.targetMatterId ||
    selectedBinding?.bindingId !== prep.selectedBinding?.bindingId ||
    selectedBinding?.version !== prep.selectedBinding?.version ||
    selectedBinding?.status !== prep.selectedBinding?.status ||
    (selectedBinding !== undefined &&
      (selectedBinding.threadId !== prep.selectedBinding?.threadId ||
        selectedBinding.generation !== prep.selectedBinding?.generation ||
        selectedBinding.cwd !== prep.selectedBinding?.cwd ||
        selectedBinding.environmentId !== prep.selectedBinding?.environmentId))
  )
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  // Whether activated or overtaken, only this admitted user turn may consume the intent.
  if (currentBinding) yield* clearNextMatterFocusInTx(currentBinding);
  const changes: DomainProjectionChange[] = [];
  const bindingCreated = selectedBinding === undefined || replaceBinding;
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
      matterId: prep.targetMatterId,
      generation,
      now: nowIso,
    });
    const pointer = yield* switchMainPointerInTx(inserted.binding, currentBinding, nowIso);
    changes.push(...inserted.changes, ...pointer.changes);
    if (replaceBinding && selectedBinding !== undefined) {
      if (selectedBinding.status === "valid") {
        changes.push(yield* invalidateMainReplayInTx(selectedBinding, nowIso));
      }
      yield* persistHandoffIntentInTx({
        conversationId: prep.conversationId,
        sourceBindingId: selectedBinding.bindingId,
        targetBindingId: inserted.binding.bindingId,
        targetSnapshotId: snapshotId,
        reason: "invalidation_replacement",
        now: nowIso,
        selection: {
          compaction: null,
          plan: { constituentSources: [], references: [] },
          excluded: [],
          summaryDroppedReason: null,
        },
      }).pipe(
        Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
      );
    }
  } else if (selectedBinding.bindingId !== currentBinding?.bindingId) {
    const pointer = yield* switchMainPointerInTx(selectedBinding, currentBinding, nowIso);
    changes.push(...pointer.changes);
  }
  const sql = yield* SqlClient.SqlClient;
  // A pending send is not proof of creation. If its first turn fails, the next
  // delivery must still be able to open this exact binding under the thread lock.
  const [nativeThread] = yield* sql`
    SELECT 1 FROM exodus_threads WHERE thread_id = ${prep.targetThreadId}
    LIMIT 1
  `;
  return { changes, bindingCreated, createNativeThread: nativeThread === undefined };
});

// A single message owns these permissions. Neither a continuation nor a steer may inherit them.
function acceptsSingleMessageRequest(
  prep: PreparedMainSend,
  payload: MainSendPayload,
  continuation: boolean,
) {
  if (hasMessageBoundPermission(prep.steeredTargetSnapshot)) return false;
  const requests = [
    payload.documentDraft,
    payload.editorDisclosure,
    payload.publicFeedRequest,
    payload.matterWork,
  ].filter(Boolean);
  if (requests.length === 0) return true;
  return (
    !continuation &&
    requests.length === 1 &&
    payload.steerTargetRunId === undefined &&
    payload.composerContext === undefined &&
    !payload.attachments?.length &&
    !hasLeadingProviderCommand(payload.text) &&
    payload.heldQueueDisposition === undefined
  );
}

const resolveMessagePermissions = Effect.fn("ExodusRuntimeAdapter.resolveMessagePermissions")(
  function* (prep: PreparedMainSend, payload: MainSendPayload, messageId: NativeMessageId) {
    const { botId } = prep.bot;
    if (payload.publicFeedRequest !== undefined) {
      const feedUrl = publicFeedTarget(payload.publicFeedRequest.feedUrl);
      if (!feedUrl) return yield* Effect.fail({ _tag: "target_invalidated" } as const);
      const grant = yield* readPublicFeedGrant(botId);
      if (!grant.enabled || grant.revision !== payload.publicFeedRequest.grantRevision)
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      return { publicFeedRequest: { botId, messageId, feedUrl, grantRevision: grant.revision } };
    }
    const target = payload.editorDisclosure;
    if (!target) return {};
    if ("documentId" in target) {
      if (target.ownerBotId !== botId || !(yield* personalDocumentTitle(target.documentId, botId)))
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      return { editorDisclosure: { target, botId, messageId, grantRevision: null } };
    }
    if (prep.targetProjectId !== null && prep.targetProjectId !== target.projectId)
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    const grantRevision = yield* readEditorGrantRevision(botId, target.projectId);
    if (grantRevision === undefined)
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    return { editorDisclosure: { target, botId, messageId, grantRevision } };
  },
);

const executeMainSendWriteInTx = Effect.fn("ExodusRuntimeAdapter.writeTx")(function* (
  prep: PreparedMainSend,
  payload: MainSendPayload,
  messageId: NativeMessageId,
  matterWork?: PreparedMatterWork,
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
  if (!acceptsSingleMessageRequest(prep, payload, questionBinding !== undefined)) {
    return yield* Effect.fail({ _tag: "target_invalidated" } as const);
  }
  const permissions = yield* resolveMessagePermissions(prep, payload, messageId);
  const textOnly = payload.editorDisclosure !== undefined || payload.documentDraft;
  const snapshotId =
    prep.steeredTargetSnapshot?.snapshotId ?? ExecutionSnapshotId.make(`snap-${uuidV4Unsafe()}`);
  const { changes, bindingCreated, createNativeThread } = yield* commitMainSendBinding(
    prep,
    payload,
    nowIso,
    snapshotId,
  );
  if (prep.transfer) yield* claimMainContextTransfer(prep.transfer, payload.text, snapshotId);
  else
    yield* publishMainUserMessage({
      botId: bot.botId,
      projectId: prep.targetProjectId,
      threadId: prep.targetThreadId,
      messageId,
      text: payload.text,
      createdAt: nowIso,
    });

  if (payload.matterWork) yield* requestMatterWorkInTx(snapshotId, payload.matterWork, matterWork);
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
          ...(payload.matterWork ? { matterWorkMessageId: messageId } : {}),
          ...permissions,
          allowedToolIds: textOnly
            ? []
            : yield* resolveFrozenToolIds({
                kind: "bot_main",
                botId: bot.botId,
                grantedProjectId: prep.targetProjectId,
                isMainBot: bot.isMain,
                canContinueContext:
                  prep.transfer === undefined &&
                  questionBinding === undefined &&
                  payload.publicFeedRequest === undefined &&
                  payload.matterWork === undefined &&
                  payload.matterId === undefined &&
                  payload.composerContext === undefined &&
                  payload.heldQueueDisposition === undefined &&
                  !payload.attachments?.length &&
                  !hasLeadingProviderCommand(payload.text),
                publicFeedRequested: payload.publicFeedRequest !== undefined,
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
          payload.publicFeedRequest === undefined &&
          payload.matterWork === undefined &&
          !bindingCreated &&
          prep.targetBindingId === prep.existingBinding?.bindingId &&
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
  prepareMatter: typeof prepareRequestMatterWork,
  envelope: CommandEnvelope<typeof MainSendCommand>,
  principal?: VerifiedHumanPrincipal,
  transfer?: MainContextTransfer,
) {
  const payload = yield* decodeSendPayload(envelope.payload).pipe(
    Effect.mapError(() => mainError("invalid_payload", { _tag: "target_invalidated" })),
  );
  const existingReceipt = yield* checkExistingMainReceipt(controlDeps, envelope, decodeSendResult);
  if (Option.isSome(existingReceipt)) return existingReceipt.value;

  const matterWork = yield* Effect.result(
    payload.matterWork
      ? prepareMatter(payload.matterWork.matterId, principal).pipe(
          Effect.catchTags({ SqlError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
        )
      : Effect.undefined,
  );
  if (Result.isFailure(matterWork))
    return yield* recordRejectedMainReceipt(
      controlDeps,
      envelope,
      mainError(reasonFromCommandError(matterWork.failure), matterWork.failure),
    );

  const prepResult = yield* Effect.result(prepareMainSend(services, envelope, payload, transfer));
  if (Result.isFailure(prepResult)) {
    // A pending internal transfer owns its retry key. Preparation ran before
    // admission and cannot establish a terminal outcome for that key.
    if (transfer) return yield* prepResult.failure;
    return yield* recordRejectedMainReceipt(controlDeps, envelope, prepResult.failure);
  }
  const prep = prepResult.success;
  const messageId = NativeMessageId.make(`msg-${uuidV4Unsafe()}`);
  const admitResult = yield* withBotLock(
    payload.botId,
    Effect.result(
      services.admission.admit(
        envelope,
        executeMainSendWriteInTx(prep, payload, messageId, matterWork.success),
      ),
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

const transferEnvelope = (
  transfer: MainContextTransfer,
  botId: BotId,
  text: string,
): CommandEnvelope<typeof MainSendCommand> => ({
  command: MainSendCommand,
  requestId: transfer.requestId,
  expectedVersion: transfer.pointerVersion,
  payload: { botId, text },
});

export const layer = Layer.effect(
  ExodusRuntimeAdapter,
  Effect.gen(function* () {
    const services = yield* collectAmbientServices();
    const controlDeps: MainControlDeps = {
      sql: services.sql,
      admission: services.admission,
      bindingExecution: services.bindingExecution,
    };
    const controls = makeMainControlHandlers(controlDeps);
    const botLocks = yield* KeyedLock.make<BotId>();
    const matterRuntime =
      yield* Effect.context<Effect.Services<ReturnType<typeof prepareRequestMatterWork>>>();

    const admitMainSend = (
      envelope: CommandEnvelope<typeof MainSendCommand>,
      principal?: VerifiedHumanPrincipal,
      transfer?: MainContextTransfer,
    ) =>
      performAdmitMainSend(
        services,
        controlDeps,
        botLocks.withLock,
        (matterId, human) =>
          prepareRequestMatterWork(matterId, human).pipe(Effect.provide(matterRuntime)),
        envelope,
        principal,
        transfer,
      );

    const sink = yield* Effect.serviceOption(EventSinkV2);
    if (Option.isSome(sink) && Option.isSome(services.sql)) {
      const sql = services.sql.value;
      yield* followMainContextTransfers(sink.value, sql, (transfer, botId, text) =>
        admitMainSend(transferEnvelope(transfer, botId, text), undefined, transfer),
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.tapError(() => Effect.logWarning("Main context reconciliation will resume")),
        Effect.retry(Schedule.spaced("1 second")),
        forkParked,
      );
    }

    const dispatchMainCommandImpl = (
      envelope: CommandEnvelope<MainRuntimeCommandTag>,
      principal?: VerifiedHumanPrincipal,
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
          if (
            ("publicFeedRequest" in envelope.payload ||
              "matterWork" in envelope.payload ||
              "matterId" in envelope.payload) &&
            !isVerifiedHumanOperatePrincipal(principal)
          )
            return Effect.fail({ _tag: "permission_denied" } as const);
          return dispatch(envelope, admitMainSend(envelope, principal));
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
      principal?: VerifiedHumanPrincipal,
    ): Effect.Effect<CommandReceipt<K>, CommandError>;
    function dispatchMainCommand(
      envelope: CommandEnvelope<MainRuntimeCommandTag>,
      principal?: VerifiedHumanPrincipal,
    ) {
      return dispatchMainCommandImpl(envelope, principal);
    }

    return ExodusRuntimeAdapter.of({
      prepareContextTransfer: Effect.fn("ExodusRuntimeAdapter.prepareContextTransfer")(
        (transfer, botId, text) => {
          const envelope = transferEnvelope(transfer, botId, text);
          return prepareMainSend(services, envelope, envelope.payload, transfer).pipe(
            Effect.asVoid,
          );
        },
      ),
      // MainService and internal continuations have no verified initiating session.
      admitMainSend: Effect.fn("ExodusRuntimeAdapter.admitInternalMainSend")(
        (envelope: CommandEnvelope<typeof MainSendCommand>) =>
          "publicFeedRequest" in envelope.payload ||
          "matterWork" in envelope.payload ||
          "matterId" in envelope.payload
            ? Effect.fail(mainError("invalid_payload", { _tag: "permission_denied" }))
            : admitMainSend(envelope),
      ),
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

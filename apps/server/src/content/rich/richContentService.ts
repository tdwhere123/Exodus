import {
  EntityVersion,
  type ProjectId,
  type BotId,
  type ConversationId,
  type RoomId,
  type ThreadId,
  type WorkItemId,
  CommandId,
} from "@exodus/contracts/protocol/identity";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  displayableSubmittedFormValues,
  RichViewActionError,
  RichViewCreateError,
  RichViewId,
  RichViewServerActionEnvelope,
  type RichComponentId,
  type RichContinuationRequest,
  type RichReplayedView,
  type RichViewActionReceipt,
  type RichViewAuthor,
  type RichViewRecord,
  type RichViewReplayResult,
} from "@exodus/contracts/content";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { deleteThreadHtmlAttachments } from "../attachment/managedAttachment.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { richContinuationEffectId } from "./richContinuationIdentity.ts";
import { RichContentSources, type ToolExecutionCredential } from "./richContentSources.ts";
import { readRichExcerptNavigation } from "./richExcerptNavigation.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  type BotCleanupDbResult,
  computePayloadDigest,
  deletePrivateViewsForBotInTx,
  deleteViewsForConversationInTx,
  findActionReceipt,
  findHtmlRenderAttachmentIdsForThreads,
  findProtectedAttachmentIdsForThreadSegments,
  findViewById,
  getContinuationDispatchStatus,
  insertActionReceipt,
  insertView,
  listActionReceiptsForViews,
  listViewsByConversation,
  readBotViewContext,
  updateViewRevision,
  updateViewStatus,
} from "./richContentStore.ts";
import {
  extractDegradedRichComponentIds,
  extractReferencedSourcesFromComponents,
  hasRenderableRichComponent,
  validateRichViewActionContinuation,
  validateRichViewWriteInput,
} from "./richContentValidation.ts";
import {
  checkLiveBotAuthorStatus,
  evaluateLiveView,
  listViewInvalidatedFallback,
  scopeFailureToActionError,
  verifyComponentsOnWrite,
  verifyLiveViewScope,
} from "./richViewAccess.ts";

const decodeServerEnvelopeResult = Schema.decodeUnknownResult(RichViewServerActionEnvelope, {
  onExcessProperty: "error",
});
const isRichViewActionError = Schema.is(RichViewActionError);
const isRichViewCreateError = Schema.is(RichViewCreateError);

const internalFault = { _tag: "internal_fault" } as const;
const createDenied = { _tag: "permission_denied" } as const;

export const ExodusUiToolName = "exodus_ui";

type CreateRichViewInput = {
  readonly viewId?: RichViewId;
  readonly title?: string | null;
  readonly components: unknown;
} & (
  | { readonly credential: ToolExecutionCredential }
  | {
      readonly author: Extract<RichViewAuthor, { readonly kind: "system" }>;
      readonly conversationId: ConversationId;
      readonly roomId?: RoomId | null;
      readonly workItemId?: WorkItemId | null;
      readonly projectId?: ProjectId | null;
    }
);

type CreateViewFailure = RichViewCreateError | typeof createDenied;

export interface CreateRichViewResult {
  readonly view: RichViewRecord;
  readonly degradedComponentIds: ReadonlyArray<RichComponentId>;
}

export interface ReviseRichViewInput {
  readonly viewId: RichViewId;
  readonly title?: string | null;
  readonly components: unknown;
}

export interface ReplayRichViewInput {
  readonly viewId: RichViewId;
  readonly excerptComponentId?: RichComponentId | undefined;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface ListRichViewsInput {
  readonly conversationId: ConversationId;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface SubmitRichActionInput {
  readonly scheduleContinuation?: (
    effect: {
      readonly id: string;
      readonly commandId: CommandId;
      readonly threadId: ThreadId;
      readonly request: RichContinuationRequest;
    },
  ) => Effect.Effect<void, RichViewActionError>;
  readonly envelope: unknown;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface CleanupRichContentResult {
  readonly deletedViewCount: number;
  readonly deletedReceiptCount: number;
  readonly cleanedThreadCount: number;
  readonly deletedAttachmentThreadIds: ReadonlyArray<string>;
  readonly deletedAttachmentIds: ReadonlyArray<string>;
}

interface AttachmentCleanupDeps {
  readonly serverConfig: Option.Option<Context.Service.Shape<typeof ServerConfig>>;
  readonly fileSystem: Option.Option<FileSystem.FileSystem>;
  readonly path: Option.Option<Path.Path>;
}

function mapActionFailure(error: unknown): RichViewActionError {
  return isRichViewActionError(error) ? error : internalFault;
}

function mapCreateFailure(error: unknown): RichViewCreateError {
  return isRichViewCreateError(error) ? error : internalFault;
}

const cleanupAttachmentFiles = Effect.fn("RichContentService.cleanupAttachmentFiles")(function* (
  dbResult: BotCleanupDbResult,
  layerFsDeps: AttachmentCleanupDeps,
) {
  const attachmentIdsByThread = yield* findHtmlRenderAttachmentIdsForThreads(
    dbResult.privateThreadIds,
  );
  const protectedAttachmentIds = yield* findProtectedAttachmentIdsForThreadSegments(
    dbResult.privateThreadIds,
  );
  const deletedAttachmentThreadIds: Array<string> = [];
  const deletedAttachmentIds: Array<string> = [];

  const runtimeConfig = yield* Effect.serviceOption(ServerConfig);
  const runtimeFs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const runtimePath = yield* Effect.serviceOption(Path.Path);

  const resolvedConfig = Option.orElse(runtimeConfig, () => layerFsDeps.serverConfig);
  const resolvedFs = Option.orElse(runtimeFs, () => layerFsDeps.fileSystem);
  const resolvedPath = Option.orElse(runtimePath, () => layerFsDeps.path);

  if (
    dbResult.privateThreadIds.length > 0 &&
    Option.isSome(resolvedConfig) &&
    Option.isSome(resolvedFs) &&
    Option.isSome(resolvedPath)
  ) {
    for (const threadId of dbResult.privateThreadIds) {
      const referencedIds = attachmentIdsByThread.get(threadId) ?? [];
      const removed = yield* deleteThreadHtmlAttachments(
        threadId,
        referencedIds,
        protectedAttachmentIds,
      ).pipe(
        Effect.provideService(ServerConfig, resolvedConfig.value),
        Effect.provideService(FileSystem.FileSystem, resolvedFs.value),
        Effect.provideService(Path.Path, resolvedPath.value),
      );
      deletedAttachmentIds.push(...removed.attachmentIds);
      if (removed.deletedCount > 0 || referencedIds.length > 0) {
        deletedAttachmentThreadIds.push(threadId);
      }
    }
  }

  return {
    deletedViewCount: dbResult.deletedViewCount,
    deletedReceiptCount: dbResult.deletedReceiptCount,
    cleanedThreadCount:
      deletedAttachmentThreadIds.length > 0
        ? deletedAttachmentThreadIds.length
        : attachmentIdsByThread.size,
    deletedAttachmentThreadIds,
    deletedAttachmentIds,
  } satisfies CleanupRichContentResult;
});

const resolveViewAuthor = Effect.fn("RichContentService.resolveViewAuthor")(function* (
  input: CreateRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (!("credential" in input)) {
    if (input.author.kind !== "system") return yield* Effect.fail(createDenied);
    const { author, conversationId, projectId = null, roomId = null, workItemId = null } = input;
    return { author, conversationId, projectId, roomId, workItemId };
  }
  const sources = yield* RichContentSources;
  const caller = yield* sources.readToolExecutionCaller(
    sourceAuth,
    input.credential,
    ExodusUiToolName,
  );
  if (caller === undefined) return yield* Effect.fail(createDenied);
  const context = yield* readBotViewContext(caller);
  if (context === undefined || (yield* checkLiveBotAuthorStatus(context.author)) !== null) {
    return yield* Effect.fail(createDenied);
  }
  return context;
});

const runCreateView = Effect.fn("RichContentService.createView")(function* (
  input: CreateRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const validated = validateRichViewWriteInput(input);
  if (!validated.ok) return yield* Effect.fail<RichViewCreateError>(validated.error);
  const viewContext = yield* resolveViewAuthor(input, sourceAuth);
  const verifiedComponents = yield* verifyComponentsOnWrite(
    validated.components,
    viewContext,
    sourceAuth,
  );
  if (!hasRenderableRichComponent(verifiedComponents)) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "no_renderable_component",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const view = yield* insertView({
    viewId: input.viewId ?? RichViewId.make(`view-${uuidV4Unsafe()}`),
    ...viewContext,
    sourceVersion: EntityVersion.make(1),
    title: validated.title,
    components: verifiedComponents,
    referencedSources: extractReferencedSourcesFromComponents(verifiedComponents),
    status: "active",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  return {
    view,
    degradedComponentIds: extractDegradedRichComponentIds(verifiedComponents),
  } satisfies CreateRichViewResult;
});

const runReviseView = Effect.fn("RichContentService.reviseView")(function* (
  input: ReviseRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const validated = validateRichViewWriteInput(input);
  if (!validated.ok) return yield* Effect.fail<RichViewCreateError>(validated.error);
  const existing = yield* findViewById(input.viewId);
  if (existing === undefined || existing.status === "deleted") return undefined;
  const verifiedComponents = yield* verifyComponentsOnWrite(
    validated.components,
    {
      author: existing.author,
      roomId: existing.roomId,
      projectId: existing.projectId,
      workItemId: existing.workItemId,
    },
    sourceAuth,
  );
  if (!hasRenderableRichComponent(verifiedComponents)) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "no_renderable_component",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* updateViewRevision({
    viewId: input.viewId,
    title: validated.title,
    components: verifiedComponents,
    referencedSources: extractReferencedSourcesFromComponents(verifiedComponents),
    updatedAt: now,
  });
});

const runListConversationViews = Effect.fn("RichContentService.listConversationViews")(function* (
  conversationId: ConversationId,
  caller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  principal?: VerifiedHumanPrincipal,
) {
  const views = yield* listViewsByConversation(conversationId);
  const replayed: Array<RichReplayedView> = [];
  for (const view of views) {
    const evaluated = yield* evaluateLiveView(view, caller, sourceAuth, principal);
    if (evaluated.kind === "ready") {
      replayed.push(evaluated.view);
    } else if (evaluated.kind === "invalidated") {
      replayed.push(listViewInvalidatedFallback(view));
    }
  }
  return replayed;
});

const runReplayView = Effect.fn("RichContentService.replayView")(function* (
  input: ReplayRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const view = yield* findViewById(input.viewId);
  if (view === undefined) {
    return { kind: "not_found", viewId: input.viewId } satisfies RichViewReplayResult;
  }
  const replay = yield* evaluateLiveView(view, input.caller, sourceAuth, input.principal);
  if (replay.kind !== "ready" || input.excerptComponentId === undefined) return replay;
  const excerpt = replay.view.components.find(
    (component) =>
      component.kind === "excerpt" && component.componentId === input.excerptComponentId,
  );
  if (excerpt?.kind !== "excerpt") return replay;
  const sources = yield* RichContentSources;
  const source = yield* sources.lookupFormalSource(excerpt.sourceRef.sourceId);
  if (
    source === undefined ||
    source.revision !== excerpt.sourceRef.revision ||
    source.deletedAt !== null ||
    source.publicationStatus !== "committed"
  )
    return replay;
  const excerptTarget = yield* readRichExcerptNavigation(source);
  return excerptTarget === undefined ? replay : { ...replay, excerptTarget };
});

const authorizeActionSources = Effect.fn("RichContentService.authorizeActionSources")(function* (
  latestView: RichViewRecord,
  viewId: RichViewId,
  caller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  principal: VerifiedHumanPrincipal | undefined,
) {
  const failAction = (error: RichViewActionError) => Effect.fail(error);
  const sources = yield* RichContentSources;
  for (const ref of latestView.referencedSources) {
    const source = yield* sources.lookupFormalSource(ref.sourceId);
    if (source !== undefined) {
      if (caller !== undefined) {
        const decision = yield* sourceAuth.authorizeSourceRead(
          caller,
          source,
        );
        if (decision.decision === "deny") {
          return yield* failAction({
            _tag: "permission_denied",
            viewId,
            reason: decision.reason,
          });
        }
      } else if (principal !== undefined && sourceAuth.authorizeHumanSourceRead !== undefined) {
        const decision = yield* sourceAuth.authorizeHumanSourceRead(principal, source);
        if (decision.decision === "deny") {
          return yield* failAction({
            _tag: "permission_denied",
            viewId,
            reason: decision.reason,
          });
        }
      } else {
        return yield* failAction({
          _tag: "permission_denied",
          viewId,
          reason: "source_scope_denied",
        });
      }
    }
    if (source === undefined || source.deletedAt !== null || source.revision !== ref.revision) {
      return yield* failAction({
        _tag: "permission_denied",
        viewId,
        reason: "source_scope_denied",
      });
    }
  }
});

const buildActionReceipt = (
  envelope: RichViewServerActionEnvelope,
  latestView: RichViewRecord,
  now: string,
  continuation: RichViewActionReceipt["continuation"],
): RichViewActionReceipt => {
  const formComponent = latestView.components.find(
    (component) => component.kind === "form" && component.componentId === envelope.componentId,
  );
  return {
    actionId: envelope.actionId,
    viewId: envelope.viewId,
    componentId: envelope.componentId,
    actionKind: envelope.actionKind,
    sourceVersion: latestView.sourceVersion,
    status: "committed",
    acceptedAt: now as RichViewActionReceipt["acceptedAt"],
    continuation,
    ...(envelope.actionKind === "choice_submit"
      ? { submittedSelection: envelope.payload.selectedOptionIds }
      : {}),
    ...(envelope.actionKind === "form_submit" && formComponent?.kind === "form"
      ? {
          submittedValues: displayableSubmittedFormValues(
            formComponent.fields,
            envelope.payload.values,
          ),
        }
      : {}),
  };
};

const commitActionReceiptInTx = Effect.fn("RichContentService.commitActionReceiptInTx")(function* (
  envelope: RichViewServerActionEnvelope,
  callerOverride: ExecutionCallerContext | undefined,
  payloadDigest: string,
  now: string,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  principal?: VerifiedHumanPrincipal,
  scheduleContinuation?: SubmitRichActionInput["scheduleContinuation"],
) {
  const failAction = (error: RichViewActionError) => Effect.fail(error);
  const latestView = yield* findViewById(envelope.viewId);
  if (latestView === undefined) {
    return yield* failAction({
      _tag: "view_invalidated",
      viewId: envelope.viewId,
      reason: "view_missing",
    });
  }
  const scopeCheck = yield* verifyLiveViewScope(latestView, callerOverride, sourceAuth, {
    enforceOriginBindingAlways: true,
    ...(principal === undefined ? {} : { principal }),
  });
  if (!scopeCheck.ok) {
    return yield* failAction(scopeFailureToActionError(envelope.viewId, scopeCheck.failure));
  }
  yield* authorizeActionSources(
    latestView,
    envelope.viewId,
    scopeCheck.callerState?.caller,
    sourceAuth,
    principal,
  );

  const existingReceipt = yield* findActionReceipt(envelope.actionId, payloadDigest);
  if (existingReceipt !== undefined) {
    if (
      existingReceipt.viewId !== envelope.viewId ||
      existingReceipt.receipt.componentId !== envelope.componentId ||
      existingReceipt.sourceVersion !== envelope.sourceVersion ||
      existingReceipt.actionKind !== envelope.actionKind ||
      existingReceipt.payloadDigest !== payloadDigest
    ) {
      return yield* failAction({
        _tag: "action_payload_conflict",
        actionId: envelope.actionId,
        viewId: envelope.viewId,
      });
    }
    return existingReceipt.receipt;
  }
  if (envelope.sourceVersion !== latestView.sourceVersion) {
    return yield* failAction({
      _tag: "version_conflict",
      viewId: envelope.viewId,
      expectedVersion: latestView.sourceVersion,
      actualVersion: envelope.sourceVersion,
    });
  }
  const checked = validateRichViewActionContinuation(envelope, latestView.components);
  if (!checked.ok) {
    return yield* failAction({
      _tag: "invalid_action",
      viewId: envelope.viewId,
      componentId: envelope.componentId,
      reason: checked.reason,
    });
  }
  const receipt = buildActionReceipt(envelope, latestView, now, checked.continuation);
  if (scheduleContinuation !== undefined && receipt.continuation !== null) {
    const caller = scopeCheck.callerState?.caller;
    if (
      caller === undefined ||
      caller.bindingId !== latestView.author.originBindingId ||
      caller.projectId !== latestView.projectId ||
      latestView.workItemId !== null ||
      caller.kind === "ephemeral_worker"
    ) {
      return yield* failAction({
        _tag: "view_invalidated",
        viewId: envelope.viewId,
        reason: "binding_invalidated",
      });
    }
    yield* scheduleContinuation({
      id: richContinuationEffectId(receipt.actionId),
      commandId: CommandId.make(richContinuationEffectId(receipt.actionId)),
      threadId: caller.threadId,
      request: {
        type: "exodus.rich.continue",
        actionId: receipt.actionId,
        viewId: receipt.viewId,
        sourceVersion: receipt.sourceVersion,
        bindingId: caller.bindingId,
        bindingGeneration: caller.generation,
        text: receipt.continuation.summaryText,
      },
    });
  }
  return yield* insertActionReceipt({
    receipt,
    payloadDigest,
    payload: envelope.payload,
    createdAt: receipt.acceptedAt,
  });
});

const runSubmitAction = Effect.fn("RichContentService.submitAction")(function* (
  input: SubmitRichActionInput,
  sql: SqlClient.SqlClient,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const decoded = decodeServerEnvelopeResult(input.envelope);
  if (Result.isFailure(decoded)) return yield* Effect.fail<RichViewActionError>(internalFault);
  const envelope = decoded.success;
  if (
    input.scheduleContinuation !== undefined &&
    envelope.actionKind === "continue_with_selection" &&
    !isVerifiedHumanOperatePrincipal(input.principal)
  ) {
    return yield* Effect.fail<RichViewActionError>({
      _tag: "permission_denied",
      viewId: envelope.viewId,
      reason: "source_scope_denied",
    });
  }
  const payloadDigest = computePayloadDigest({
    viewId: envelope.viewId,
    componentId: envelope.componentId,
    sourceVersion: envelope.sourceVersion,
    kind: envelope.actionKind,
    payload: envelope.payload,
  });
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* sql.withTransaction(
    commitActionReceiptInTx(
      envelope,
      input.caller,
      payloadDigest,
      now,
      sourceAuth,
      input.principal,
      input.scheduleContinuation,
    ),
  );
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sourceAuth = yield* SourceAuthorization;
  const sources = yield* RichContentSources;
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);
  const provideSources = Effect.provideService(RichContentSources, sources);
  const mapFault = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
    eff.pipe(
      provideSql,
      provideSources,
      Effect.mapError(() => internalFault),
    );
  const fsDeps: AttachmentCleanupDeps = {
    serverConfig: yield* Effect.serviceOption(ServerConfig),
    fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
    path: yield* Effect.serviceOption(Path.Path),
  };

  return {
    createView: (input: CreateRichViewInput) =>
      sql.withTransaction(runCreateView(input, sourceAuth)).pipe(
        provideSql,
        provideSources,
        Effect.mapError((error): CreateViewFailure =>
          error === createDenied ? createDenied : mapCreateFailure(error),
        ),
      ),
    reviseView: (input: ReviseRichViewInput) =>
      runReviseView(input, sourceAuth).pipe(
        provideSql,
        provideSources,
        Effect.mapError(mapCreateFailure),
      ),
    invalidateView: (viewId: RichViewId) =>
      mapFault(
        DateTime.now.pipe(
          Effect.flatMap((now) =>
            updateViewStatus({ viewId, status: "invalidated", now: DateTime.formatIso(now) }),
          ),
        ),
      ),
    listConversationViews: (
      conversationId: ConversationId,
      caller?: ExecutionCallerContext,
      options?: { readonly principal?: VerifiedHumanPrincipal },
    ) => mapFault(runListConversationViews(conversationId, caller, sourceAuth, options?.principal)),
    listViews: (input: ListRichViewsInput) =>
      mapFault(
        Effect.gen(function* () {
          const views = yield* runListConversationViews(
            input.conversationId,
            input.caller,
            sourceAuth,
            input.principal,
          );
          const actionReceipts = yield* listActionReceiptsForViews(
            views.map((view) => view.viewId),
          );
          return { views, actionReceipts };
        }),
      ),
    replayView: (input: ReplayRichViewInput) => {
      const replay = runReplayView(input, sourceAuth);
      return mapFault(
        input.excerptComponentId === undefined ? replay : sql.withTransaction(replay),
      );
    },
    submitAction: Effect.fn("RichContentService.submitAndReadDispatch")(
      function* (input: SubmitRichActionInput) {
        const receipt = yield* runSubmitAction(input, sql, sourceAuth);
        if (input.scheduleContinuation === undefined) return receipt;
        return yield* getContinuationDispatchStatus(receipt);
      },
      provideSql,
      provideSources,
      Effect.mapError(mapActionFailure),
    ),
    cleanupForBot: (botId: BotId) =>
      mapFault(
        deletePrivateViewsForBotInTx(botId).pipe(
          Effect.flatMap((dbResult) => cleanupAttachmentFiles(dbResult, fsDeps)),
        ),
      ),
    cleanupForConversation: (conversationId: ConversationId) =>
      mapFault(
        deleteViewsForConversationInTx(conversationId).pipe(
          Effect.flatMap((dbResult) => cleanupAttachmentFiles(dbResult, fsDeps)),
        ),
      ),
  };
});

export class RichContentService extends Context.Service<
  RichContentService,
  {
    readonly createView: (
      input: CreateRichViewInput,
    ) => Effect.Effect<CreateRichViewResult, CreateViewFailure>;
    readonly reviseView: (
      input: ReviseRichViewInput,
    ) => Effect.Effect<RichViewRecord | undefined, RichViewCreateError>;
    readonly invalidateView: (
      viewId: RichViewId,
    ) => Effect.Effect<boolean, { readonly _tag: "internal_fault" }>;
    readonly listConversationViews: (
      conversationId: ConversationId,
      caller?: ExecutionCallerContext,
      options?: { readonly principal?: VerifiedHumanPrincipal },
    ) => Effect.Effect<ReadonlyArray<RichReplayedView>, { readonly _tag: "internal_fault" }>;
    readonly listViews: (input: ListRichViewsInput) => Effect.Effect<
      {
        readonly views: ReadonlyArray<RichReplayedView>;
        readonly actionReceipts: ReadonlyArray<RichViewActionReceipt>;
      },
      { readonly _tag: "internal_fault" }
    >;
    readonly replayView: (
      input: ReplayRichViewInput,
    ) => Effect.Effect<RichViewReplayResult, { readonly _tag: "internal_fault" }>;
    readonly submitAction: (
      input: SubmitRichActionInput,
    ) => Effect.Effect<RichViewActionReceipt, RichViewActionError>;
    readonly cleanupForBot: (
      botId: BotId,
    ) => Effect.Effect<CleanupRichContentResult, { readonly _tag: "internal_fault" }>;
    readonly cleanupForConversation: (
      conversationId: ConversationId,
    ) => Effect.Effect<CleanupRichContentResult, { readonly _tag: "internal_fault" }>;
  }
>()("@exodus/server/content/rich/richContentService") {
  static readonly layer = Layer.effect(RichContentService, make);
}

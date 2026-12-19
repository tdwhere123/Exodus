import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  RichViewActionError,
  RichViewCreateError,
  RichViewId,
  type RichComponentId,
  type RichContentSaveResponse,
  type RichReplayedView,
  type RichSavedViewsScope,
  type RichViewActionReceipt,
  type RichViewAuthor,
  type RichViewRecord,
  type RichViewReplayResult,
} from "@exodus/contracts/content";
import {
  EntityVersion,
  type BotId,
  type ConversationId,
  type ProjectId,
  type RoomId,
  type WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import {
  cleanupAttachmentFiles,
  runSubmitAction,
  type AttachmentCleanupDeps,
  type CleanupRichContentResult,
  type SubmitRichActionInput,
} from "./richContentActionService.ts";
import {
  deletePrivateViewsForBotInTx,
  deleteViewsForConversationInTx,
  readBotViewContext,
  readConversationState,
  readLatestBindingForConversation,
} from "./richContentLifecycleStore.ts";
import { RichContentSources, type ToolExecutionCredential } from "./richContentSources.ts";
import {
  findViewById,
  getContinuationDispatchStatus,
  insertView,
  listActionReceiptsForViews,
  listSavedViews as listSavedViewRecords,
  listViewsByConversation,
  updateViewRevision,
  updateViewSaveMetadata,
  updateViewStatus,
} from "./richContentStore.ts";
import { validateRichViewWriteInput, validateSavedViewName } from "./richContentValidation.ts";
import { readRichExcerptNavigation } from "./richExcerptNavigation.ts";
import {
  extractDegradedRichComponentIds,
  extractReferencedSourcesFromNodes,
  findRichUiNodeById,
  hasRenderableRichComponent,
} from "./richPrimitiveValidation.ts";
import {
  checkLiveBotAuthorStatus,
  evaluateLiveView,
  evaluateSourceRefAccess,
  listViewInvalidatedFallback,
  verifyLiveViewScope,
  verifyNodesOnWrite,
} from "./richViewAccess.ts";

const isRichViewActionError = Schema.is(RichViewActionError);
const isRichViewCreateError = Schema.is(RichViewCreateError);

const internalFault = { _tag: "internal_fault" } as const;
const createDenied = { _tag: "permission_denied" } as const;

export const ExodusUiToolName = "exodus_ui";

type CreateRichViewInput = {
  readonly viewId?: RichViewId;
  readonly title?: string | null;
  readonly state?: unknown;
  readonly nodes: unknown;
  readonly savedName?: string | null;
  readonly pinned?: boolean;
  readonly reusable?: boolean;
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

export type ReviseRichViewInput = {
  readonly viewId: RichViewId;
  readonly expectedVersion: EntityVersion;
  readonly title?: string | null;
  readonly state?: unknown;
  readonly nodes: unknown;
};

export interface CreateRichViewResult {
  readonly view: RichViewRecord;
  readonly degradedComponentIds: ReadonlyArray<RichComponentId>;
}

export interface ReplayRichViewInput {
  readonly viewId: RichViewId;
  readonly conversationId?: ConversationId;
  readonly excerptComponentId?: RichComponentId;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface ListRichViewsInput {
  readonly conversationId: ConversationId;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface ListSavedRichViewsInput {
  readonly conversationId?: ConversationId;
  readonly scope?: RichSavedViewsScope;
  readonly pinnedOnly?: boolean;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface SaveRichViewInput {
  readonly viewId: RichViewId;
  readonly savedName?: string | null;
  readonly pinned?: boolean;
  readonly reusable?: boolean;
  readonly conversationId?: ConversationId;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

export interface ReuseRichViewInput {
  readonly sourceViewId: RichViewId;
  readonly conversationId: ConversationId;
  readonly savedName?: string | null;
  readonly pinned?: boolean;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
}

type CreateViewFailure =
  | RichViewCreateError
  | { readonly _tag: "permission_denied" }
  | { readonly _tag: "binding_invalidated" };

function mapCreateFailure(error: unknown): CreateViewFailure {
  if (isRichViewCreateError(error)) return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    (error._tag === "permission_denied" || error._tag === "binding_invalidated")
  ) {
    return error as CreateViewFailure;
  }
  return internalFault;
}

const mapActionFailure = (error: unknown): RichViewActionError =>
  isRichViewActionError(error) ? error : internalFault;

const resolveViewAuthor = Effect.fn("RichContentService.resolveViewAuthor")(function* (
  input: CreateRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (!("credential" in input)) {
    const context = {
      author: input.author,
      conversationId: input.conversationId,
      roomId: input.roomId ?? null,
      workItemId: input.workItemId ?? null,
      projectId: input.projectId ?? null,
    };
    const conversation = yield* readConversationState(context.conversationId);
    if (conversation === undefined) return yield* Effect.fail<CreateViewFailure>(createDenied);
    return context;
  }
  const decision = yield* sourceAuth.authorizeExecution(input.credential);
  if (decision.decision === "deny") {
    return yield* Effect.fail<CreateViewFailure>({ _tag: "binding_invalidated" });
  }
  const caller = yield* (yield* RichContentSources).readToolExecutionCaller(
    sourceAuth,
    input.credential,
    ExodusUiToolName,
  );
  if (caller === undefined) return yield* Effect.fail<CreateViewFailure>(createDenied);
  const botFailure = yield* checkLiveBotAuthorStatus({
    kind: "bot",
    botId: caller.botId,
    originBindingId: caller.bindingId,
  });
  if (botFailure !== null) return yield* Effect.fail<CreateViewFailure>(createDenied);
  const context = yield* readBotViewContext(caller);
  if (context === undefined) return yield* Effect.fail<CreateViewFailure>(createDenied);
  if (context.projectId !== null) {
    const projectDecision = yield* sourceAuth.authorizeProjectAccess(caller, context.projectId);
    if (projectDecision.decision === "deny")
      return yield* Effect.fail<CreateViewFailure>(createDenied);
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
  const verifiedNodes = yield* verifyNodesOnWrite(validated.nodes, viewContext, sourceAuth);
  if (!hasRenderableRichComponent(verifiedNodes)) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "no_renderable_component",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const pinned = input.pinned ?? false;
  const reusable = input.reusable ?? false;
  const savedAt = validated.savedName !== null || pinned || reusable ? now : null;
  const view = yield* insertView({
    viewId: input.viewId ?? RichViewId.make(`view-${uuidV4Unsafe()}`),
    ...viewContext,
    sourceVersion: EntityVersion.make(1),
    title: validated.title,
    state: validated.state,
    nodes: verifiedNodes,
    referencedSources: extractReferencedSourcesFromNodes(verifiedNodes),
    savedName: validated.savedName,
    pinned,
    reusable,
    savedAt,
    status: "active",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  return {
    view,
    degradedComponentIds: extractDegradedRichComponentIds(verifiedNodes),
  } satisfies CreateRichViewResult;
});

const runReviseView = Effect.fn("RichContentService.reviseView")(function* (
  input: ReviseRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const validated = validateRichViewWriteInput(input);
  if (!validated.ok) return yield* Effect.fail<RichViewCreateError>(validated.error);
  const existing = yield* findViewById(input.viewId);
  if (
    existing === undefined ||
    existing.status !== "active" ||
    existing.sourceVersion !== input.expectedVersion
  ) {
    return undefined;
  }
  const verifiedNodes = yield* verifyNodesOnWrite(
    validated.nodes,
    {
      author: existing.author,
      roomId: existing.roomId,
      projectId: existing.projectId,
      workItemId: existing.workItemId,
    },
    sourceAuth,
  );
  if (!hasRenderableRichComponent(verifiedNodes)) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "no_renderable_component",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* updateViewRevision({
    viewId: input.viewId,
    expectedVersion: input.expectedVersion,
    title: validated.title,
    state: validated.state,
    nodes: verifiedNodes,
    referencedSources: extractReferencedSourcesFromNodes(verifiedNodes),
    updatedAt: now,
  });
});

const canReadRetiredReceipts = Effect.fn("RichContentService.canReadRetiredReceipts")(function* (
  view: RichViewRecord,
  caller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  conversationId: ConversationId,
  principal?: VerifiedHumanPrincipal,
) {
  const scope = yield* verifyLiveViewScope(view, caller, sourceAuth, {
    enforceOriginBindingAlways: false,
    readRetiredReceiptHistory: true,
    targetConversationId: conversationId,
    ...(principal === undefined ? {} : { principal }),
  });
  if (!scope.ok) return false;
  for (const ref of view.referencedSources) {
    const access = yield* evaluateSourceRefAccess(
      ref,
      { view, ...scope, ...(principal === undefined ? {} : { principal }) },
      sourceAuth,
    );
    if (!access.ok) return false;
  }
  return true;
});

const runListConversationViews = Effect.fn("RichContentService.listConversationViews")(function* (
  conversationId: ConversationId,
  caller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  principal?: VerifiedHumanPrincipal,
  includeReceipts = false,
) {
  const views = yield* listViewsByConversation(conversationId);
  const replayed: Array<RichReplayedView> = [];
  const receiptViewIds: Array<RichViewId> = [];
  for (const view of views) {
    if (view.status === "invalidated") {
      replayed.push(listViewInvalidatedFallback(view));
      if (
        includeReceipts &&
        (yield* canReadRetiredReceipts(view, caller, sourceAuth, conversationId, principal))
      ) {
        receiptViewIds.push(view.viewId);
      }
      continue;
    }
    const evaluated = yield* evaluateLiveView(view, caller, sourceAuth, principal, conversationId);
    if (evaluated.kind === "ready") {
      replayed.push(evaluated.view);
      if (includeReceipts) receiptViewIds.push(view.viewId);
    } else if (evaluated.kind === "invalidated") {
      replayed.push(listViewInvalidatedFallback(view));
    }
  }
  return { views: replayed, receiptViewIds };
});

const runListSavedViews = Effect.fn("RichContentService.listSavedViews")(function* (
  input: ListSavedRichViewsInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const rows = yield* listSavedViewRecords({
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
    scope: input.scope ?? "all",
    pinnedOnly: input.pinnedOnly ?? false,
  });
  const targetConversationId = input.conversationId ?? input.caller?.conversationId;
  const views: Array<RichReplayedView> = [];
  for (const view of rows) {
    const evaluated = yield* evaluateLiveView(
      view,
      input.caller,
      sourceAuth,
      input.principal,
      targetConversationId,
    );
    if (evaluated.kind === "ready") views.push(evaluated.view);
  }
  const actionReceipts = yield* listActionReceiptsForViews(views.map((view) => view.viewId));
  return { views, actionReceipts };
});

const runReplayView = Effect.fn("RichContentService.replayView")(function* (
  input: ReplayRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const view = yield* findViewById(input.viewId);
  if (view === undefined)
    return { kind: "not_found", viewId: input.viewId } satisfies RichViewReplayResult;
  const replay = yield* evaluateLiveView(
    view,
    input.caller,
    sourceAuth,
    input.principal,
    input.conversationId,
  );
  if (replay.kind !== "ready" || input.excerptComponentId === undefined) return replay;
  const excerpt = findRichUiNodeById(replay.view.nodes, input.excerptComponentId);
  if (excerpt?.[0] !== "excerpt") return replay;
  const source = yield* (yield* RichContentSources).lookupFormalSource(
    excerpt[1].sourceRef.sourceId,
  );
  if (
    source === undefined ||
    source.revision !== excerpt[1].sourceRef.revision ||
    source.deletedAt !== null ||
    source.publicationStatus !== "committed"
  ) {
    return replay;
  }
  const excerptTarget = yield* readRichExcerptNavigation(source);
  return excerptTarget === undefined ? replay : { ...replay, excerptTarget };
});

const runSaveView = Effect.fn("RichContentService.saveView")(function* (
  input: SaveRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (input.caller === undefined && !isVerifiedHumanOperatePrincipal(input.principal)) {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: "permission_denied",
    } satisfies RichContentSaveResponse;
  }
  const nameCheck = validateSavedViewName(input.savedName);
  if (!nameCheck.ok) {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: "invalid_saved_name",
    } satisfies RichContentSaveResponse;
  }
  const existing = yield* findViewById(input.viewId);
  if (existing === undefined || existing.status === "deleted") {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: "view_missing",
    } satisfies RichContentSaveResponse;
  }
  const scopeCheck = yield* verifyLiveViewScope(existing, input.caller, sourceAuth, {
    enforceOriginBindingAlways: false,
    ...(input.principal === undefined ? {} : { principal: input.principal }),
    ...(input.conversationId === undefined ? {} : { targetConversationId: input.conversationId }),
  });
  if (!scopeCheck.ok) {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: scopeCheck.failure.reason,
    } satisfies RichContentSaveResponse;
  }
  const nextSavedName = input.savedName === undefined ? existing.savedName : nameCheck.value;
  const nextPinned = input.pinned ?? existing.pinned;
  const nextReusable = input.reusable ?? existing.reusable;
  const now = DateTime.formatIso(yield* DateTime.now);
  const nextSavedAt =
    nextSavedName !== null || nextPinned || nextReusable ? (existing.savedAt ?? now) : null;
  const candidate = {
    ...existing,
    savedName: nextSavedName,
    pinned: nextPinned,
    reusable: nextReusable,
    savedAt: nextSavedAt,
    updatedAt: now,
  };
  const replayed = yield* evaluateLiveView(
    candidate,
    input.caller,
    sourceAuth,
    input.principal,
    input.conversationId,
  );
  if (replayed.kind !== "ready") {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: replayed.kind === "invalidated" ? replayed.reason : "view_missing",
    } satisfies RichContentSaveResponse;
  }
  if (!(yield* updateViewSaveMetadata(candidate))) {
    return {
      kind: "rejected",
      viewId: input.viewId,
      reason: "view_missing",
    } satisfies RichContentSaveResponse;
  }
  return { kind: "saved", view: replayed.view } satisfies RichContentSaveResponse;
});

const runReuseView = Effect.fn("RichContentService.reuseView")(function* (
  input: ReuseRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (input.caller === undefined && !isVerifiedHumanOperatePrincipal(input.principal)) {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: "permission_denied",
    } satisfies RichContentSaveResponse;
  }
  const nameCheck = validateSavedViewName(input.savedName);
  if (!nameCheck.ok) {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: "invalid_saved_name",
    } satisfies RichContentSaveResponse;
  }
  const sourceView = yield* findViewById(input.sourceViewId);
  if (sourceView === undefined || sourceView.status === "deleted") {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: "view_missing",
    } satisfies RichContentSaveResponse;
  }
  if (!sourceView.reusable && sourceView.conversationId !== input.conversationId) {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: "cross_conversation_denied",
    } satisfies RichContentSaveResponse;
  }
  const targetConversation = yield* readConversationState(input.conversationId);
  if (targetConversation === undefined) {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: "conversation_unreachable",
    } satisfies RichContentSaveResponse;
  }
  const replayed = yield* evaluateLiveView(
    sourceView,
    input.caller,
    sourceAuth,
    input.principal,
    input.conversationId,
  );
  if (replayed.kind !== "ready") {
    return {
      kind: "rejected",
      viewId: input.sourceViewId,
      reason: replayed.kind === "invalidated" ? replayed.reason : "view_missing",
    } satisfies RichContentSaveResponse;
  }
  const resolvedBinding =
    input.caller !== undefined || targetConversation.botId === null
      ? undefined
      : yield* readLatestBindingForConversation(input.conversationId);
  const targetBinding =
    input.caller !== undefined
      ? { kind: "bot" as const, botId: input.caller.botId, originBindingId: input.caller.bindingId }
      : resolvedBinding !== undefined
        ? {
            kind: "bot" as const,
            botId: resolvedBinding.caller.botId,
            originBindingId: resolvedBinding.caller.bindingId,
          }
        : { kind: "system" as const, originBindingId: null };
  const targetProjectId = input.caller?.projectId ?? resolvedBinding?.caller.projectId ?? null;
  const now = DateTime.formatIso(yield* DateTime.now);
  const nextSavedName = input.savedName === undefined ? sourceView.savedName : nameCheck.value;
  const nextPinned = input.pinned ?? false;
  const candidate = {
    viewId: RichViewId.make(`view-${uuidV4Unsafe()}`),
    author: targetBinding,
    conversationId: input.conversationId,
    roomId: targetConversation.roomId === null ? null : (targetConversation.roomId as RoomId),
    workItemId: null,
    projectId: targetProjectId,
    sourceVersion: EntityVersion.make(1),
    title: replayed.view.title,
    state: replayed.view.state,
    nodes: replayed.view.nodes,
    referencedSources: extractReferencedSourcesFromNodes(replayed.view.nodes),
    savedName: nextSavedName,
    pinned: nextPinned,
    reusable: false,
    savedAt: nextSavedName !== null || nextPinned ? now : null,
    status: "active",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  } satisfies RichViewRecord;
  const verifiedNew = yield* evaluateLiveView(
    candidate,
    input.caller,
    sourceAuth,
    input.principal,
    input.conversationId,
  );
  if (verifiedNew.kind !== "ready") {
    return {
      kind: "rejected",
      viewId: candidate.viewId,
      reason: verifiedNew.kind === "invalidated" ? verifiedNew.reason : "view_missing",
    } satisfies RichContentSaveResponse;
  }
  yield* insertView(candidate);
  return { kind: "saved", view: verifiedNew.view } satisfies RichContentSaveResponse;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sources = yield* RichContentSources;
  const sourceAuth = yield* SourceAuthorization;

  const fsDeps: AttachmentCleanupDeps = {
    serverConfig: yield* Effect.serviceOption(ServerConfig),
    fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
    path: yield* Effect.serviceOption(Path.Path),
  };
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);
  const provideSources = Effect.provideService(RichContentSources, sources);
  const mapFault = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient | RichContentSources>) =>
    effect.pipe(
      provideSql,
      provideSources,
      Effect.mapError(() => internalFault),
    );

  return {
    authorizeCreateView: (
      credential: ToolExecutionCredential,
    ): Effect.Effect<void, CreateViewFailure> =>
      resolveViewAuthor({ credential, nodes: [] }, sourceAuth).pipe(
        Effect.asVoid,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(RichContentSources, sources),
        Effect.mapError(mapCreateFailure),
      ),
    createView: (input: CreateRichViewInput) =>
      runCreateView(input, sourceAuth).pipe(
        sql.withTransaction,
        provideSql,
        provideSources,
        Effect.mapError(mapCreateFailure),
      ),
    reviseView: (input: ReviseRichViewInput) =>
      runReviseView(input, sourceAuth).pipe(
        provideSql,
        provideSources,
        Effect.mapError((error) => (isRichViewCreateError(error) ? error : internalFault)),
      ),
    invalidateView: (viewId: RichViewId) =>
      mapFault(
        Effect.gen(function* () {
          const now = DateTime.formatIso(yield* DateTime.now);
          return yield* updateViewStatus({ viewId, status: "invalidated", now });
        }),
      ),
    listConversationViews: (
      conversationId: ConversationId,
      caller?: ExecutionCallerContext,
      options?: { readonly principal?: VerifiedHumanPrincipal },
    ) =>
      mapFault(
        runListConversationViews(conversationId, caller, sourceAuth, options?.principal),
      ).pipe(Effect.map(({ views }) => views)),
    listViews: (input: ListRichViewsInput) =>
      mapFault(
        Effect.gen(function* () {
          const { views, receiptViewIds } = yield* runListConversationViews(
            input.conversationId,
            input.caller,
            sourceAuth,
            input.principal,
            true,
          );
          const actionReceipts = yield* listActionReceiptsForViews(receiptViewIds);
          return { views, actionReceipts };
        }),
      ),
    listSavedViews: (input: ListSavedRichViewsInput) =>
      mapFault(runListSavedViews(input, sourceAuth)),
    // Read omitted metadata and revalidate the candidate under the same writer lock.
    saveView: (input: SaveRichViewInput) =>
      mapFault(sql.withTransaction(runSaveView(input, sourceAuth))),
    reuseView: (input: ReuseRichViewInput) =>
      mapFault(sql.withTransaction(runReuseView(input, sourceAuth))),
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
    readonly authorizeCreateView: (
      credential: ToolExecutionCredential,
    ) => Effect.Effect<void, CreateViewFailure>;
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
    readonly listSavedViews: (input: ListSavedRichViewsInput) => Effect.Effect<
      {
        readonly views: ReadonlyArray<RichReplayedView>;
        readonly actionReceipts: ReadonlyArray<RichViewActionReceipt>;
      },
      { readonly _tag: "internal_fault" }
    >;
    readonly saveView: (
      input: SaveRichViewInput,
    ) => Effect.Effect<RichContentSaveResponse, { readonly _tag: "internal_fault" }>;
    readonly reuseView: (
      input: ReuseRichViewInput,
    ) => Effect.Effect<RichContentSaveResponse, { readonly _tag: "internal_fault" }>;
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

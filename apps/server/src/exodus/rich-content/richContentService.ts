import type { ProjectId } from "@exodus/contracts";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import {
  type BotId,
  type ConversationId,
  EntityVersion,
  type ExecutionCallerContext,
  type RichComponentId,
  RichReplayedView,
  type RichUiComponent,
  type RichUiInvalidatedComponent,
  type RichUiPersistedComponent,
  RichViewActionError,
  type RichViewActionReceipt,
  type RichViewAuthor,
  RichViewCreateError,
  RichViewId,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewRecord,
  type RichViewReplayResult,
  RichViewServerActionEnvelope,
  type RoomId,
  type WorkItemId,
  extractDegradedRichComponentIds,
  extractReferencedSourcesFromComponents,
  toRichViewInvalidationReason,
  validateRichViewActionContinuation,
  validateRichViewWriteInput,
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
import * as SqlClient from "effect/sql/SqlClient";

import { deleteThreadHtmlAttachments } from "../../attachments/managedAttachment.ts";
import { ServerConfig } from "../../config.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { readToolExecutionCaller, type ToolExecutionCredential } from "../mcp/personaAccess.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";
import {
  type BotCleanupDbResult,
  type LiveBindingState,
  computePayloadDigest,
  deletePrivateViewsForBotInTx,
  deleteViewsForConversationInTx,
  findActionReceipt,
  findHtmlRenderAttachmentIdsForThreads,
  findProtectedAttachmentIdsForThreadSegments,
  findViewById,
  insertActionReceipt,
  insertView,
  isRoomMemberActive,
  listViewsByConversation,
  readBotState,
  readBotViewContext,
  readCallerFromBinding,
  readConversationState,
  readProjectGrantStatus,
  readRoomExists,
  updateViewRevision,
  updateViewStatus,
} from "./richContentStore.ts";

const decodeServerEnvelopeResult = Schema.decodeUnknownResult(RichViewServerActionEnvelope, {
  onExcessProperty: "error",
});
const decodeReplayedView = Schema.decodeUnknownSync(RichReplayedView);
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
  readonly caller?: ExecutionCallerContext;
}

export interface SubmitRichActionInput {
  readonly envelope: unknown;
  readonly caller?: ExecutionCallerContext;
}

export interface CleanupRichContentResult {
  readonly deletedViewCount: number;
  readonly deletedReceiptCount: number;
  readonly cleanedThreadCount: number;
  readonly deletedAttachmentThreadIds: ReadonlyArray<string>;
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

function callersMatch(left: ExecutionCallerContext, right: ExecutionCallerContext): boolean {
  return (
    left.bindingId === right.bindingId &&
    left.conversationId === right.conversationId &&
    left.botId === right.botId &&
    left.kind === right.kind &&
    left.generation === right.generation &&
    left.projectId === right.projectId &&
    left.threadId === right.threadId
  );
}

type ViewScopeFailure =
  | { readonly kind: "view_invalidated"; readonly reason: RichViewInvalidationReason }
  | { readonly kind: "permission_denied"; readonly reason: RichViewPermissionDenyReason };

const scopeInvalidated = (reason: RichViewInvalidationReason): ViewScopeFailure => ({
  kind: "view_invalidated",
  reason,
});

const scopeDenied = (reason: RichViewPermissionDenyReason): ViewScopeFailure => ({
  kind: "permission_denied",
  reason,
});

type VerifiedCallerResult =
  | { readonly ok: true; readonly callerState: LiveBindingState | undefined }
  | { readonly ok: false; readonly reason: RichViewPermissionDenyReason };

type ScopeCheckResult =
  | { readonly ok: true; readonly callerState: LiveBindingState | undefined }
  | { readonly ok: false; readonly failure: ViewScopeFailure };

function scopeFailureToActionError(
  viewId: RichViewId,
  failure: ViewScopeFailure,
): RichViewActionError {
  return failure.kind === "view_invalidated"
    ? { _tag: "view_invalidated", viewId, reason: failure.reason }
    : { _tag: "permission_denied", viewId, reason: failure.reason };
}

const checkLiveBotAuthorStatus = Effect.fn("RichContentService.checkLiveBotAuthorStatus")(
  function* (author: RichViewAuthor) {
    if (author.kind !== "bot") return null;
    const bot = yield* readBotState(author.botId);
    if (bot === undefined || bot.lifecycle === "deleted" || bot.deletionBarrierAt !== null) {
      return "author_bot_deleted" as const;
    }
    return bot.lifecycle !== "active" ? ("author_bot_inactive" as const) : null;
  },
);

const resolveInvalidBindingDenyReason = Effect.fn(
  "RichContentService.resolveInvalidBindingDenyReason",
)(function* (binding: LiveBindingState, projectId: ProjectId | null) {
  if (binding.invalidationReason === "grant_revoked" && projectId !== null) {
    if ((yield* readProjectGrantStatus(binding.caller.botId, projectId)) !== "active") {
      return "project_grant_revoked" as const;
    }
  }
  return "binding_invalidated" as const;
});

const resolveVerifiedCallerState = Effect.fn("RichContentService.resolveVerifiedCallerState")(
  function* (
    view: Pick<RichViewRecord, "author" | "conversationId" | "roomId" | "projectId">,
    explicitCaller?: ExecutionCallerContext,
  ) {
    const deny = (reason: RichViewPermissionDenyReason): VerifiedCallerResult => ({
      ok: false,
      reason,
    });
    const allow = (callerState: LiveBindingState | undefined): VerifiedCallerResult => ({
      ok: true,
      callerState,
    });
    if (explicitCaller === undefined) {
      if (view.author.originBindingId === null) {
        return view.author.kind === "bot" ? deny("binding_invalidated") : allow(undefined);
      }
      const originState = yield* readCallerFromBinding(view.author.originBindingId);
      return originState === undefined ? deny("binding_invalidated") : allow(originState);
    }
    if (explicitCaller.conversationId !== view.conversationId) {
      return deny("cross_conversation_denied");
    }
    const liveBinding = yield* readCallerFromBinding(explicitCaller.bindingId);
    if (liveBinding === undefined || !callersMatch(liveBinding.caller, explicitCaller)) {
      return deny("binding_invalidated");
    }
    const callerBot = yield* readBotState(explicitCaller.botId);
    if (
      callerBot === undefined ||
      callerBot.lifecycle !== "active" ||
      callerBot.deletionBarrierAt !== null
    ) {
      return deny("bot_not_active");
    }
    if (view.roomId === null) {
      if (
        explicitCaller.kind === "room_member" ||
        (view.author.kind === "bot" && explicitCaller.botId !== view.author.botId)
      ) {
        return deny("cross_conversation_denied");
      }
    } else if (
      explicitCaller.kind !== "room_member" ||
      !(yield* isRoomMemberActive(view.roomId, explicitCaller.botId))
    ) {
      return deny("room_membership_denied");
    }
    if (liveBinding.status !== "valid") {
      return deny(yield* resolveInvalidBindingDenyReason(liveBinding, view.projectId));
    }
    return allow(liveBinding);
  },
);

const evaluateReplayComponent = Effect.fn("RichContentService.evaluateReplayComponent")(function* (
  component: RichUiComponent,
  view: Pick<RichViewRecord, "author" | "roomId" | "projectId">,
  callerState: LiveBindingState | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (component.kind !== "excerpt" && component.kind !== "artifact_preview") {
    return component;
  }
  const invalidate = (
    reason: RichUiInvalidatedComponent["reason"],
  ): RichUiInvalidatedComponent => ({
    kind: "invalidated",
    componentId: component.componentId,
    originalKind: component.kind,
    sourceRef: component.sourceRef,
    reason,
  });

  const source = yield* lookupFormalSource(component.sourceRef.sourceId);
  if (source === undefined) return invalidate("not_found");
  if (source.deletedAt !== null) return invalidate("deleted");
  if (source.revision !== component.sourceRef.revision) return invalidate("revision_mismatch");
  if (view.roomId !== null && view.author.kind === "bot") {
    if (!(yield* isRoomMemberActive(view.roomId, view.author.botId))) {
      return invalidate("unauthorized");
    }
  }
  if (callerState === undefined) {
    return view.author.kind === "bot" || view.projectId !== null
      ? invalidate("unauthorized")
      : component;
  }
  if (callerState.status !== "valid") {
    const targetProjectId =
      source.owner.kind === "project" ? source.owner.projectId : view.projectId;
    const reason = yield* resolveInvalidBindingDenyReason(callerState, targetProjectId);
    return invalidate(
      reason === "project_grant_revoked" ? "project_grant_revoked" : "unauthorized",
    );
  }
  const decision = yield* sourceAuth.authorizeSourceRead(callerState.caller, source);
  if (decision.decision === "deny") {
    return invalidate(
      decision.reason === "project_grant_revoked" || decision.reason === "project_grant_missing"
        ? "project_grant_revoked"
        : "unauthorized",
    );
  }
  return component;
});

const verifyComponentsOnWrite = Effect.fn("RichContentService.verifyComponentsOnWrite")(function* (
  components: ReadonlyArray<RichUiPersistedComponent>,
  viewContext: Pick<RichViewRecord, "author" | "roomId" | "projectId">,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const callerState =
    viewContext.author.originBindingId === null
      ? undefined
      : yield* readCallerFromBinding(viewContext.author.originBindingId);
  const verified: Array<RichUiPersistedComponent> = [];
  for (const component of components) {
    verified.push(yield* evaluateReplayComponent(component, viewContext, callerState, sourceAuth));
  }
  return verified;
});

const verifyViewIdentityAndRoom = Effect.fn("RichContentService.verifyViewIdentityAndRoom")(
  function* (view: RichViewRecord) {
    if (view.status === "deleted") return scopeInvalidated("view_deleted");
    if (view.status === "invalidated") return scopeInvalidated("view_invalidated");
    const botFailure = yield* checkLiveBotAuthorStatus(view.author);
    if (botFailure !== null) return scopeInvalidated(botFailure);
    if ((yield* readConversationState(view.conversationId)) === undefined) {
      return scopeDenied("conversation_unreachable");
    }
    if (view.roomId !== null) {
      if (!(yield* readRoomExists(view.roomId))) return scopeDenied("conversation_unreachable");
      if (
        view.author.kind === "bot" &&
        !(yield* isRoomMemberActive(view.roomId, view.author.botId))
      ) {
        return scopeDenied("room_membership_denied");
      }
    }
    return null;
  },
);

const verifyViewProjectScope = Effect.fn("RichContentService.verifyViewProjectScope")(function* (
  view: RichViewRecord,
  callerState: LiveBindingState | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  if (view.projectId === null) return null;
  if (
    view.author.kind === "bot" &&
    (yield* readProjectGrantStatus(view.author.botId, view.projectId)) !== "active"
  ) {
    return scopeDenied("project_grant_revoked");
  }
  if (view.author.originBindingId !== null) {
    const originBinding =
      callerState !== undefined && callerState.caller.bindingId === view.author.originBindingId
        ? callerState
        : yield* readCallerFromBinding(view.author.originBindingId);
    if (originBinding === undefined || originBinding.status !== "valid") {
      return scopeDenied("binding_invalidated");
    }
  }
  if (callerState !== undefined) {
    const decision = yield* sourceAuth.authorizeProjectAccess(callerState.caller, view.projectId);
    if (decision.decision === "deny") return scopeDenied(decision.reason);
  }
  return null;
});

const verifyLiveViewScope = Effect.fn("RichContentService.verifyLiveViewScope")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  options: { readonly enforceOriginBindingAlways: boolean },
) {
  const fail = (failure: ViewScopeFailure): ScopeCheckResult => ({ ok: false, failure });
  const baseFailure = yield* verifyViewIdentityAndRoom(view);
  if (baseFailure !== null) return fail(baseFailure);

  const resolvedCaller = yield* resolveVerifiedCallerState(view, explicitCaller);
  if (!resolvedCaller.ok) return fail(scopeDenied(resolvedCaller.reason));
  const callerState = resolvedCaller.callerState;

  if (
    options.enforceOriginBindingAlways &&
    callerState !== undefined &&
    callerState.status !== "valid"
  ) {
    return fail(scopeDenied(yield* resolveInvalidBindingDenyReason(callerState, view.projectId)));
  }
  const projectFailure = yield* verifyViewProjectScope(view, callerState, sourceAuth);
  if (projectFailure !== null) return fail(projectFailure);

  return { ok: true, callerState } satisfies ScopeCheckResult;
});

const evaluateLiveView = Effect.fn("RichContentService.evaluateLiveView")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const scopeCheck = yield* verifyLiveViewScope(view, explicitCaller, sourceAuth, {
    enforceOriginBindingAlways: false,
  });
  if (!scopeCheck.ok) {
    const reason =
      scopeCheck.failure.kind === "view_invalidated"
        ? scopeCheck.failure.reason
        : toRichViewInvalidationReason(scopeCheck.failure.reason);
    return { kind: "invalidated", viewId: view.viewId, reason } satisfies RichViewReplayResult;
  }
  const replayedComponents: Array<RichUiComponent> = [];
  for (const component of view.components) {
    replayedComponents.push(
      yield* evaluateReplayComponent(component, view, scopeCheck.callerState, sourceAuth),
    );
  }
  return {
    kind: "ready",
    view: decodeReplayedView({ ...view, components: replayedComponents }),
  } satisfies RichViewReplayResult;
});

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
      const deletedCount = yield* deleteThreadHtmlAttachments(
        threadId,
        referencedIds,
        protectedAttachmentIds,
      ).pipe(
        Effect.provideService(ServerConfig, resolvedConfig.value),
        Effect.provideService(FileSystem.FileSystem, resolvedFs.value),
        Effect.provideService(Path.Path, resolvedPath.value),
      );
      if (deletedCount > 0 || referencedIds.length > 0) {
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
  const caller = yield* readToolExecutionCaller(sourceAuth, input.credential, ExodusUiToolName);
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
    { author: existing.author, roomId: existing.roomId, projectId: existing.projectId },
    sourceAuth,
  );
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
) {
  const views = yield* listViewsByConversation(conversationId);
  const replayed: Array<RichReplayedView> = [];
  for (const view of views) {
    const evaluated = yield* evaluateLiveView(view, caller, sourceAuth);
    if (evaluated.kind === "ready") {
      replayed.push(evaluated.view);
    } else if (evaluated.kind === "invalidated") {
      replayed.push(
        decodeReplayedView({
          ...view,
          status: "invalidated",
          components: [],
          referencedSources: [],
        }),
      );
    }
  }
  return replayed;
});

const runReplayView = Effect.fn("RichContentService.replayView")(function* (
  input: ReplayRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const view = yield* findViewById(input.viewId);
  return view === undefined
    ? ({ kind: "not_found", viewId: input.viewId } satisfies RichViewReplayResult)
    : yield* evaluateLiveView(view, input.caller, sourceAuth);
});

const commitActionReceiptInTx = Effect.fn("RichContentService.commitActionReceiptInTx")(function* (
  envelope: RichViewServerActionEnvelope,
  callerOverride: ExecutionCallerContext | undefined,
  payloadDigest: string,
  now: string,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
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
  });
  if (!scopeCheck.ok) {
    return yield* failAction(scopeFailureToActionError(envelope.viewId, scopeCheck.failure));
  }
  for (const ref of latestView.referencedSources) {
    const source = yield* lookupFormalSource(ref.sourceId);
    if (source !== undefined && scopeCheck.callerState !== undefined) {
      const decision = yield* sourceAuth.authorizeSourceRead(scopeCheck.callerState.caller, source);
      if (decision.decision === "deny") {
        return yield* failAction({
          _tag: "permission_denied",
          viewId: envelope.viewId,
          reason: decision.reason,
        });
      }
    }
    if (source === undefined || source.deletedAt !== null || source.revision !== ref.revision) {
      return yield* failAction({
        _tag: "permission_denied",
        viewId: envelope.viewId,
        reason: "source_scope_denied",
      });
    }
  }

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
  const receipt: RichViewActionReceipt = {
    actionId: envelope.actionId,
    viewId: envelope.viewId,
    componentId: envelope.componentId,
    actionKind: envelope.actionKind,
    sourceVersion: latestView.sourceVersion,
    status: "committed",
    acceptedAt: now as RichViewActionReceipt["acceptedAt"],
    continuation: checked.continuation,
  };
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
  const payloadDigest = computePayloadDigest({
    viewId: envelope.viewId,
    componentId: envelope.componentId,
    sourceVersion: envelope.sourceVersion,
    kind: envelope.actionKind,
    payload: envelope.payload,
  });
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* sql.withTransaction(
    commitActionReceiptInTx(envelope, input.caller, payloadDigest, now, sourceAuth),
  );
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sourceAuth = yield* SourceAuthorization;
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);
  const mapFault = <A, E, R>(eff: Effect.Effect<A, E, R>) =>
    eff.pipe(
      provideSql,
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
        Effect.mapError((error): CreateViewFailure =>
          error === createDenied ? createDenied : mapCreateFailure(error),
        ),
      ),
    reviseView: (input: ReviseRichViewInput) =>
      runReviseView(input, sourceAuth).pipe(provideSql, Effect.mapError(mapCreateFailure)),
    invalidateView: (viewId: RichViewId) =>
      mapFault(
        DateTime.now.pipe(
          Effect.flatMap((now) =>
            updateViewStatus({ viewId, status: "invalidated", now: DateTime.formatIso(now) }),
          ),
        ),
      ),
    listConversationViews: (conversationId: ConversationId, caller?: ExecutionCallerContext) =>
      mapFault(runListConversationViews(conversationId, caller, sourceAuth)),
    replayView: (input: ReplayRichViewInput) => mapFault(runReplayView(input, sourceAuth)),
    submitAction: (input: SubmitRichActionInput) =>
      runSubmitAction(input, sql, sourceAuth).pipe(provideSql, Effect.mapError(mapActionFailure)),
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
    ) => Effect.Effect<ReadonlyArray<RichReplayedView>, { readonly _tag: "internal_fault" }>;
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
>()("@exodus/server/exodus/rich-content/richContentService") {
  static readonly layer = Layer.effect(RichContentService, make);
}

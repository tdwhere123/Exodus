import type { ProjectId } from "@exodus/contracts";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import {
  type BotId,
  type ConversationId,
  EntityVersion,
  type ExecutionCallerContext,
  type RichActionContinuation,
  type RichChoiceChecklistComponent,
  RichComponentId,
  type RichFormComponent,
  RichReplayedView,
  type RichUiComponent,
  type RichUiInvalidatedComponent,
  RichViewActionError,
  type RichViewActionReceipt,
  type RichViewAuthor,
  RichViewCreateError,
  RichViewId,
  type RichViewRecord,
  type RichViewReplayResult,
  RichViewServerActionEnvelope,
  type RoomId,
  type WorkItemId,
  parseRichViewComponents,
  validateRichChoiceSelection,
  validateRichFormSubmission,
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

import { deleteThreadAttachments } from "../../attachments/managedAttachment.ts";
import { ServerConfig } from "../../config.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import { lookupFormalSource } from "../sources/SourceReader.ts";
import {
  type BotCleanupDbResult,
  type LiveBindingState,
  computePayloadDigest,
  deletePrivateViewsForBotInTx,
  deleteViewsForConversationInTx,
  findActionReceipt,
  findHtmlRenderAttachmentIdsForThreads,
  findViewById,
  insertActionReceipt,
  insertView,
  isRoomMemberActive,
  listViewsByConversation,
  readBotState,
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
const decodeSafeTitle = Schema.decodeUnknownResult(
  Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(160)),
);
const isRichViewActionError = Schema.is(RichViewActionError);
const isRichViewCreateError = Schema.is(RichViewCreateError);

const internalFault = { _tag: "internal_fault" } as const;

export interface CreateRichViewInput {
  readonly viewId?: RichViewId;
  readonly author: RichViewAuthor;
  readonly conversationId: ConversationId;
  readonly roomId?: RoomId | null;
  readonly workItemId?: WorkItemId | null;
  readonly projectId?: ProjectId | null;
  readonly title?: string | null;
  readonly components: unknown;
}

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

function normalizeOptionalTitle(
  rawTitle: string | null | undefined,
): { readonly ok: true; readonly title: string | null } | { readonly ok: false } {
  if (rawTitle === undefined || rawTitle === null) {
    return { ok: true, title: null };
  }
  const decoded = decodeSafeTitle(rawTitle.trim());
  return Result.isFailure(decoded) ? { ok: false } : { ok: true, title: decoded.success };
}

function mapActionFailure(error: unknown): RichViewActionError {
  return isRichViewActionError(error) ? error : internalFault;
}

function mapCreateFailure(error: unknown): RichViewCreateError {
  return isRichViewCreateError(error) ? error : internalFault;
}

function extractDegradedComponentIds(
  components: ReadonlyArray<{ readonly kind: string; readonly componentId: RichComponentId }>,
): ReadonlyArray<RichComponentId> {
  return components
    .filter((component) => component.kind === "degraded")
    .map((component) => component.componentId);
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

const resolveEffectiveCaller = Effect.fn("RichContentService.resolveEffectiveCaller")(function* (
  view: RichViewRecord,
  explicitCaller?: ExecutionCallerContext,
) {
  if (explicitCaller !== undefined) {
    return { status: "valid" as const, invalidationReason: null, caller: explicitCaller };
  }
  if (view.author.originBindingId === null) {
    return undefined;
  }
  return yield* readCallerFromBinding(view.author.originBindingId);
});

const evaluateReplayComponent = Effect.fn("RichContentService.evaluateReplayComponent")(function* (
  component: RichUiComponent,
  view: RichViewRecord,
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

  if (callerState === undefined) {
    return view.author.kind === "bot" || view.projectId !== null
      ? invalidate("unauthorized")
      : component;
  }
  if (callerState.status !== "valid") {
    if (callerState.invalidationReason === "grant_revoked") {
      const targetProjectId =
        source.owner.kind === "project" ? source.owner.projectId : view.projectId;
      if (targetProjectId !== null) {
        const grantStatus = yield* readProjectGrantStatus(
          callerState.caller.botId,
          targetProjectId,
        );
        if (grantStatus !== "active") {
          return invalidate("project_grant_revoked");
        }
      }
    }
    return invalidate("unauthorized");
  }

  const decision = yield* sourceAuth.authorizeSourceRead(callerState.caller, source);
  if (decision.decision === "deny") {
    const reason =
      decision.reason === "project_grant_revoked" || decision.reason === "project_grant_missing"
        ? "project_grant_revoked"
        : "unauthorized";
    return invalidate(reason);
  }
  return component;
});

const verifyViewAndConversation = Effect.fn("RichContentService.verifyViewAndConversation")(
  function* (view: RichViewRecord, callerOverride: ExecutionCallerContext | undefined) {
    const viewId = view.viewId;
    if (view.status === "deleted") {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "view_invalidated",
        viewId,
        reason: "view_deleted",
      });
    }
    if (view.status === "invalidated") {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "view_invalidated",
        viewId,
        reason: "view_invalidated",
      });
    }
    const botFailure = yield* checkLiveBotAuthorStatus(view.author);
    if (botFailure !== null) {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "view_invalidated",
        viewId,
        reason: botFailure,
      });
    }
    const conversation = yield* readConversationState(view.conversationId);
    if (conversation === undefined) {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "permission_denied",
        viewId,
        reason: "conversation_unreachable",
      });
    }
    if (view.roomId !== null) {
      const roomExists = yield* readRoomExists(view.roomId);
      if (!roomExists) {
        return yield* Effect.fail<RichViewActionError>({
          _tag: "permission_denied",
          viewId,
          reason: "conversation_unreachable",
        });
      }
      const memberBotId =
        callerOverride?.botId ?? (view.author.kind === "bot" ? view.author.botId : null);
      if (memberBotId !== null && !(yield* isRoomMemberActive(view.roomId, memberBotId))) {
        return yield* Effect.fail<RichViewActionError>({
          _tag: "permission_denied",
          viewId,
          reason: "room_membership_denied",
        });
      }
    }
  },
);

const verifyProjectAndSourcesAccess = Effect.fn("RichContentService.verifyProjectAndSourcesAccess")(
  function* (
    view: RichViewRecord,
    callerOverride: ExecutionCallerContext | undefined,
    sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
  ) {
    const callerState = yield* resolveEffectiveCaller(view, callerOverride);
    if (view.author.kind === "bot" && callerState === undefined) {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "permission_denied",
        viewId: view.viewId,
        reason: "binding_invalidated",
      });
    }
    if (callerState !== undefined) {
      if (callerState.status !== "valid") {
        if (callerState.invalidationReason === "grant_revoked" && view.projectId !== null) {
          const grantStatus = yield* readProjectGrantStatus(
            callerState.caller.botId,
            view.projectId,
          );
          if (grantStatus !== "active") {
            return yield* Effect.fail<RichViewActionError>({
              _tag: "permission_denied",
              viewId: view.viewId,
              reason: "project_grant_revoked",
            });
          }
        }
        return yield* Effect.fail<RichViewActionError>({
          _tag: "permission_denied",
          viewId: view.viewId,
          reason: "binding_invalidated",
        });
      }
      if (view.projectId !== null) {
        const projectDecision = yield* sourceAuth.authorizeProjectAccess(
          callerState.caller,
          view.projectId,
        );
        if (projectDecision.decision === "deny") {
          return yield* Effect.fail<RichViewActionError>({
            _tag: "permission_denied",
            viewId: view.viewId,
            reason: projectDecision.reason,
          });
        }
      }
    }
    for (const ref of view.referencedSources) {
      const source = yield* lookupFormalSource(ref.sourceId);
      if (source !== undefined && callerState !== undefined) {
        const sourceDecision = yield* sourceAuth.authorizeSourceRead(callerState.caller, source);
        if (sourceDecision.decision === "deny") {
          return yield* Effect.fail<RichViewActionError>({
            _tag: "permission_denied",
            viewId: view.viewId,
            reason: sourceDecision.reason,
          });
        }
      }
      if (source === undefined || source.deletedAt !== null || source.revision !== ref.revision) {
        return yield* Effect.fail<RichViewActionError>({
          _tag: "permission_denied",
          viewId: view.viewId,
          reason: "source_scope_denied",
        });
      }
    }
  },
);

function buildValidatedContinuation(
  envelope: RichViewServerActionEnvelope,
  view: RichViewRecord,
):
  | { readonly ok: true; readonly continuation: RichActionContinuation | null }
  | {
      readonly ok: false;
      readonly reason:
        | "component_not_found"
        | "component_not_interactive"
        | "invalid_selection"
        | "invalid_form_values";
    } {
  const component = view.components.find((entry) => entry.componentId === envelope.componentId);
  if (component === undefined) {
    return { ok: false, reason: "component_not_found" };
  }

  if (
    envelope.actionKind === "choice_submit" ||
    envelope.actionKind === "continue_with_selection"
  ) {
    if (component.kind !== "choice_checklist") {
      return { ok: false, reason: "component_not_interactive" };
    }
    const checklist: RichChoiceChecklistComponent = component;
    if (envelope.actionKind === "continue_with_selection" && checklist.allowContinue === false) {
      return { ok: false, reason: "component_not_interactive" };
    }
    const checked = validateRichChoiceSelection(checklist, envelope.payload.selectedOptionIds);
    if (!checked.ok) {
      return { ok: false, reason: "invalid_selection" };
    }
    if (envelope.actionKind === "choice_submit") {
      return { ok: true, continuation: null };
    }
    const baseSummary = checked.selectedLabels.join(", ") || "none";
    const note = envelope.payload.note?.trim();
    const summaryText =
      note !== undefined && note.length > 0
        ? `${baseSummary} (${note})`.slice(0, 2_000)
        : baseSummary.slice(0, 2_000);
    return {
      ok: true,
      continuation: {
        kind: "user_turn_input",
        viewId: envelope.viewId,
        componentId: envelope.componentId,
        selectedOptionIds: checked.selectedOptionIds,
        selectedLabels: checked.selectedLabels,
        summaryText,
      },
    };
  }

  if (component.kind !== "form") {
    return { ok: false, reason: "component_not_interactive" };
  }
  const form: RichFormComponent = component;
  return validateRichFormSubmission(form, envelope.payload.values)
    ? { ok: true, continuation: null }
    : { ok: false, reason: "invalid_form_values" };
}

const cleanupAttachmentFiles = Effect.fn("RichContentService.cleanupAttachmentFiles")(function* (
  dbResult: BotCleanupDbResult,
  layerFsDeps: AttachmentCleanupDeps,
) {
  const attachmentIdsByThread = yield* findHtmlRenderAttachmentIdsForThreads(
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
    attachmentIdsByThread.size > 0 &&
    Option.isSome(resolvedConfig) &&
    Option.isSome(resolvedFs) &&
    Option.isSome(resolvedPath)
  ) {
    for (const [threadId, attachmentIds] of attachmentIdsByThread) {
      yield* deleteThreadAttachments(threadId, attachmentIds).pipe(
        Effect.provideService(ServerConfig, resolvedConfig.value),
        Effect.provideService(FileSystem.FileSystem, resolvedFs.value),
        Effect.provideService(Path.Path, resolvedPath.value),
      );
      deletedAttachmentThreadIds.push(threadId);
    }
  }

  return {
    deletedViewCount: dbResult.deletedViewCount,
    deletedReceiptCount: dbResult.deletedReceiptCount,
    cleanedThreadCount: attachmentIdsByThread.size,
    deletedAttachmentThreadIds,
  } satisfies CleanupRichContentResult;
});

const runCreateView = Effect.fn("RichContentService.createView")(function* (
  input: CreateRichViewInput,
) {
  const parsed = parseRichViewComponents(input.components);
  if (!parsed.ok) {
    return yield* Effect.fail<RichViewCreateError>({ _tag: "invalid_view", reason: parsed.reason });
  }
  const normalizedTitle = normalizeOptionalTitle(input.title);
  if (!normalizedTitle.ok) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "invalid_title",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const viewId = input.viewId ?? RichViewId.make(`view-${uuidV4Unsafe()}`);
  const view = yield* insertView({
    viewId,
    author: input.author,
    conversationId: input.conversationId,
    roomId: input.roomId ?? null,
    workItemId: input.workItemId ?? null,
    projectId: input.projectId ?? null,
    sourceVersion: EntityVersion.make(1),
    title: normalizedTitle.title,
    components: parsed.components,
    referencedSources: parsed.referencedSources,
    status: "active",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  return {
    view,
    degradedComponentIds: extractDegradedComponentIds(parsed.components),
  } satisfies CreateRichViewResult;
});

const runReviseView = Effect.fn("RichContentService.reviseView")(function* (
  input: ReviseRichViewInput,
) {
  const parsed = parseRichViewComponents(input.components);
  if (!parsed.ok) {
    return yield* Effect.fail<RichViewCreateError>({ _tag: "invalid_view", reason: parsed.reason });
  }
  const normalizedTitle = normalizeOptionalTitle(input.title);
  if (!normalizedTitle.ok) {
    return yield* Effect.fail<RichViewCreateError>({
      _tag: "invalid_view",
      reason: "invalid_title",
    });
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* updateViewRevision({
    viewId: input.viewId,
    title: normalizedTitle.title,
    components: parsed.components,
    referencedSources: parsed.referencedSources,
    updatedAt: now,
  });
});

const runReplayView = Effect.fn("RichContentService.replayView")(function* (
  input: ReplayRichViewInput,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const view = yield* findViewById(input.viewId);
  if (view === undefined) {
    return { kind: "not_found", viewId: input.viewId } satisfies RichViewReplayResult;
  }
  if (view.status === "deleted") {
    return {
      kind: "invalidated",
      viewId: input.viewId,
      reason: "view_deleted",
    } satisfies RichViewReplayResult;
  }
  if (view.status === "invalidated") {
    return {
      kind: "invalidated",
      viewId: input.viewId,
      reason: "view_invalidated",
    } satisfies RichViewReplayResult;
  }
  const botFailure = yield* checkLiveBotAuthorStatus(view.author);
  if (botFailure !== null) {
    return {
      kind: "invalidated",
      viewId: input.viewId,
      reason: botFailure,
    } satisfies RichViewReplayResult;
  }

  const callerState = yield* resolveEffectiveCaller(view, input.caller);
  const replayedComponents: Array<RichUiComponent> = [];
  for (const component of view.components) {
    replayedComponents.push(
      yield* evaluateReplayComponent(component, view, callerState, sourceAuth),
    );
  }
  return {
    kind: "ready",
    view: decodeReplayedView({ ...view, components: replayedComponents }),
  } satisfies RichViewReplayResult;
});

const commitActionReceiptInTx = Effect.fn("RichContentService.commitActionReceiptInTx")(function* (
  envelope: RichViewServerActionEnvelope,
  payloadDigest: string,
  now: string,
) {
  const latestView = yield* findViewById(envelope.viewId);
  if (latestView === undefined || latestView.status !== "active") {
    return yield* Effect.fail<RichViewActionError>({
      _tag: "view_invalidated",
      viewId: envelope.viewId,
      reason: latestView === undefined ? "view_missing" : "view_invalidated",
    });
  }
  const existingReceipt = yield* findActionReceipt(envelope.actionId);
  if (existingReceipt !== undefined) {
    if (
      existingReceipt.viewId !== envelope.viewId ||
      existingReceipt.actionKind !== envelope.actionKind ||
      existingReceipt.payloadDigest !== payloadDigest
    ) {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "action_payload_conflict",
        actionId: envelope.actionId,
        viewId: envelope.viewId,
      });
    }
    return existingReceipt.receipt;
  }
  if (envelope.sourceVersion !== latestView.sourceVersion) {
    return yield* Effect.fail<RichViewActionError>({
      _tag: "version_conflict",
      viewId: envelope.viewId,
      expectedVersion: latestView.sourceVersion,
      actualVersion: envelope.sourceVersion,
    });
  }
  const checked = buildValidatedContinuation(envelope, latestView);
  if (!checked.ok) {
    return yield* Effect.fail<RichViewActionError>({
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
  if (Result.isFailure(decoded)) {
    return yield* Effect.fail<RichViewActionError>(internalFault);
  }
  const envelope = decoded.success;
  const initialView = yield* findViewById(envelope.viewId);
  if (initialView === undefined) {
    return yield* Effect.fail<RichViewActionError>({
      _tag: "view_invalidated",
      viewId: envelope.viewId,
      reason: "view_missing",
    });
  }
  yield* verifyViewAndConversation(initialView, input.caller);
  yield* verifyProjectAndSourcesAccess(initialView, input.caller, sourceAuth);
  const payloadDigest = computePayloadDigest(envelope.payload);
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* sql.withTransaction(commitActionReceiptInTx(envelope, payloadDigest, now));
});

const runInvalidateView = Effect.fn("RichContentService.invalidateView")(function* (
  viewId: RichViewId,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  return yield* updateViewStatus({ viewId, status: "invalidated", now });
});

const runCleanupForBot = Effect.fn("RichContentService.cleanupForBot")(function* (
  botId: BotId,
  fsDeps: AttachmentCleanupDeps,
) {
  const dbResult = yield* deletePrivateViewsForBotInTx(botId);
  return yield* cleanupAttachmentFiles(dbResult, fsDeps);
});

const runCleanupForConversation = Effect.fn("RichContentService.cleanupForConversation")(function* (
  conversationId: ConversationId,
  fsDeps: AttachmentCleanupDeps,
) {
  const dbResult = yield* deleteViewsForConversationInTx(conversationId);
  return yield* cleanupAttachmentFiles(dbResult, fsDeps);
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sourceAuth = yield* SourceAuthorization;
  const provideSql = Effect.provideService(SqlClient.SqlClient, sql);
  const fsDeps: AttachmentCleanupDeps = {
    serverConfig: yield* Effect.serviceOption(ServerConfig),
    fileSystem: yield* Effect.serviceOption(FileSystem.FileSystem),
    path: yield* Effect.serviceOption(Path.Path),
  };

  return {
    createView: (input: CreateRichViewInput) =>
      runCreateView(input).pipe(provideSql, Effect.mapError(mapCreateFailure)),
    reviseView: (input: ReviseRichViewInput) =>
      runReviseView(input).pipe(provideSql, Effect.mapError(mapCreateFailure)),
    invalidateView: (viewId: RichViewId) =>
      runInvalidateView(viewId).pipe(
        provideSql,
        Effect.mapError(() => internalFault),
      ),
    listConversationViews: (conversationId: ConversationId) =>
      listViewsByConversation(conversationId).pipe(
        provideSql,
        Effect.mapError(() => internalFault),
      ),
    replayView: (input: ReplayRichViewInput) =>
      runReplayView(input, sourceAuth).pipe(
        provideSql,
        Effect.mapError(() => internalFault),
      ),
    submitAction: (input: SubmitRichActionInput) =>
      runSubmitAction(input, sql, sourceAuth).pipe(provideSql, Effect.mapError(mapActionFailure)),
    cleanupForBot: (botId: BotId) =>
      runCleanupForBot(botId, fsDeps).pipe(
        provideSql,
        Effect.mapError(() => internalFault),
      ),
    cleanupForConversation: (conversationId: ConversationId) =>
      runCleanupForConversation(conversationId, fsDeps).pipe(
        provideSql,
        Effect.mapError(() => internalFault),
      ),
  };
});

export class RichContentService extends Context.Service<
  RichContentService,
  {
    readonly createView: (
      input: CreateRichViewInput,
    ) => Effect.Effect<CreateRichViewResult, RichViewCreateError>;
    readonly reviseView: (
      input: ReviseRichViewInput,
    ) => Effect.Effect<RichViewRecord | undefined, RichViewCreateError>;
    readonly invalidateView: (
      viewId: RichViewId,
    ) => Effect.Effect<boolean, { readonly _tag: "internal_fault" }>;
    readonly listConversationViews: (
      conversationId: ConversationId,
    ) => Effect.Effect<ReadonlyArray<RichViewRecord>, { readonly _tag: "internal_fault" }>;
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

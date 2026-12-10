import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  RichViewActionError,
  RichViewId,
  RichViewServerActionEnvelope,
  type RichComponentId,
  type RichContinuationRequest,
  type RichViewActionReceipt,
  type RichViewRecord,
} from "@exodus/contracts/content";
import {
  CommandId,
  type BotId,
  type RoomId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { ServerConfig } from "../../platform/config/ServerConfig.ts";
import { deleteThreadHtmlAttachments } from "../attachment/managedAttachment.ts";
import {
  findHtmlRenderAttachmentIdsForThreads,
  findProtectedAttachmentIdsForThreadSegments,
  type BotCleanupDbResult,
  type LiveBindingState,
} from "./richContentLifecycleStore.ts";
import {
  computePayloadDigest,
  findActionReceipt,
  findViewById,
  insertActionReceipt,
} from "./richContentStore.ts";
import {
  displayableSubmittedValues,
  validateRichViewActionContinuation,
} from "./richContentValidation.ts";
import { richContinuationEffectId } from "./richContinuationIdentity.ts";
import {
  evaluateSourceRefAccess,
  scopeFailureToActionError,
  verifyLiveViewScope,
} from "./richViewAccess.ts";

const decodeServerEnvelopeResult = Schema.decodeUnknownResult(RichViewServerActionEnvelope, {
  onExcessProperty: "error",
});

export interface RichContinuationEffectRequest {
  readonly id: string;
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly request: RichContinuationRequest;
}

export interface SubmitRichActionInput {
  readonly envelope: unknown;
  readonly caller?: ExecutionCallerContext;
  readonly principal?: VerifiedHumanPrincipal;
  readonly scheduleContinuation?: (
    entry: RichContinuationEffectRequest,
  ) => Effect.Effect<void, { readonly _tag: "internal_fault" }>;
}

export interface CleanupRichContentResult {
  readonly deletedViewCount: number;
  readonly deletedReceiptCount: number;
  readonly cleanedThreadCount: number;
  readonly deletedAttachmentThreadIds: ReadonlyArray<string>;
  readonly deletedAttachmentIds: ReadonlyArray<string>;
}

export interface AttachmentCleanupDeps {
  readonly serverConfig: Option.Option<Context.Service.Shape<typeof ServerConfig>>;
  readonly fileSystem: Option.Option<FileSystem.FileSystem>;
  readonly path: Option.Option<Path.Path>;
}

const authorizeActionSources = Effect.fn("RichContentService.authorizeActionSources")(function* (
  latestView: RichViewRecord,
  viewId: RichViewId,
  scope: {
    readonly callerState: LiveBindingState | undefined;
    readonly crossSession: boolean;
    readonly targetRoomId: RoomId | null;
    readonly targetBotId: BotId | null;
    readonly principal?: VerifiedHumanPrincipal;
  },
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  for (const ref of latestView.referencedSources) {
    const check = yield* evaluateSourceRefAccess(ref, { view: latestView, ...scope }, sourceAuth);
    if (!check.ok) {
      return yield* Effect.fail<RichViewActionError>({
        _tag: "permission_denied",
        viewId,
        reason:
          check.reason === "project_grant_revoked"
            ? "project_grant_revoked"
            : "source_scope_denied",
      });
    }
  }
});

function buildActionReceipt(
  envelope: RichViewServerActionEnvelope,
  latestView: RichViewRecord,
  now: string,
  continuation: RichViewActionReceipt["continuation"],
): RichViewActionReceipt {
  const values = displayableSubmittedValues(
    latestView.nodes,
    envelope.componentId,
    envelope.payload.values,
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
    ...(values === undefined ? {} : { submittedValues: values }),
  };
}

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
    ...(envelope.conversationId === undefined
      ? {}
      : { targetConversationId: envelope.conversationId }),
  });
  if (!scopeCheck.ok)
    return yield* failAction(scopeFailureToActionError(envelope.viewId, scopeCheck.failure));

  yield* authorizeActionSources(
    latestView,
    envelope.viewId,
    {
      callerState: scopeCheck.callerState,
      crossSession: scopeCheck.crossSession,
      targetRoomId: scopeCheck.targetRoomId,
      targetBotId: scopeCheck.targetBotId,
      ...(principal === undefined ? {} : { principal }),
    },
    sourceAuth,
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
  const checked = validateRichViewActionContinuation(envelope, latestView.nodes, latestView.state);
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
      (!scopeCheck.crossSession && caller.bindingId !== latestView.author.originBindingId) ||
      (!scopeCheck.crossSession && caller.projectId !== latestView.projectId) ||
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
    createdAt: now as RichViewActionReceipt["acceptedAt"],
  });
});

export const runSubmitAction = Effect.fn("RichContentService.submitAction")(function* (
  input: SubmitRichActionInput,
  sql: SqlClient.SqlClient,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization>,
) {
  const failAction = (error: RichViewActionError) => Effect.fail(error);
  const decoded = decodeServerEnvelopeResult(input.envelope);
  if (Result.isFailure(decoded)) {
    const raw =
      typeof input.envelope === "object" && input.envelope !== null
        ? (input.envelope as Record<string, unknown>)
        : undefined;
    const rawViewId = typeof raw?.viewId === "string" ? raw.viewId.trim() : "";
    const rawComponentId = typeof raw?.componentId === "string" ? raw.componentId.trim() : "";
    return yield* failAction({
      _tag: "invalid_action",
      viewId: RichViewId.make(rawViewId || "unknown-view"),
      componentId: (rawComponentId || "unknown-component") as RichComponentId,
      reason: "component_not_interactive",
    });
  }
  const envelope = decoded.success;
  if (envelope.actionKind === "continue" && !isVerifiedHumanOperatePrincipal(input.principal)) {
    return yield* failAction({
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

export const cleanupAttachmentFiles = Effect.fn("RichContentService.cleanupAttachmentFiles")(
  function* (dbResult: BotCleanupDbResult, layerFsDeps: AttachmentCleanupDeps) {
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
  },
);

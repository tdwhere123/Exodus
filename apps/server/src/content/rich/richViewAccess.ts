import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  RichReplayedView as RichReplayedViewSchema,
  type RichInvalidatedNode,
  type RichReplayedView,
  type RichUiNode,
  type RichUiPersistedNode,
  type RichViewActionError,
  type RichViewAuthor,
  type RichViewId,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewRecord,
  type RichViewReplayResult,
} from "@exodus/contracts/content";
import { BotId, ConversationId, RoomId, type ProjectId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { decodeSnapshotDisclosurePins } from "../../access/disclosure/sourceDisclosureStore.ts";
import * as HumanPrincipal from "../../access/session/HumanPrincipal.ts";
import { RichContentSources } from "./richContentSources.ts";
import {
  isRoomMemberActive,
  readBotState,
  readCallerFromBinding,
  readConversationState,
  readLatestBindingForConversation,
  readRoomExists,
  type LiveBindingState,
} from "./richContentLifecycleStore.ts";
import { toRichViewInvalidationReason } from "./richContentValidation.ts";
import { isRichUiContainerKind } from "./richPrimitiveValidation.ts";

const decodeReplayedView = Schema.decodeUnknownSync(RichReplayedViewSchema);

export interface RichViewAccessPrincipal {
  readonly caller?: ExecutionCallerContext;
  readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
  readonly targetConversationId?: ConversationId;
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

export type ViewScopeFailure =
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
  | {
      readonly ok: true;
      readonly callerState: LiveBindingState | undefined;
      readonly crossSession: boolean;
      readonly targetRoomId: RoomId | null;
      readonly targetBotId: BotId | null;
    }
  | { readonly ok: false; readonly reason: RichViewPermissionDenyReason };

export type ScopeCheckResult =
  | {
      readonly ok: true;
      readonly callerState: LiveBindingState | undefined;
      readonly crossSession: boolean;
      readonly targetRoomId: RoomId | null;
      readonly targetBotId: BotId | null;
    }
  | { readonly ok: false; readonly failure: ViewScopeFailure };

export function scopeFailureToActionError(
  viewId: RichViewId,
  failure: ViewScopeFailure,
): RichViewActionError {
  return failure.kind === "view_invalidated"
    ? { _tag: "view_invalidated", viewId, reason: failure.reason }
    : { _tag: "permission_denied", viewId, reason: failure.reason };
}

export const checkLiveBotAuthorStatus = Effect.fn("RichContentService.checkLiveBotAuthorStatus")(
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
    if (!(yield* hasActiveProjectGrantInTx(binding.caller.botId, projectId))) {
      return "project_grant_revoked" as const;
    }
  }
  return "binding_invalidated" as const;
});

const hasRestrictedWorkPinnedDisclosures = Effect.fn(
  "RichContentService.hasRestrictedWorkDisclosures",
)(function* (workItemId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly snapshotJson: string | null }>`
    SELECT snap.snapshot_json AS snapshotJson
    FROM exodus_work_items AS wi
    JOIN exodus_work_attempts AS att ON att.attempt_id = wi.current_attempt_id
    JOIN exodus_execution_snapshots AS snap ON snap.snapshot_id = att.execution_snapshot_id
    WHERE wi.work_item_id = ${workItemId}
    LIMIT 1
  `;
  if (row?.snapshotJson == null) return false;
  const snapshot = yield* Effect.option(decodeSnapshotDisclosurePins(row.snapshotJson));
  return Option.isNone(snapshot) || (snapshot.value.disclosures?.length ?? 0) > 0;
});

const verifyWorkDisclosuresForBotInTx = Effect.fn("RichContentService.verifyWorkDisclosuresForBot")(
  function* (workItemId: string, readerBotId: BotId) {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      readonly responsibleBotId: string;
      readonly snapshotJson: string | null;
    }>`
    SELECT wi.responsible_bot_id AS responsibleBotId, snap.snapshot_json AS snapshotJson
    FROM exodus_work_items AS wi
    JOIN exodus_work_attempts AS att ON att.attempt_id = wi.current_attempt_id
    JOIN exodus_execution_snapshots AS snap ON snap.snapshot_id = att.execution_snapshot_id
    WHERE wi.work_item_id = ${workItemId}
    LIMIT 1
  `;
    if (row?.snapshotJson == null) return true;
    const snapshot = yield* Effect.option(decodeSnapshotDisclosurePins(row.snapshotJson));
    if (Option.isNone(snapshot)) return false;
    const disclosures = snapshot.value.disclosures ?? [];
    if (disclosures.length === 0) return true;
    if (row.responsibleBotId !== readerBotId) return false;
    const now = DateTime.formatIso(yield* DateTime.now);
    for (const pinned of disclosures) {
      const [active] = yield* sql`
      SELECT 1 FROM exodus_source_disclosure_grants
      WHERE disclosure_id = ${pinned.disclosureId}
        AND target_bot_id = ${readerBotId}
        AND revision = ${pinned.revision}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${now})
      LIMIT 1
    `;
      if (active === undefined) return false;
    }
    return true;
  },
);

const denyCaller = (reason: RichViewPermissionDenyReason): VerifiedCallerResult => ({
  ok: false,
  reason,
});

const allowCaller = (
  callerState: LiveBindingState | undefined,
  crossSession: boolean,
  targetRoomId: RoomId | null,
  targetBotId: BotId | null,
): VerifiedCallerResult => ({
  ok: true,
  callerState,
  crossSession,
  targetRoomId,
  targetBotId,
});

const resolveImplicitCallerState = Effect.fn("RichContentService.resolveImplicitCallerState")(
  function* (
    view: Pick<RichViewRecord, "author" | "roomId">,
    effectiveConversationId: ConversationId,
    crossSession: boolean,
  ) {
    if (!crossSession) {
      if (view.author.originBindingId === null) {
        return view.author.kind === "bot"
          ? denyCaller("binding_invalidated")
          : allowCaller(undefined, false, view.roomId, null);
      }
      const originState = yield* readCallerFromBinding(view.author.originBindingId);
      return originState === undefined
        ? denyCaller("binding_invalidated")
        : allowCaller(originState, false, view.roomId, originState.caller.botId);
    }

    // Cross-session human access: NEVER inherit view.author.originBindingId.
    // Bind live to the target conversation's active session state.
    const targetConversation = yield* readConversationState(effectiveConversationId);
    if (targetConversation === undefined) {
      return denyCaller("conversation_unreachable");
    }
    const targetRoomId =
      targetConversation.roomId === null ? null : RoomId.make(targetConversation.roomId);
    const targetBotId =
      targetConversation.botId === null ? null : BotId.make(targetConversation.botId);
    if (targetBotId !== null) {
      const botState = yield* readBotState(targetBotId);
      if (
        botState === undefined ||
        botState.lifecycle !== "active" ||
        botState.deletionBarrierAt !== null
      ) {
        return denyCaller("bot_not_active");
      }
    }
    const targetBinding = yield* readLatestBindingForConversation(effectiveConversationId);
    return allowCaller(targetBinding, true, targetRoomId, targetBotId);
  },
);

const resolveVerifiedCallerState = Effect.fn("RichContentService.resolveVerifiedCallerState")(
  function* (
    view: Pick<RichViewRecord, "author" | "conversationId" | "roomId" | "projectId" | "reusable">,
    explicitCaller?: ExecutionCallerContext,
    targetConversationId?: ConversationId,
  ) {
    const effectiveConversationId =
      targetConversationId ?? explicitCaller?.conversationId ?? view.conversationId;
    const crossSession =
      effectiveConversationId !== view.conversationId ||
      (explicitCaller !== undefined && explicitCaller.conversationId !== view.conversationId);

    if (crossSession && !view.reusable) {
      return denyCaller("cross_conversation_denied");
    }
    if (explicitCaller === undefined) {
      return yield* resolveImplicitCallerState(view, effectiveConversationId, crossSession);
    }
    if (
      targetConversationId !== undefined &&
      explicitCaller.conversationId !== targetConversationId
    ) {
      return denyCaller("cross_conversation_denied");
    }
    const liveBinding = yield* readCallerFromBinding(explicitCaller.bindingId);
    if (liveBinding === undefined || !callersMatch(liveBinding.caller, explicitCaller)) {
      return denyCaller("binding_invalidated");
    }
    const callerBot = yield* readBotState(explicitCaller.botId);
    if (
      callerBot === undefined ||
      callerBot.lifecycle !== "active" ||
      callerBot.deletionBarrierAt !== null
    ) {
      return denyCaller("bot_not_active");
    }
    const callerConv = yield* readConversationState(explicitCaller.conversationId);
    if (callerConv === undefined) {
      return denyCaller("conversation_unreachable");
    }
    const targetRoomId = callerConv.roomId === null ? null : RoomId.make(callerConv.roomId);

    if (!crossSession) {
      if (view.roomId === null) {
        if (
          explicitCaller.kind === "room_member" ||
          (view.author.kind === "bot" && explicitCaller.botId !== view.author.botId)
        ) {
          return denyCaller("cross_conversation_denied");
        }
      } else if (
        explicitCaller.kind !== "room_member" ||
        !(yield* isRoomMemberActive(view.roomId, explicitCaller.botId))
      ) {
        return denyCaller("room_membership_denied");
      }
    } else if (
      targetRoomId !== null &&
      (explicitCaller.kind !== "room_member" ||
        !(yield* isRoomMemberActive(targetRoomId, explicitCaller.botId)))
    ) {
      return denyCaller("room_membership_denied");
    }

    if (liveBinding.status !== "valid") {
      return denyCaller(
        yield* resolveInvalidBindingDenyReason(liveBinding, explicitCaller.projectId),
      );
    }
    return allowCaller(liveBinding, crossSession, targetRoomId, explicitCaller.botId);
  },
);

export const evaluateSourceRefAccess = Effect.fn("RichContentService.evaluateSourceRefAccess")(
  function* (
    sourceRef: SourceRevisionRef,
    context: {
      readonly view: Pick<RichViewRecord, "author" | "roomId" | "projectId" | "workItemId">;
      readonly callerState: LiveBindingState | undefined;
      readonly crossSession: boolean;
      readonly targetRoomId: RoomId | null;
      readonly targetBotId: BotId | null;
      readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
    },
    sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  ) {
    const source = yield* (yield* RichContentSources).lookupFormalSource(sourceRef.sourceId);
    if (source === undefined) return { ok: false as const, reason: "not_found" as const };
    if (source.deletedAt !== null) return { ok: false as const, reason: "deleted" as const };
    if (source.revision !== sourceRef.revision) {
      return { ok: false as const, reason: "revision_mismatch" as const };
    }

    const effectiveRoomId = context.crossSession ? context.targetRoomId : context.view.roomId;
    if (
      !context.crossSession &&
      context.view.roomId !== null &&
      context.view.author.kind === "bot"
    ) {
      if (!(yield* isRoomMemberActive(context.view.roomId, context.view.author.botId))) {
        return { ok: false as const, reason: "unauthorized" as const };
      }
    }
    if (
      effectiveRoomId !== null &&
      (source.owner.kind === "user_private" ||
        (source.owner.kind === "restricted_work" &&
          (yield* hasRestrictedWorkPinnedDisclosures(source.owner.workItemId))))
    ) {
      return { ok: false as const, reason: "unauthorized" as const };
    }
    if (
      !context.crossSession &&
      context.view.workItemId !== null &&
      context.view.author.kind === "bot" &&
      !(yield* verifyWorkDisclosuresForBotInTx(context.view.workItemId, context.view.author.botId))
    ) {
      return { ok: false as const, reason: "unauthorized" as const };
    }
    if (
      context.crossSession &&
      (source.owner.kind === "restricted_work" || context.view.workItemId !== null)
    ) {
      return { ok: false as const, reason: "unauthorized" as const };
    }

    const { callerState, principal, targetBotId, crossSession, view } = context;
    if (callerState === undefined) {
      if (crossSession && targetBotId !== null && source.owner.kind === "project") {
        if (!(yield* hasActiveProjectGrantInTx(targetBotId, source.owner.projectId))) {
          return { ok: false as const, reason: "project_grant_revoked" as const };
        }
      }
      if (
        crossSession &&
        targetBotId !== null &&
        (source.owner.kind === "user_private" ||
          (source.owner.kind === "bot_private" && source.owner.botId !== targetBotId))
      ) {
        return { ok: false as const, reason: "unauthorized" as const };
      }
      if (
        principal === undefined ||
        sourceAuth.authorizeHumanSourceRead === undefined ||
        !HumanPrincipal.isVerifiedHumanPrincipal(principal)
      ) {
        return { ok: false as const, reason: "unauthorized" as const };
      }
      const humanDecision = yield* sourceAuth.authorizeHumanSourceRead(principal, source);
      return humanDecision.decision === "allow"
        ? { ok: true as const, source }
        : { ok: false as const, reason: "unauthorized" as const };
    }

    if (callerState.status !== "valid") {
      const targetProjectId =
        source.owner.kind === "project" ? source.owner.projectId : view.projectId;
      const reason = yield* resolveInvalidBindingDenyReason(callerState, targetProjectId);
      return {
        ok: false as const,
        reason:
          reason === "project_grant_revoked"
            ? ("project_grant_revoked" as const)
            : ("unauthorized" as const),
      };
    }

    const decision = yield* sourceAuth.authorizeSourceRead(callerState.caller, source);
    if (decision.decision === "deny") {
      return {
        ok: false as const,
        reason:
          decision.reason === "project_grant_revoked" || decision.reason === "project_grant_missing"
            ? ("project_grant_revoked" as const)
            : ("unauthorized" as const),
      };
    }
    return { ok: true as const, source };
  },
);

function makeInvalidatedNode(
  id: RichInvalidatedNode[1]["id"],
  originalKind: "excerpt" | "artifact",
  sourceRef: SourceRevisionRef,
  reason: RichInvalidatedNode[1]["reason"],
): RichInvalidatedNode {
  return ["invalidated", { id, originalKind, sourceRef, reason }];
}

const evaluateReplayNode = Effect.fn("RichContentService.evaluateReplayNode")(function* (
  node: RichUiNode,
  context: {
    readonly view: Pick<RichViewRecord, "author" | "roomId" | "projectId" | "workItemId">;
    readonly callerState: LiveBindingState | undefined;
    readonly crossSession: boolean;
    readonly targetRoomId: RoomId | null;
    readonly targetBotId: BotId | null;
    readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
  },
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
): Effect.fn.Return<RichUiNode, never, SqlClient.SqlClient | RichContentSources> {
  if (isRichUiContainerKind(node[0])) {
    const tag = node[0];
    const props = node[1];
    const rawChildren = node.slice(2) as ReadonlyArray<RichUiNode>;
    const evaluatedChildren: Array<RichUiNode> = [];
    for (const child of rawChildren) {
      evaluatedChildren.push(yield* evaluateReplayNode(child, context, sourceAuth));
    }
    return [tag, props, ...evaluatedChildren] as unknown as RichUiNode;
  }

  if (node[0] === "excerpt" || node[0] === "artifact") {
    const check = yield* evaluateSourceRefAccess(node[1].sourceRef, context, sourceAuth).pipe(
      Effect.orElseSucceed(() => ({ ok: false as const, reason: "unauthorized" as const })),
    );
    if (!check.ok) {
      return makeInvalidatedNode(node[1].id, node[0], node[1].sourceRef, check.reason);
    }
    if (node[0] === "artifact") {
      // Tool input is descriptive, not a file locator. Rebuild metadata only from verified host source.
      const { metadata: _untrustedMetadata, ...rest } = node[1];
      return [
        "artifact",
        check.source.metadata === undefined ? rest : { ...rest, metadata: check.source.metadata },
      ];
    }
    return node;
  }

  if (
    node[0] === "button" &&
    (node[1].action[0] === "@OpenArtifact" || node[1].action[0] === "@JumpSource") &&
    node[1].action[1]?.sourceRef !== undefined
  ) {
    const sourceRef = node[1].action[1].sourceRef;
    const check = yield* evaluateSourceRefAccess(sourceRef, context, sourceAuth).pipe(
      Effect.orElseSucceed(() => ({ ok: false as const, reason: "unauthorized" as const })),
    );
    if (!check.ok) {
      return makeInvalidatedNode(
        node[1].id,
        node[1].action[0] === "@JumpSource" ? "excerpt" : "artifact",
        sourceRef,
        check.reason,
      );
    }
  }

  return node;
});

export const verifyNodesOnWrite = Effect.fn("RichContentService.verifyNodesOnWrite")(function* (
  nodes: ReadonlyArray<RichUiPersistedNode>,
  viewContext: Pick<RichViewRecord, "author" | "roomId" | "projectId" | "workItemId">,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
) {
  const callerState =
    viewContext.author.originBindingId === null
      ? undefined
      : yield* readCallerFromBinding(viewContext.author.originBindingId);
  const evalCtx = {
    view: viewContext,
    callerState,
    crossSession: false,
    targetRoomId: viewContext.roomId,
    targetBotId: viewContext.author.kind === "bot" ? viewContext.author.botId : null,
  };
  const verified: Array<RichUiPersistedNode> = [];
  for (const node of nodes) {
    verified.push(yield* evaluateReplayNode(node, evalCtx, sourceAuth));
  }
  return verified;
});

const verifyViewIdentityAndRoom = Effect.fn("RichContentService.verifyViewIdentityAndRoom")(
  function* (view: RichViewRecord, readRetiredReceiptHistory: boolean) {
    if (view.status === "deleted") return scopeInvalidated("view_deleted");
    if (view.status === "invalidated" && !readRetiredReceiptHistory) {
      return scopeInvalidated("view_invalidated");
    }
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
  crossSession: boolean,
  targetBotId: BotId | null,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
) {
  if (!crossSession) {
    if (view.projectId === null) return null;
    if (
      view.author.kind === "bot" &&
      !(yield* hasActiveProjectGrantInTx(view.author.botId, view.projectId))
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
  }

  // Cross-session: verify the TARGET session's live project grant, never author's.
  if (callerState !== undefined) {
    if (callerState.status !== "valid") {
      return scopeDenied(
        yield* resolveInvalidBindingDenyReason(callerState, callerState.caller.projectId),
      );
    }
    if (view.projectId !== null) {
      const decision = yield* sourceAuth.authorizeProjectAccess(callerState.caller, view.projectId);
      if (decision.decision === "deny") return scopeDenied(decision.reason);
    }
    return null;
  }

  if (view.projectId !== null && targetBotId !== null) {
    if (!(yield* hasActiveProjectGrantInTx(targetBotId, view.projectId))) {
      return scopeDenied("project_grant_revoked");
    }
  }
  return null;
});

export const verifyLiveViewScope = Effect.fn("RichContentService.verifyLiveViewScope")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  options: {
    readonly enforceOriginBindingAlways: boolean;
    readonly readRetiredReceiptHistory?: boolean;
    readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
    readonly targetConversationId?: ConversationId;
  },
) {
  const fail = (failure: ViewScopeFailure): ScopeCheckResult => ({ ok: false, failure });
  const baseFailure = yield* verifyViewIdentityAndRoom(
    view,
    options.readRetiredReceiptHistory === true,
  );
  if (baseFailure !== null) return fail(baseFailure);

  if (
    options.targetConversationId === undefined &&
    explicitCaller === undefined &&
    view.author.kind === "system" &&
    view.author.originBindingId === null &&
    view.projectId === null &&
    options.principal !== undefined &&
    HumanPrincipal.isVerifiedHumanPrincipal(options.principal)
  ) {
    return {
      ok: true,
      callerState: undefined,
      crossSession: false,
      targetRoomId: view.roomId,
      targetBotId: null,
    } satisfies ScopeCheckResult;
  }

  const resolvedCaller = yield* resolveVerifiedCallerState(
    view,
    explicitCaller,
    options.targetConversationId,
  );
  if (!resolvedCaller.ok) return fail(scopeDenied(resolvedCaller.reason));
  const { callerState, crossSession, targetRoomId, targetBotId } = resolvedCaller;

  if (
    options.enforceOriginBindingAlways &&
    callerState !== undefined &&
    callerState.status !== "valid"
  ) {
    return fail(
      scopeDenied(
        yield* resolveInvalidBindingDenyReason(
          callerState,
          crossSession ? callerState.caller.projectId : view.projectId,
        ),
      ),
    );
  }
  const projectFailure = yield* verifyViewProjectScope(
    view,
    callerState,
    crossSession,
    targetBotId,
    sourceAuth,
  );
  if (projectFailure !== null) return fail(projectFailure);

  return {
    ok: true,
    callerState,
    crossSession,
    targetRoomId,
    targetBotId,
  } satisfies ScopeCheckResult;
});

export const evaluateLiveView = Effect.fn("RichContentService.evaluateLiveView")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  principal?: HumanPrincipal.VerifiedHumanPrincipal,
  targetConversationId?: ConversationId,
) {
  const scopeCheck = yield* verifyLiveViewScope(view, explicitCaller, sourceAuth, {
    enforceOriginBindingAlways: false,
    ...(principal === undefined ? {} : { principal }),
    ...(targetConversationId === undefined ? {} : { targetConversationId }),
  });
  if (!scopeCheck.ok) {
    const reason =
      scopeCheck.failure.kind === "view_invalidated"
        ? scopeCheck.failure.reason
        : toRichViewInvalidationReason(scopeCheck.failure.reason);
    return { kind: "invalidated", viewId: view.viewId, reason } satisfies RichViewReplayResult;
  }
  const evalCtx = {
    view,
    callerState: scopeCheck.callerState,
    crossSession: scopeCheck.crossSession,
    targetRoomId: scopeCheck.targetRoomId,
    targetBotId: scopeCheck.targetBotId,
    ...(principal === undefined ? {} : { principal }),
  };
  const replayedNodes: Array<RichUiNode> = [];
  for (const node of view.nodes) {
    replayedNodes.push(yield* evaluateReplayNode(node, evalCtx, sourceAuth));
  }
  return {
    kind: "ready",
    view: decodeReplayedView({ ...view, nodes: replayedNodes }),
  } satisfies RichViewReplayResult;
});

export function listViewInvalidatedFallback(view: RichViewRecord): RichReplayedView {
  return decodeReplayedView({
    ...view,
    title: null,
    state: {},
    status: "invalidated",
    nodes: [],
    referencedSources: [],
  });
}

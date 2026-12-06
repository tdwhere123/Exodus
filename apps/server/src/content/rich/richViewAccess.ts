import type { ProjectId, BotId } from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import {
  RichReplayedView as RichReplayedViewSchema,
  type RichReplayedView,
  type RichUiComponent,
  type RichUiInvalidatedComponent,
  type RichUiPersistedComponent,
  type RichViewActionError,
  type RichViewAuthor,
  type RichViewInvalidationReason,
  type RichViewPermissionDenyReason,
  type RichViewId,
  type RichViewRecord,
  type RichViewReplayResult,
} from "@exodus/contracts/content";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as HumanPrincipal from "../../access/session/HumanPrincipal.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { decodeSnapshotDisclosurePins } from "../../access/disclosure/sourceDisclosureStore.ts";
import {
  type LiveBindingState,
  isRoomMemberActive,
  readBotState,
  readCallerFromBinding,
  readConversationState,
  readProjectGrantStatus,
  readRoomExists,
} from "./richContentStore.ts";
import { RichContentSources } from "./richContentSources.ts";
import { toRichViewInvalidationReason } from "./richContentValidation.ts";

const decodeReplayedView = Schema.decodeUnknownSync(RichReplayedViewSchema);

export interface RichViewAccessPrincipal {
  readonly caller?: ExecutionCallerContext;
  readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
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
  | { readonly ok: true; readonly callerState: LiveBindingState | undefined }
  | { readonly ok: false; readonly reason: RichViewPermissionDenyReason };

export type ScopeCheckResult =
  | { readonly ok: true; readonly callerState: LiveBindingState | undefined }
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
    if ((yield* readProjectGrantStatus(binding.caller.botId, projectId)) !== "active") {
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
  view: Pick<RichViewRecord, "author" | "roomId" | "projectId" | "workItemId">,
  callerState: LiveBindingState | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  principal?: HumanPrincipal.VerifiedHumanPrincipal,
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

  const source = yield* (yield* RichContentSources).lookupFormalSource(
    component.sourceRef.sourceId,
  );
  if (source === undefined) return invalidate("not_found");
  if (source.deletedAt !== null) return invalidate("deleted");
  if (source.revision !== component.sourceRef.revision) return invalidate("revision_mismatch");
  if (view.roomId !== null && view.author.kind === "bot") {
    if (!(yield* isRoomMemberActive(view.roomId, view.author.botId))) {
      return invalidate("unauthorized");
    }
  }
  if (
    view.roomId !== null &&
    (source.owner.kind === "user_private" ||
      (source.owner.kind === "restricted_work" &&
        (yield* hasRestrictedWorkPinnedDisclosures(source.owner.workItemId))))
  ) {
    return invalidate("unauthorized");
  }
  if (
    view.workItemId !== null &&
    view.author.kind === "bot" &&
    !(yield* verifyWorkDisclosuresForBotInTx(view.workItemId, view.author.botId))
  ) {
    return invalidate("unauthorized");
  }
  const authorizedComponent = () => {
    if (component.kind !== "artifact_preview") return component;
    // Tool input is descriptive, not a file locator. Rebuild from host metadata
    // both on persist and replay so older cards cannot retain a stale location.
    const { metadata: _untrustedMetadata, ...description } = component;
    return source.metadata === undefined
      ? description
      : { ...description, metadata: source.metadata };
  };
  if (callerState === undefined) {
    if (
      principal === undefined ||
      sourceAuth.authorizeHumanSourceRead === undefined ||
      !HumanPrincipal.isVerifiedHumanPrincipal(principal)
    ) {
      return invalidate("unauthorized");
    }
    const humanDecision = yield* sourceAuth.authorizeHumanSourceRead(principal, source);
    return humanDecision.decision === "allow" ? authorizedComponent() : invalidate("unauthorized");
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
  return authorizedComponent();
});

export const verifyComponentsOnWrite = Effect.fn("RichContentService.verifyComponentsOnWrite")(
  function* (
    components: ReadonlyArray<RichUiPersistedComponent>,
    viewContext: Pick<RichViewRecord, "author" | "roomId" | "projectId" | "workItemId">,
    sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  ) {
    const callerState =
      viewContext.author.originBindingId === null
        ? undefined
        : yield* readCallerFromBinding(viewContext.author.originBindingId);
    const verified: Array<RichUiPersistedComponent> = [];
    for (const component of components) {
      verified.push(
        yield* evaluateReplayComponent(component, viewContext, callerState, sourceAuth),
      );
    }
    return verified;
  },
);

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
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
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

export const verifyLiveViewScope = Effect.fn("RichContentService.verifyLiveViewScope")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  options: {
    readonly enforceOriginBindingAlways: boolean;
    readonly principal?: HumanPrincipal.VerifiedHumanPrincipal;
  },
) {
  const fail = (failure: ViewScopeFailure): ScopeCheckResult => ({ ok: false, failure });
  const baseFailure = yield* verifyViewIdentityAndRoom(view);
  if (baseFailure !== null) return fail(baseFailure);

  if (
    explicitCaller === undefined &&
    view.author.kind === "system" &&
    view.author.originBindingId === null &&
    view.projectId === null &&
    options.principal !== undefined &&
    HumanPrincipal.isVerifiedHumanPrincipal(options.principal)
  ) {
    return { ok: true, callerState: undefined } satisfies ScopeCheckResult;
  }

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

export const evaluateLiveView = Effect.fn("RichContentService.evaluateLiveView")(function* (
  view: RichViewRecord,
  explicitCaller: ExecutionCallerContext | undefined,
  sourceAuth: Context.Service.Shape<typeof SourceAuthorization.SourceAuthorization>,
  principal?: HumanPrincipal.VerifiedHumanPrincipal,
) {
  const scopeCheck = yield* verifyLiveViewScope(view, explicitCaller, sourceAuth, {
    enforceOriginBindingAlways: false,
    ...(principal === undefined ? {} : { principal }),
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
      yield* evaluateReplayComponent(
        component,
        view,
        scopeCheck.callerState,
        sourceAuth,
        principal,
      ),
    );
  }
  return {
    kind: "ready",
    view: decodeReplayedView({ ...view, components: replayedComponents }),
  } satisfies RichViewReplayResult;
});

export function listViewInvalidatedFallback(view: RichViewRecord): RichReplayedView {
  return decodeReplayedView({
    ...view,
    title: null,
    status: "invalidated",
    components: [],
    referencedSources: [],
  });
}

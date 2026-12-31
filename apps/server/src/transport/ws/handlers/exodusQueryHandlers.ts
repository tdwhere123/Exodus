import { makePersonalReadFolderHandlers } from "./queries/personalReadFolderHandlers.ts";
import { changeMatter, queryMatters } from "../../../work/matter/matters.ts";
import { readRemoteWorkerDiff } from "../../../work/remote/artifacts/remoteWorkerDiffRead.ts";
import { readWorkDetail } from "../../../work/item/history/workDetail.ts";
import { readWorkHistory } from "../../../work/item/history/workHistory.ts";
import { readWorkBatch } from "../../../work/item/history/workBatch.ts";
import { readWorkDeliveryHistory } from "../../../work/item/history/workDeliveryHistory.ts";
import type {
  MatterChange,
  MatterQuery,
  WorkDetailRequest,
  WorkHistoryRequest,
  WorkBatchRequest,
  WorkDeliveryHistoryRequest,
} from "@exodus/contracts/work";
import {
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MATTER_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
} from "@exodus/contracts/protocol/rpc";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { LifecycleArchiveImpactError } from "@exodus/contracts/bot";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RpcGroup } from "effect/rpc";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { makeEvidenceQuery } from "../../../protocol/command/EvidenceQuery.ts";
import { LifecycleService } from "../../../bot/lifecycle/lifecycleService.ts";
import { MilestoneDeepLink } from "../../../observation/awareness/milestoneDeepLink.ts";
import {
  makeObservationQueryHandlers,
  makeInboxNotificationArchiveHandlers,
} from "./queries/observationQueryHandlers.ts";
import { PersonaDocuments } from "../../../bot/persona/storage/PersonaDocuments.ts";
import { makePersonaQuery } from "../../../bot/persona/service/PersonaQuery.ts";
import { makeProjectionSubscription } from "../streams/ProjectionStream.ts";
import { withExecutionQueueProjection } from "../../../protocol/projection/ExecutionQueueProjection.ts";
import { RichContentService } from "../../../content/rich/richContentService.ts";
import * as TimelineQuery from "../../../conversation/timeline/timelineQuery.ts";
import { readForkConclusionSource } from "../../../conversation/fork/forkConclusionSource.ts";
import { makeEditorMaterialQueryHandlers } from "./queries/editorMaterialQueryHandlers.ts";
import {
  UsageAttribution,
  type AttributedUsageFilter,
} from "../../../execution/usage/UsageAttribution.ts";
import { exportUsageLedger } from "../../../execution/usage/usageBudget.ts";
import * as TtsService from "../../../content/media/speech/tts/TtsService.ts";
import { PhysicalResourceProjection } from "../../../host/admission/PhysicalResourceProjection.ts";
import { makeExternalMcpHandlers } from "./externalMcpHandlers.ts";
import { makeExternalAccountHandlers } from "./externalAccountHandlers.ts";
import type { ServerExodusQueryRpcGroup } from "../session/rpcSessionSetup.ts";

export class VerifiedHostWsSession extends Context.Service<
  VerifiedHostWsSession,
  EnvironmentAuth.AuthenticatedSession
>()("@exodus/server/transport/ws/handlers/exodusQueryHandlers/VerifiedHostWsSession") {}

const internalFault: InternalFault = { _tag: "internal_fault" };
const asInternalFault = () => Effect.fail(internalFault);

const attributedUsageQuery = (
  usageAttribution: UsageAttribution["Service"],
  input: {
    readonly window?: AttributedUsageFilter["window"];
    readonly botId?: AttributedUsageFilter["botId"];
    readonly runId?: AttributedUsageFilter["runId"];
    readonly attemptId?: AttributedUsageFilter["attemptId"];
    readonly providerInstanceId?: AttributedUsageFilter["providerInstanceId"];
  },
) => {
  const filter: AttributedUsageFilter = {
    ...(input.window === undefined ? {} : { window: input.window }),
    ...(input.botId === undefined ? {} : { botId: input.botId }),
    ...(input.runId === undefined ? {} : { runId: input.runId }),
    ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
    ...(input.providerInstanceId === undefined
      ? {}
      : { providerInstanceId: input.providerInstanceId }),
  };
  return usageAttribution.queryAttributedUsage(filter).pipe(
    Effect.map((result) =>
      filter.window === undefined ? result : { ...result, window: filter.window },
    ),
    Effect.catch(asInternalFault),
  );
};

const toLifecycleArchiveImpactError = (error: unknown): LifecycleArchiveImpactError => {
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "target_invalidated" &&
    "botId" in error &&
    "reason" in error
  ) {
    return {
      _tag: "target_invalidated",
      botId: error.botId as Extract<
        LifecycleArchiveImpactError,
        { _tag: "target_invalidated" }
      >["botId"],
      reason: error.reason as Extract<
        LifecycleArchiveImpactError,
        { _tag: "target_invalidated" }
      >["reason"],
    };
  }
  return internalFault;
};

export const resolveVerifiedHostWsSession = (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) =>
  Effect.map(
    Effect.serviceOption(VerifiedHostWsSession),
    (contextSession) => deps?.currentSession ?? Option.getOrUndefined(contextSession),
  );

const resolveTimelineHandlers = Effect.fn("ws.handlers.timeline")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const timelineQuery = Option.getOrUndefined(
    yield* Effect.serviceOption(TimelineQuery.TimelineQuery),
  );
  return timelineQuery === undefined
    ? {
        [EXODUS_TIMELINE_QUERY_METHODS.ruler]: asInternalFault,
        [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: asInternalFault,
        [EXODUS_TIMELINE_QUERY_METHODS.search]: asInternalFault,
        [EXODUS_TIMELINE_QUERY_METHODS.roomHistory]: asInternalFault,
      }
    : TimelineQuery.makeTimelineRpcHandlers(
        timelineQuery,
        Effect.map(resolveVerifiedHostWsSession(deps), verifyHumanReadPrincipal),
      );
});

const makeRichContentQueryHandlers = (
  richContent: Context.Service.Shape<typeof RichContentService>,
  deps?: { readonly currentSession?: EnvironmentAuth.AuthenticatedSession },
) => ({
  [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: Effect.fn("ws.handlers.exodusQuery.richContentList")(
    function* (input: {
      readonly conversationId: Parameters<typeof richContent.listViews>[0]["conversationId"];
    }) {
      const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (principal === undefined) return { views: [], actionReceipts: [] };
      return yield* richContent.listViews({
        conversationId: input.conversationId,
        principal,
      });
    },
  ),
  [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: Effect.fn(
    "ws.handlers.exodusQuery.richContentReplay",
  )(function* (input: Omit<Parameters<typeof richContent.replayView>[0], "principal">) {
    const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
    if (principal === undefined) {
      return {
        kind: "invalidated",
        viewId: input.viewId,
        reason: "binding_invalidated",
      } as const;
    }
    return yield* richContent.replayView({
      viewId: input.viewId,
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.excerptComponentId === undefined
        ? {}
        : { excerptComponentId: input.excerptComponentId }),
      principal,
    });
  }),
  [EXODUS_RICH_CONTENT_QUERY_METHODS.listSaved]: Effect.fn(
    "ws.handlers.exodusQuery.richContentListSaved",
  )(function* (input: Omit<Parameters<typeof richContent.listSavedViews>[0], "principal">) {
    const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
    if (principal === undefined) return { views: [], actionReceipts: [] };
    return yield* richContent.listSavedViews({
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.pinnedOnly === undefined ? {} : { pinnedOnly: input.pinnedOnly }),
      principal,
    });
  }),
  [EXODUS_RICH_CONTENT_QUERY_METHODS.save]: Effect.fn("ws.handlers.exodusQuery.richContentSave")(
    function* (input: Omit<Parameters<typeof richContent.saveView>[0], "principal">) {
      const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (principal === undefined) {
        return { kind: "rejected", viewId: input.viewId, reason: "permission_denied" } as const;
      }
      return yield* richContent.saveView({
        viewId: input.viewId,
        ...(input.savedName === undefined ? {} : { savedName: input.savedName }),
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        ...(input.reusable === undefined ? {} : { reusable: input.reusable }),
        ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
        principal,
      });
    },
  ),
  [EXODUS_RICH_CONTENT_QUERY_METHODS.reuse]: Effect.fn("ws.handlers.exodusQuery.richContentReuse")(
    function* (input: Omit<Parameters<typeof richContent.reuseView>[0], "principal">) {
      const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (principal === undefined) {
        return {
          kind: "rejected",
          viewId: input.sourceViewId,
          reason: "permission_denied",
        } as const;
      }
      return yield* richContent.reuseView({
        sourceViewId: input.sourceViewId,
        conversationId: input.conversationId,
        ...(input.savedName === undefined ? {} : { savedName: input.savedName }),
        ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
        principal,
      });
    },
  ),
});

const makeConversationReadHandlers = Effect.fn("ws.handlers.conversationReads")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const remoteDiffContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readRemoteWorkerDiff>>>();
  const workDetailContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readWorkDetail>>>();
  const workHistoryContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readWorkHistory>>>();
  const workBatchContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readWorkBatch>>>();
  const workDeliveryHistoryContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readWorkDeliveryHistory>>>();
  const timelineHandlers = yield* resolveTimelineHandlers(deps);
  const editorMaterialHandlers = yield* makeEditorMaterialQueryHandlers(
    resolveVerifiedHostWsSession(deps),
  );
  const conclusionContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof readForkConclusionSource>>>();
  const matterContext =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof changeMatter> | ReturnType<typeof queryMatters>>
    >();
  return {
    [EXODUS_WS_METHODS.readWorkDetail]: Effect.fn("ws.handlers.exodusQuery.readWorkDetail")(
      function* (input: WorkDetailRequest) {
        const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
        return yield* readWorkDetail(input, principal).pipe(
          Effect.provide(workDetailContext),
          Effect.catch(asInternalFault),
        );
      },
    ),
    [EXODUS_WS_METHODS.readWorkHistory]: Effect.fn("ws.handlers.exodusQuery.readWorkHistory")(
      function* (input: WorkHistoryRequest) {
        const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
        return yield* readWorkHistory(input, principal).pipe(
          Effect.provide(workHistoryContext),
          Effect.catch(asInternalFault),
        );
      },
    ),
    [EXODUS_WS_METHODS.readWorkBatch]: Effect.fn("ws.handlers.exodusQuery.readWorkBatch")(
      function* (input: WorkBatchRequest) {
        const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
        return yield* readWorkBatch(input, principal).pipe(
          Effect.provide(workBatchContext),
          Effect.catch(asInternalFault),
        );
      },
    ),
    [EXODUS_WS_METHODS.readWorkDeliveryHistory]: Effect.fn(
      "ws.handlers.exodusQuery.readWorkDeliveryHistory",
    )(function* (input: WorkDeliveryHistoryRequest) {
      const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
      return yield* readWorkDeliveryHistory(input, principal).pipe(
        Effect.provide(workDeliveryHistoryContext),
        Effect.catch(asInternalFault),
      );
    }),
    [EXODUS_WS_METHODS.readRemoteWorkerDiff]: Effect.fn(
      "ws.handlers.exodusQuery.readRemoteWorkerDiff",
    )(function* ({ attemptId }: { attemptId: Parameters<typeof readRemoteWorkerDiff>[0] }) {
      const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (!principal) return { status: "denied" } as const;
      return yield* readRemoteWorkerDiff(attemptId, principal).pipe(
        Effect.provide(remoteDiffContext),
        Effect.catch(asInternalFault),
      );
    }),
    ...timelineHandlers,
    ...editorMaterialHandlers,
    [EXODUS_TIMELINE_QUERY_METHODS.sourceRead]: Effect.fn("ws.handlers.forkConclusionSource")(
      function* (input: Parameters<typeof readForkConclusionSource>[1]) {
        const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
        if (!principal) return { kind: "unauthorized" } as const;
        return yield* readForkConclusionSource(principal, input).pipe(
          Effect.provide(conclusionContext),
          Effect.catch(asInternalFault),
        );
      },
    ),
    [EXODUS_MATTER_METHODS.query]: Effect.fn("ws.matters.query")(function* (input: MatterQuery) {
      const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (!principal) return yield* Effect.fail(internalFault);
      return yield* queryMatters(principal, input).pipe(Effect.provide(matterContext));
    }),
    [EXODUS_MATTER_METHODS.change]: Effect.fn("ws.matters.change")(function* (input: MatterChange) {
      const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (!principal) return yield* Effect.fail({ _tag: "permission_denied" } as const);
      return yield* changeMatter(principal, input).pipe(Effect.provide(matterContext));
    }),
  };
});

export const makeExodusQueryHandlers = Effect.fn("ws.handlers.exodusQuery")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const subscribeExodusProjection = yield* makeProjectionSubscription().pipe(
    withExecutionQueueProjection,
  );
  const evidenceQuery = yield* makeEvidenceQuery();
  const conversationReads = yield* makeConversationReadHandlers(deps);
  const personaDocuments = Option.getOrUndefined(yield* Effect.serviceOption(PersonaDocuments));
  const personaQuery =
    personaDocuments === undefined
      ? { current: asInternalFault, history: asInternalFault }
      : yield* makePersonaQuery(personaDocuments);
  const richContent = yield* RichContentService;
  const observationHandlers = yield* makeObservationQueryHandlers(
    internalFault,
    resolveVerifiedHostWsSession(deps),
  );
  const usageAttribution = yield* UsageAttribution;
  const lifecycle = yield* LifecycleService;
  const milestoneDeepLink = yield* MilestoneDeepLink;
  const physicalResourceProjection = yield* PhysicalResourceProjection;
  const externalAccounts = yield* makeExternalAccountHandlers(resolveVerifiedHostWsSession(deps));
  const externalMcp = yield* makeExternalMcpHandlers();
  const personalReadFolders = yield* makePersonalReadFolderHandlers(
    resolveVerifiedHostWsSession(deps),
  );
  const inboxArchive = yield* makeInboxNotificationArchiveHandlers(
    resolveVerifiedHostWsSession(deps),
  );

  return {
    [EXODUS_WS_METHODS.subscribeProjection]: subscribeExodusProjection,
    [EXODUS_WS_METHODS.queryEvidence]: evidenceQuery,
    ...conversationReads,
    [EXODUS_PERSONA_QUERY_METHODS.current]: personaQuery.current,
    [EXODUS_PERSONA_QUERY_METHODS.history]: personaQuery.history,
    ...makeRichContentQueryHandlers(richContent, deps),
    ...observationHandlers,
    ...externalAccounts,
    ...externalMcp,
    ...inboxArchive,
    ...personalReadFolders,
    [EXODUS_USAGE_QUERY_METHODS.query]: (input) => attributedUsageQuery(usageAttribution, input),
    [EXODUS_USAGE_QUERY_METHODS.export]: Effect.fn("ws.handlers.exodusQuery.exportUsage")(
      function* (input) {
        const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
        if (sql === undefined) return yield* Effect.fail(internalFault);
        return yield* exportUsageLedger(input).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(() => internalFault),
        );
      },
    ),
    [EXODUS_VOICE_METHODS.synthesize]: Effect.fn("ws.handlers.exodusQuery.synthesizeVoice")(
      function* (input) {
        const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
        const tts = Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
        if (principal === undefined || tts === undefined) return yield* Effect.fail(internalFault);
        const result = yield* tts
          .synthesize(input, principal.sessionId)
          .pipe(Effect.mapError(() => internalFault));
        return {
          requestId: result.requestId,
          contentType: result.contentType,
          audioBase64: Buffer.from(result.audio).toString("base64"),
        };
      },
    ),
    [EXODUS_VOICE_METHODS.cancel]: Effect.fn("ws.handlers.exodusQuery.cancelVoice")(
      function* (input) {
        const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
        const tts = Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
        if (principal === undefined || tts === undefined) return yield* Effect.fail(internalFault);
        return {
          requestId: input.requestId,
          cancelled: yield* tts.cancel(principal.sessionId, input.requestId),
        };
      },
    ),
    [EXODUS_LIFECYCLE_QUERY_METHODS.archiveImpact]: (input) =>
      lifecycle
        .inspectArchiveImpact(input.botId)
        .pipe(Effect.mapError(toLifecycleArchiveImpactError)),
    [EXODUS_LIFECYCLE_QUERY_METHODS.deletionJob]: (input) =>
      lifecycle.getDeletionJobProgress(input).pipe(
        Effect.map((progress) => ({ progress })),
        Effect.catch(asInternalFault),
      ),
    [EXODUS_MILESTONE_DEEP_LINK_METHODS.open]: Effect.fn(
      "ws.handlers.exodusQuery.milestoneDeepLinkOpen",
    )(function* (input) {
      const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
      if (principal === undefined) {
        return { status: "denied", reason: "source_scope_denied" } as const;
      }
      return yield* input.includeObservationEvent
        ? milestoneDeepLink.resolveForPrincipal(input.target, principal, true)
        : milestoneDeepLink.resolveForPrincipal(input.target, principal);
    }, Effect.catch(asInternalFault)),
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: () =>
      physicalResourceProjection.readSnapshot().pipe(Effect.catch(asInternalFault)),
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: () =>
      physicalResourceProjection
        .subscribeSnapshot()
        .pipe(Stream.catch(() => Stream.fail(internalFault))),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExodusQueryRpcGroup>>;
});

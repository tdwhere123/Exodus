import {
  EXODUS_LIFECYCLE_QUERY_METHODS,
  EXODUS_MILESTONE_DEEP_LINK_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS,
  EXODUS_RICH_CONTENT_QUERY_METHODS,
  EXODUS_TIMELINE_QUERY_METHODS,
  EXODUS_USAGE_QUERY_METHODS,
  EXODUS_VOICE_METHODS,
  EXODUS_WS_METHODS,
  ObservationHistoryResponse,
  ObservationSummaryResponse,
} from "@exodus/contracts/protocol/rpc";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { LifecycleArchiveImpactError } from "@exodus/contracts/bot";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";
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
import { ObservationQuery } from "../../../observation/awareness/observationQuery.ts";
import { PersonaDocuments } from "../../../bot/persona/storage/PersonaDocuments.ts";
import { makePersonaQuery } from "../../../bot/persona/service/PersonaQuery.ts";
import { makeProjectionSubscription } from "../exodus/ProjectionStream.ts";
import { RichContentService } from "../../../content/rich/richContentService.ts";
import * as TimelineQuery from "../../../conversation/timeline/timelineQuery.ts";
import {
  UsageAttribution,
  type AttributedUsageFilter,
} from "../../../execution/usage/UsageAttribution.ts";
import { exportUsageLedger } from "../../../execution/usage/usageBudget.ts";
import * as TtsService from "../../../content/media/speech/tts/TtsService.ts";
import { PhysicalResourceProjection } from "../../../host/admission/PhysicalResourceProjection.ts";
import { makeExternalAccountHandlers } from "./externalAccountHandlers.ts";
import type { ServerExodusQueryRpcGroup } from "../session/rpcSessionSetup.ts";

export class VerifiedHostWsSession extends Context.Service<
  VerifiedHostWsSession,
  EnvironmentAuth.AuthenticatedSession
>()("@exodus/server/transport/ws/handlers/exodusQueryHandlers/VerifiedHostWsSession") {}

const internalFault: InternalFault = { _tag: "internal_fault" };
const asInternalFault = () => Effect.fail(internalFault);
const decodeObservationSummary = Schema.decodeUnknownEffect(ObservationSummaryResponse);
const decodeObservationHistory = Schema.decodeUnknownEffect(ObservationHistoryResponse);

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

const resolveTimelineHandlers = Effect.fn("ws.handlers.timeline")(function* () {
  const timelineQuery = Option.getOrUndefined(
    yield* Effect.serviceOption(TimelineQuery.TimelineQuery),
  );
  return timelineQuery === undefined
    ? {
        [EXODUS_TIMELINE_QUERY_METHODS.ruler]: asInternalFault,
        [EXODUS_TIMELINE_QUERY_METHODS.windowAround]: asInternalFault,
        [EXODUS_TIMELINE_QUERY_METHODS.search]: asInternalFault,
      }
    : TimelineQuery.makeTimelineRpcHandlers(timelineQuery);
});

export const makeExodusQueryHandlers = Effect.fn("ws.handlers.exodusQuery")(function* (deps?: {
  readonly currentSession?: EnvironmentAuth.AuthenticatedSession;
}) {
  const subscribeExodusProjection = yield* makeProjectionSubscription();
  const evidenceQuery = yield* makeEvidenceQuery();
  const personaDocuments = Option.getOrUndefined(yield* Effect.serviceOption(PersonaDocuments));
  const personaQuery =
    personaDocuments === undefined
      ? { current: asInternalFault, history: asInternalFault }
      : yield* makePersonaQuery(personaDocuments);
  const timelineHandlers = yield* resolveTimelineHandlers();
  const richContent = yield* RichContentService;
  const observationQuery = yield* ObservationQuery;
  const usageAttribution = yield* UsageAttribution;
  const lifecycle = yield* LifecycleService;
  const milestoneDeepLink = yield* MilestoneDeepLink;
  const physicalResourceProjection = yield* PhysicalResourceProjection;
  const externalAccounts = yield* makeExternalAccountHandlers();

  return {
    [EXODUS_WS_METHODS.subscribeProjection]: subscribeExodusProjection,
    [EXODUS_WS_METHODS.queryEvidence]: evidenceQuery,
    [EXODUS_PERSONA_QUERY_METHODS.current]: personaQuery.current,
    [EXODUS_PERSONA_QUERY_METHODS.history]: personaQuery.history,
    ...timelineHandlers,
    [EXODUS_RICH_CONTENT_QUERY_METHODS.list]: Effect.fn("ws.handlers.exodusQuery.richContentList")(
      function* (input) {
        const principal = verifyHumanReadPrincipal(yield* resolveVerifiedHostWsSession(deps));
        if (principal === undefined) {
          return { views: [], actionReceipts: [] };
        }
        return yield* richContent.listViews({
          conversationId: input.conversationId,
          principal,
        });
      },
    ),
    [EXODUS_RICH_CONTENT_QUERY_METHODS.replay]: Effect.fn(
      "ws.handlers.exodusQuery.richContentReplay",
    )(function* (input) {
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
        excerptComponentId: input.excerptComponentId,
        principal,
      });
    }),
    [EXODUS_OBSERVATION_QUERY_METHODS.snapshot]: (input) => observationQuery.snapshot(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscribe]: (input) =>
      observationQuery.subscribeStream(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.summary]: (input) =>
      observationQuery
        .summary(input)
        .pipe(
          Effect.flatMap((res) =>
            decodeObservationSummary(res).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_OBSERVATION_QUERY_METHODS.history]: (input) =>
      observationQuery
        .queryHistory({
          kind: input.kind,
          ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
          ...(input.botId === undefined ? {} : { botId: input.botId }),
          ...(input.after === undefined ? {} : { after: input.after }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(
          Effect.flatMap((page) =>
            decodeObservationHistory(page).pipe(Effect.mapError(() => internalFault)),
          ),
        ),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionGet]: (input) =>
      observationQuery.getSubscription(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.subscriptionList]: (input) =>
      observationQuery.listSubscriptions(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: (input) => observationQuery.getRule(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: (input) => observationQuery.listRules(input),
    ...externalAccounts,
    [EXODUS_USAGE_QUERY_METHODS.query]: (input) => attributedUsageQuery(usageAttribution, input),
    [EXODUS_USAGE_QUERY_METHODS.export]: (input) =>
      Effect.gen(function* () {
        const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
        if (sql === undefined) return yield* Effect.fail(internalFault);
        return yield* exportUsageLedger(input).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(() => internalFault),
        );
      }),
    [EXODUS_VOICE_METHODS.synthesize]: (input) =>
      Effect.gen(function* () {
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
      }),
    [EXODUS_VOICE_METHODS.cancel]: (input) =>
      Effect.gen(function* () {
        const principal = verifyHumanOperatePrincipal(yield* resolveVerifiedHostWsSession(deps));
        const tts = Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
        if (principal === undefined || tts === undefined) return yield* Effect.fail(internalFault);
        return {
          requestId: input.requestId,
          cancelled: yield* tts.cancel(principal.sessionId, input.requestId),
        };
      }),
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
      return yield* milestoneDeepLink.resolveForPrincipal(input.target, principal);
    }, Effect.catch(asInternalFault)),
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.snapshot]: () =>
      physicalResourceProjection.readSnapshot().pipe(Effect.catch(asInternalFault)),
    [EXODUS_PHYSICAL_RESOURCE_QUERY_METHODS.subscribe]: () =>
      physicalResourceProjection
        .subscribeSnapshot()
        .pipe(Stream.catch(() => Stream.fail(internalFault))),
  } satisfies RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExodusQueryRpcGroup>>;
});

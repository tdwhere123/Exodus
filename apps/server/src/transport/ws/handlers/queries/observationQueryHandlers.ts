import {
  verifyHumanOperatePrincipal,
  verifyHumanReadPrincipal,
} from "../../../../access/session/HumanPrincipal.ts";
import {
  DocumentExecutor,
  manageDocumentExtensions,
} from "../../../../observation/documentExtensions.ts";
import type {
  InboxNotificationArchiveListRequest,
  InboxNotificationSetArchivedRequest,
} from "@exodus/contracts/observation";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import {
  EXODUS_INBOX_NOTIFICATION_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
  EXODUS_OBSERVATION_QUERY_METHODS,
  ObservationHistoryResponse,
  ObservationSummaryResponse,
} from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { RpcGroup } from "effect/rpc";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  listInboxNotificationArchive,
  setInboxNotificationArchived,
} from "../../../../observation/awareness/inboxNotificationArchive.ts";
import { ServerConfig } from "../../../../platform/config/ServerConfig.ts";
import type { AuthenticatedSession } from "../../../../protocol/auth/EnvironmentAuthTag.ts";
import { ObservationQuery } from "../../../../observation/awareness/observationQuery.ts";
import { NewsSource, queryNewsSource } from "../../../../observation/subscription/newsSource.ts";
import { managePublicFeedGrant } from "../../../../access/disclosure/publicFeedGrant.ts";
import { ForgeSource, queryForgeSource } from "../../../../observation/subscription/forgeSource.ts";
import { readWorkspaceFileWatchStatus } from "../../../../observation/awareness/workspaceFileWatchStatus.ts";
import {
  CurrentFileSource,
  previewWorkspaceFileWatch,
} from "../../../../workspace/files/observation/workspaceFilePreview.ts";
import { WorkspaceFileWatchReadout } from "../../../../workspace/files/observation/workspaceFileWatch.ts";
import type { ServerExodusQueryRpcGroup } from "../../session/rpcSessionSetup.ts";

const decodeObservationSummary = Schema.decodeUnknownEffect(ObservationSummaryResponse);
const decodeObservationHistory = Schema.decodeUnknownEffect(ObservationHistoryResponse);
type ObservationMethod =
  | typeof EXODUS_PUBLIC_FEED_GRANT_METHOD
  | typeof EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news
  | typeof EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge
  | (typeof EXODUS_OBSERVATION_QUERY_METHODS)[keyof typeof EXODUS_OBSERVATION_QUERY_METHODS];

export const makeObservationQueryHandlers = Effect.fn("ws.handlers.observationQuery")(function* (
  internalFault: InternalFault,
  session: Effect.Effect<AuthenticatedSession | undefined> = Effect.undefined,
) {
  const observationQuery = yield* ObservationQuery;
  const news = Option.getOrUndefined(yield* Effect.serviceOption(NewsSource));
  const forge = Option.getOrUndefined(yield* Effect.serviceOption(ForgeSource));
  const executor = Option.getOrUndefined(yield* Effect.serviceOption(DocumentExecutor));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  const watch = Option.getOrUndefined(yield* Effect.serviceOption(WorkspaceFileWatchReadout));
  const current = Option.getOrUndefined(yield* Effect.serviceOption(CurrentFileSource));
  const readHost = <A, E>(request: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    sql === undefined
      ? Effect.fail(internalFault)
      : request.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(() => internalFault),
        );
  return {
    [EXODUS_PUBLIC_FEED_GRANT_METHOD]: (input) =>
      readHost(
        Effect.flatMap(session, (current) =>
          managePublicFeedGrant(input, verifyHumanOperatePrincipal(current)),
        ),
      ),
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge]: (input) =>
      readHost(
        Effect.flatMap(session, (currentSession) =>
          queryForgeSource(forge, verifyHumanOperatePrincipal(currentSession), input),
        ),
      ),
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news]: (input) =>
      readHost(
        Effect.flatMap(session, (currentSession) =>
          queryNewsSource(news, verifyHumanOperatePrincipal(currentSession), input),
        ),
      ),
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
    [EXODUS_OBSERVATION_QUERY_METHODS.documentExtensions]: (input) =>
      readHost(
        Effect.gen(function* () {
          return yield* manageDocumentExtensions(
            input.action === "list"
              ? verifyHumanReadPrincipal(yield* session)
              : verifyHumanOperatePrincipal(yield* session),
            input,
            executor,
          ).pipe(
            Effect.catch((error) =>
              "reason" in error && typeof error.reason === "string"
                ? Effect.succeed({ kind: "rejected", reason: error.reason } as const)
                : Effect.fail(internalFault),
            ),
          );
        }),
      ),
    [EXODUS_OBSERVATION_QUERY_METHODS.currentFile]: (input) =>
      current ? readHost(current.read(input)) : Effect.succeed({ state: "unavailable" } as const),
    [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview]: (input) =>
      readHost(previewWorkspaceFileWatch(input)),
    [EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus]: (input) =>
      readHost(readWorkspaceFileWatchStatus(input, watch)),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleGet]: (input) => observationQuery.getRule(input),
    [EXODUS_OBSERVATION_QUERY_METHODS.ruleList]: (input) => observationQuery.listRules(input),
  } satisfies Pick<
    RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerExodusQueryRpcGroup>>,
    ObservationMethod
  >;
});

const unavailable = { kind: "unavailable" } as const;
const internalFault: InternalFault = { _tag: "internal_fault" };

export const makeInboxNotificationArchiveHandlers = Effect.fn(
  "ws.handlers.inboxNotificationArchive",
)(function* (verifiedSession: Effect.Effect<AuthenticatedSession | undefined>) {
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  return {
    [EXODUS_INBOX_NOTIFICATION_METHODS.list]: Effect.fn(
      "ws.handlers.inboxNotificationArchive.list",
    )(function* (input: InboxNotificationArchiveListRequest) {
      if (config === undefined || sql === undefined) return unavailable;
      return yield* listInboxNotificationArchive(config, yield* verifiedSession, input).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      );
    }),
    [EXODUS_INBOX_NOTIFICATION_METHODS.setArchived]: Effect.fn(
      "ws.handlers.inboxNotificationArchive.setArchived",
    )(function* (input: InboxNotificationSetArchivedRequest) {
      if (config === undefined || sql === undefined) return unavailable;
      return yield* setInboxNotificationArchived(config, yield* verifiedSession, input).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError(() => internalFault),
      );
    }),
  };
});

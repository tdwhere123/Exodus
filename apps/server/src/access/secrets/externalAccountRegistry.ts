import { AuthSettingsWriteScope } from "@exodus/contracts/access";
import {
  ExternalAccountPublic,
  ExternalAccountRejected,
  IMAP_CONNECTOR_KIND,
  GMAIL_CONNECTOR_KIND,
  ExternalAccountListGmailLabelsRequest,
  type ExternalAccountListGmailLabelsResponse,
  type ExternalAccountListResponse,
  type ExternalAccountBeginAuthorizationRequest,
  type ExternalAccountBeginAuthorizationResponse,
  type ExternalAccountCreateRequest,
  type ExternalAccountPublic as ExternalAccountRecord,
} from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError } from "effect/sql/SqlError";

import {
  guardCredentialEndpoint,
  layerPinnedExchange,
  nodeOutboundLookup,
  OutboundDnsLookup,
} from "../../platform/http/outboundUrlGuard.ts";
import {
  externalAccountCredentialScopeKey,
  googleConnectorScope,
  guardedHttpLayer,
  layer as oauthTokenLayer,
  OAuthTokenManager,
} from "./oauthTokenManager.ts";

import { GOOGLE_AUTHORIZE_URL, GOOGLE_TOKEN_URL } from "../../platform/http/googleOAuthLoopback.ts";
import { makeGoogleConnectorAuthorization } from "./gmailDesktopAuthorization.ts";
import { registerImapAccount } from "./imapAccountCredential.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../session/HumanPrincipal.ts";

const decodeAccount = Schema.decodeUnknownEffect(ExternalAccountPublic);
const isGmailLabelsRequest = Schema.is(ExternalAccountListGmailLabelsRequest);
const encodeScopes = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeScopes = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });

type AccountRow = {
  readonly accountId: string;
  readonly connectorKind: string;
  readonly subject: string;
  readonly scopesJson: string;
  readonly credentialScopeKey: string;
  readonly status: ExternalAccountRecord["status"];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revokedAt: string | null;
  readonly gmailIdentityVerified?: number;
  readonly publishedGeneration?: number | null;
};

type CollectionHealth = NonNullable<ExternalAccountRecord["collections"]>[number];

export type GmailLabelsExchange = (
  request: typeof ExternalAccountListGmailLabelsRequest.Type,
  account: Effect.Effect<ExternalAccountRecord | null, ExternalAccountRejected>,
  token: Effect.Effect<string, ExternalAccountRejected>,
) => Effect.Effect<typeof ExternalAccountListGmailLabelsResponse.Type, ExternalAccountRejected>;

const toPublic = (row: AccountRow, collections?: readonly CollectionHealth[]) =>
  decodeScopes(row.scopesJson).pipe(
    Effect.mapError(() => rejected("invalid_request")),
    Effect.flatMap((scopes) =>
      decodeAccount({
        accountId: row.accountId,
        connectorKind: row.connectorKind,
        subject: row.subject,
        scopes,
        credentialScopeKey: row.credentialScopeKey,
        status: row.status,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        revokedAt: row.revokedAt,
        ...(collections === undefined ? {} : { collections }),
        ...(row.gmailIdentityVerified && row.status !== "revoked"
          ? { gmailGrantRevision: row.publishedGeneration ?? null }
          : {}),
      }).pipe(Effect.mapError(() => rejected("invalid_request"))),
    ),
  );

/** One snapshot, independent of the bounded observation timeline. Never project mail content here. */
const listExternalAccountSettings = Effect.fn("ExternalAccountRegistry.read")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<
    AccountRow & {
      subscriptionId: CollectionHealth["subscriptionId"] | null;
      state: CollectionHealth["state"];
      lastSuccessAt: CollectionHealth["lastSuccessAt"];
      lastCompleteAt: NonNullable<CollectionHealth["lastCompleteAt"]> | null;
      lastFailureAt: CollectionHealth["lastFailureAt"];
      hasHistoryGap: number;
    }
  >`
    SELECT a.account_id AS accountId, a.connector_kind AS connectorKind, a.subject,
      a.scopes_json AS scopesJson, a.credential_scope_key AS credentialScopeKey, a.status,
      a.created_at AS createdAt, a.updated_at AS updatedAt, a.revoked_at AS revokedAt,
      a.gmail_identity_hash IS NOT NULL AS gmailIdentityVerified,
      a.published_generation AS publishedGeneration,
      s.subscription_id AS subscriptionId,
      CASE WHEN a.status = 'revoked' THEN 'revoked'
           WHEN s.status = 'paused' THEN 'paused'
           WHEN a.status <> 'active' OR a.published_generation IS NULL THEN 'auth_failed'
           WHEN h.account_generation IS NOT a.published_generation THEN 'awaiting_sync'
           WHEN h.failure IS NOT NULL THEN h.failure
           WHEN a.connector_kind = ${GMAIL_CONNECTOR_KIND} AND c.version IS NOT NULL AND c.covered_through_at IS NULL
             THEN 'syncing'
           WHEN h.last_failure_at IS NOT NULL THEN 'recovered'
           ELSE 'current' END AS state,
      CASE WHEN h.account_generation = a.published_generation THEN h.last_success_at END AS lastSuccessAt,
      h.last_failure_at AS lastFailureAt,
      CASE WHEN h.account_generation = a.published_generation THEN h.last_complete_at END AS lastCompleteAt,
      EXISTS(SELECT 1 FROM exodus_observation_coverage_intervals i
             WHERE i.subscription_id = s.subscription_id AND i.coverage_mode = 'history_gap') AS hasHistoryGap
    FROM exodus_external_accounts a
    LEFT JOIN exodus_observation_subscriptions s ON s.credential_scope_key = a.credential_scope_key
      AND s.owner_kind = 'user_private' AND s.owner_id = 'user'
      AND s.project_id IS NULL AND s.exclusive_bot_id IS NULL AND s.status IN ('active', 'paused')
    LEFT JOIN exodus_external_collection_health h ON h.subscription_id = s.subscription_id
      AND h.collection_generation = s.collection_generation
    LEFT JOIN exodus_observation_cursors c ON c.subscription_id = s.subscription_id
    ORDER BY a.account_id, s.subscription_id
  `.pipe(Effect.mapError(() => rejected("invalid_request")));
  const grouped = new Map<string, { account: AccountRow; collections: CollectionHealth[] }>();
  for (const row of rows) {
    let group = grouped.get(row.accountId);
    if (!group) {
      group = { account: row, collections: [] };
      grouped.set(row.accountId, group);
    }
    if (row.subscriptionId !== null)
      group.collections.push({
        subscriptionId: row.subscriptionId,
        state: row.state,
        lastSuccessAt: row.lastSuccessAt,
        ...(row.lastCompleteAt === null ? {} : { lastCompleteAt: row.lastCompleteAt }),
        lastFailureAt: row.lastFailureAt,
        hasHistoryGap: row.hasHistoryGap === 1,
      });
  }
  return yield* Effect.forEach(grouped.values(), ({ account, collections }) =>
    toPublic(account, collections),
  );
});

export class ExternalAccountRegistry extends Context.Service<
  ExternalAccountRegistry,
  {
    readonly list: () => Effect.Effect<
      ReadonlyArray<ExternalAccountRecord>,
      ExternalAccountRejected
    >;
    readonly get: (
      accountId: string,
    ) => Effect.Effect<ExternalAccountRecord | null, ExternalAccountRejected>;
    readonly create: (
      request: typeof ExternalAccountCreateRequest.Type,
    ) => Effect.Effect<ExternalAccountRecord, ExternalAccountRejected>;
    readonly revoke: (
      accountId: string,
    ) => Effect.Effect<ExternalAccountRecord, ExternalAccountRejected>;
    readonly gmailDesktop: Effect.Effect<
      NonNullable<(typeof ExternalAccountListResponse.Type)["gmailDesktop"]>
    >;
    readonly calendarDesktop: Effect.Effect<
      NonNullable<(typeof ExternalAccountListResponse.Type)["calendarDesktop"]>
    >;
    readonly beginAuthorization: (
      request: typeof ExternalAccountBeginAuthorizationRequest.Type,
    ) => Effect.Effect<
      typeof ExternalAccountBeginAuthorizationResponse.Type,
      ExternalAccountRejected
    >;
    readonly completeAuthorization: (
      request: Parameters<OAuthTokenManager["Service"]["completeAuthorization"]>[0],
    ) => Effect.Effect<ExternalAccountRecord, ExternalAccountRejected>;
    readonly testConnection: OAuthTokenManager["Service"]["probe"];
    readonly listGmailLabels: (
      request: typeof ExternalAccountListGmailLabelsRequest.Type,
      principal: VerifiedHumanPrincipal | undefined,
    ) => Effect.Effect<typeof ExternalAccountListGmailLabelsResponse.Type, ExternalAccountRejected>;
  }
>()("@exodus/server/access/secrets/externalAccountRegistry") {}

const query = <A>(effect: Effect.Effect<ReadonlyArray<A>, SqlError>) =>
  effect.pipe(Effect.mapError(() => rejected("invalid_request")));
const readAccount = (sql: SqlClient.SqlClient, accountId: string) =>
  query(
    sql<AccountRow>`
        SELECT account_id AS accountId, connector_kind AS connectorKind, subject,
          scopes_json AS scopesJson, credential_scope_key AS credentialScopeKey, status,
          created_at AS createdAt, updated_at AS updatedAt, revoked_at AS revokedAt,
          gmail_identity_hash IS NOT NULL AS gmailIdentityVerified,
          published_generation AS publishedGeneration
        FROM exodus_external_accounts WHERE account_id = ${accountId}
      `,
  ).pipe(
    Effect.flatMap((rows) => {
      const row = rows[0];
      return row === undefined
        ? Effect.succeed(Option.none<ExternalAccountRecord>())
        : toPublic(row).pipe(Effect.asSome);
    }),
  );

function gmailLabelQuery(
  readLabels: GmailLabelsExchange | undefined,
  get: ExternalAccountRegistry["Service"]["get"],
  tokens: OAuthTokenManager["Service"],
): ExternalAccountRegistry["Service"]["listGmailLabels"] {
  return Effect.fn("ExternalAccountRegistry.listGmailLabels")(function* (request, principal) {
    if (
      !isVerifiedHumanOperatePrincipal(principal) ||
      !principal.scopes.includes(AuthSettingsWriteScope) ||
      !isGmailLabelsRequest(request)
    )
      return yield* rejected("invalid_request");
    if (!readLabels) return yield* rejected("connection_failed");
    return yield* readLabels(
      request,
      get(request.accountId),
      tokens.accessToken(request.accountId),
    );
  });
}

const make = Effect.fn("ExternalAccountRegistry.make")(function* (
  readLabels?: GmailLabelsExchange,
) {
  const sql = yield* SqlClient.SqlClient;
  const tokens = yield* OAuthTokenManager;
  const secrets = yield* ServerSecretStore;
  const lookup = (yield* OutboundDnsLookup).resolve;
  const create = Effect.fn("ExternalAccountRegistry.create")(function* (
    request: typeof ExternalAccountCreateRequest.Type,
  ) {
    if ("passwordReference" in request) {
      yield* registerImapAccount(request, lookup, secrets).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      const account = Option.getOrUndefined(yield* readAccount(sql, request.accountId));
      if (account === undefined) return yield* rejected("not_found");
      return account;
    }
    if (request.connectorKind === IMAP_CONNECTOR_KIND) return yield* rejected("invalid_request");
    const scope = googleConnectorScope(request.connectorKind);
    if (scope !== undefined) {
      if (
        request.authorizeUrl !== GOOGLE_AUTHORIZE_URL ||
        request.tokenUrl !== GOOGLE_TOKEN_URL ||
        request.probeUrl !== undefined
      )
        return yield* rejected("url_rejected");
      if (request.scopes.length !== 1 || request.scopes[0] !== scope)
        return yield* rejected("invalid_request");
    }
    const guardEndpoint = (url: string) =>
      guardCredentialEndpoint(url, lookup).pipe(Effect.mapError(() => rejected("url_rejected")));
    yield* guardEndpoint(request.authorizeUrl);
    yield* guardEndpoint(request.tokenUrl);
    if (request.probeUrl !== undefined) yield* guardEndpoint(request.probeUrl);
    const now = DateTime.formatIso(yield* DateTime.now);
    const scopes = yield* encodeScopes([...request.scopes]).pipe(
      Effect.mapError(() => rejected("invalid_request")),
    );
    const credentialScopeKey = externalAccountCredentialScopeKey(
      request.connectorKind,
      request.accountId,
    );
    const inserted = yield* query(sql<{ accountId: string }>`
      INSERT INTO exodus_external_accounts (
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, authorize_url, token_url, probe_url, created_at, updated_at, revoked_at
      ) VALUES (
        ${request.accountId}, ${request.connectorKind}, ${request.subject}, ${scopes},
        ${credentialScopeKey}, 'pending', 1, ${request.authorizeUrl}, ${request.tokenUrl},
        ${request.probeUrl ?? null}, ${now}, ${now}, NULL
      )
      ON CONFLICT(account_id) DO NOTHING
      RETURNING account_id AS accountId
    `);
    if (inserted.length === 0) {
      const probeUrl = request.probeUrl ?? null;
      const repaired = yield* query(sql<{ accountId: string }>`
        UPDATE exodus_external_accounts
        SET authorize_url = ${request.authorizeUrl},
            token_url = ${request.tokenUrl},
            probe_url = CASE WHEN ${probeUrl} IS NULL THEN probe_url ELSE ${probeUrl} END,
            updated_at = ${now}
        WHERE account_id = ${request.accountId} AND connector_kind = ${request.connectorKind}
          AND (
            authorize_url IS NULL
            OR token_url IS NULL
            OR length(trim(authorize_url)) = 0
            OR length(trim(token_url)) = 0
          )
        RETURNING account_id AS accountId
      `);
      if (repaired.length === 0) return yield* rejected("conflict");
      yield* tokens.invalidateForReauthorization(request.accountId);
    }
    const account = Option.getOrUndefined(yield* readAccount(sql, request.accountId));
    if (account === undefined) return yield* rejected("invalid_request");
    return account;
  });

  const get = Effect.fn("ExternalAccountRegistry.get")(function* (accountId: string) {
    return Option.getOrNull(yield* readAccount(sql, accountId));
  });

  const desktop = yield* makeGoogleConnectorAuthorization(tokens, get);
  const revoke = Effect.fn("ExternalAccountRegistry.revoke")(function* (accountId: string) {
    const existing = Option.getOrUndefined(yield* readAccount(sql, accountId));
    if (existing === undefined) return yield* rejected("not_found");
    yield* desktop.cancel(accountId);
    yield* tokens.clearSecrets(accountId);
    const account = Option.getOrUndefined(yield* readAccount(sql, accountId));
    if (account === undefined) return yield* rejected("not_found");
    return account;
  });

  const completeAuthorization = Effect.fn("ExternalAccountRegistry.complete")(function* (
    request: Parameters<OAuthTokenManager["Service"]["completeAuthorization"]>[0],
  ) {
    if (desktop.isWaiting(request.accountId)) return yield* rejected("conflict");
    yield* tokens.completeAuthorization(request);
    const account = Option.getOrUndefined(yield* readAccount(sql, request.accountId));
    if (account === undefined) return yield* rejected("not_found");
    return account;
  });

  return ExternalAccountRegistry.of({
    list: Effect.fn("ExternalAccountRegistry.list")(() =>
      listExternalAccountSettings().pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    ),
    get,
    create,
    revoke,
    gmailDesktop: desktop.gmailDesktop,
    calendarDesktop: desktop.calendarDesktop,
    beginAuthorization: desktop.beginAuthorization,
    completeAuthorization,
    testConnection: tokens.probe,
    listGmailLabels: gmailLabelQuery(readLabels, get, tokens),
  });
});

export const layerWithGmailLabels = (readLabels?: GmailLabelsExchange) =>
  Layer.effect(ExternalAccountRegistry, make(readLabels));

export const layer = layerWithGmailLabels();

export const layerConnected = (readLabels: GmailLabelsExchange) =>
  layerWithGmailLabels(readLabels).pipe(
    Layer.provideMerge(
      oauthTokenLayer.pipe(Layer.provide(guardedHttpLayer), Layer.provide(layerPinnedExchange)),
    ),
    Layer.provide(Layer.succeed(OutboundDnsLookup, { resolve: nodeOutboundLookup })),
  );

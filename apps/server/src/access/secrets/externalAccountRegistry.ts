import {
  ExternalAccountPublic,
  ExternalAccountRejected,
  IMAP_CONNECTOR_KIND,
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
  guardedHttpLayer,
  layer as oauthTokenLayer,
  OAuthTokenManager,
} from "./oauthTokenManager.ts";

import { registerImapAccount } from "./imapAccountCredential.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";

const decodeAccount = Schema.decodeUnknownEffect(ExternalAccountPublic);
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
};

const toPublic = (row: AccountRow) =>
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
      }).pipe(Effect.mapError(() => rejected("invalid_request"))),
    ),
  );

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
    readonly beginAuthorization: OAuthTokenManager["Service"]["beginAuthorization"];
    readonly completeAuthorization: (
      request: Parameters<OAuthTokenManager["Service"]["completeAuthorization"]>[0],
    ) => Effect.Effect<ExternalAccountRecord, ExternalAccountRejected>;
    readonly testConnection: OAuthTokenManager["Service"]["probe"];
  }
>()("@exodus/server/access/secrets/externalAccountRegistry") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tokens = yield* OAuthTokenManager;
  const secrets = yield* ServerSecretStore;
  const lookup = (yield* OutboundDnsLookup).resolve;
  const query = <A>(effect: Effect.Effect<ReadonlyArray<A>, SqlError>) =>
    effect.pipe(Effect.mapError(() => rejected("invalid_request")));
  const readAccount = (accountId: string) =>
    query(
      sql<AccountRow>`
        SELECT account_id AS accountId, connector_kind AS connectorKind, subject,
          scopes_json AS scopesJson, credential_scope_key AS credentialScopeKey, status,
          created_at AS createdAt, updated_at AS updatedAt, revoked_at AS revokedAt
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

  const create = Effect.fn("ExternalAccountRegistry.create")(function* (
    request: typeof ExternalAccountCreateRequest.Type,
  ) {
    if ("passwordReference" in request) {
      yield* registerImapAccount(request, lookup, secrets).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
      );
      const account = Option.getOrUndefined(yield* readAccount(request.accountId));
      if (account === undefined) return yield* rejected("not_found");
      return account;
    }
    if (request.connectorKind === IMAP_CONNECTOR_KIND) return yield* rejected("invalid_request");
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
    const account = Option.getOrUndefined(yield* readAccount(request.accountId));
    if (account === undefined) return yield* rejected("invalid_request");
    return account;
  });

  const list = Effect.fn("ExternalAccountRegistry.list")(function* () {
    const rows = yield* query(sql<AccountRow>`
      SELECT account_id AS accountId, connector_kind AS connectorKind, subject,
        scopes_json AS scopesJson, credential_scope_key AS credentialScopeKey, status,
        created_at AS createdAt, updated_at AS updatedAt, revoked_at AS revokedAt
      FROM exodus_external_accounts ORDER BY account_id
    `);
    return yield* Effect.forEach(rows, toPublic);
  });

  const get = Effect.fn("ExternalAccountRegistry.get")(function* (accountId: string) {
    return Option.getOrNull(yield* readAccount(accountId));
  });

  const revoke = Effect.fn("ExternalAccountRegistry.revoke")(function* (accountId: string) {
    const existing = Option.getOrUndefined(yield* readAccount(accountId));
    if (existing === undefined) return yield* rejected("not_found");
    yield* tokens.clearSecrets(accountId);
    const account = Option.getOrUndefined(yield* readAccount(accountId));
    if (account === undefined) return yield* rejected("not_found");
    return account;
  });

  const completeAuthorization = Effect.fn("ExternalAccountRegistry.complete")(function* (
    request: Parameters<OAuthTokenManager["Service"]["completeAuthorization"]>[0],
  ) {
    yield* tokens.completeAuthorization(request);
    const account = Option.getOrUndefined(yield* readAccount(request.accountId));
    if (account === undefined) return yield* rejected("not_found");
    return account;
  });

  return ExternalAccountRegistry.of({
    list,
    get,
    create,
    revoke,
    beginAuthorization: tokens.beginAuthorization,
    completeAuthorization,
    testConnection: tokens.probe,
  });
});

export const layer = Layer.effect(ExternalAccountRegistry, make);

export const layerConnected = layer.pipe(
  Layer.provideMerge(
    oauthTokenLayer.pipe(Layer.provide(guardedHttpLayer), Layer.provide(layerPinnedExchange)),
  ),
  Layer.provide(Layer.succeed(OutboundDnsLookup, { resolve: nodeOutboundLookup })),
);

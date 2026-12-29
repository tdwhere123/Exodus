// @effect-diagnostics nodeBuiltinImport:off - PKCE uses unpadded base64url, which Node's crypto owns.
import * as NodeCrypto from "node:crypto";

import {
  CALENDAR_GOOGLE_CONNECTOR_KIND,
  CALENDAR_GOOGLE_READONLY_SCOPE,
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  IMAP_CONNECTOR_KIND,
  ExternalAccountRejected,
  type ExternalAccountBeginAuthorizationRequest,
  type ExternalAccountBeginAuthorizationResponse,
  type ExternalAccountCompleteAuthorizationRequest,
} from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError } from "effect/sql/SqlError";

import {
  guardCredentialEndpoint,
  OutboundDnsLookup,
} from "../../platform/http/outboundUrlGuard.ts";
import { GOOGLE_AUTHORIZE_URL, GOOGLE_TOKEN_URL } from "../../platform/http/googleOAuthLoopback.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";

import { publishLegacyExternalAccountCredentials } from "./legacyExternalAccountCredentials.ts";
import { ExternalAccountHttp, guardedHttpLayer, mapOutboundError } from "./oauthHttp.ts";

export { ExternalAccountHttp, guardedHttpLayer };

export function googleConnectorScope(kind: string): string | undefined {
  if (kind === GMAIL_CONNECTOR_KIND) return GMAIL_READONLY_SCOPE;
  if (kind === CALENDAR_GOOGLE_CONNECTOR_KIND) return CALENDAR_GOOGLE_READONLY_SCOPE;
  return undefined;
}

const REFRESH_SKEW_MS = 60_000;
// Test only the API response, never the event feed or a caller-provided URL.
const CALENDAR_PRIMARY_PROBE = "https://www.googleapis.com/calendar/v3/calendars/primary?fields=id";
const GMAIL_PROFILE_PROBE =
  "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=historyId";

const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });

export const externalAccountTokenSecretName = (accountId: string) =>
  `external-account-token.${accountId}`;

export const externalAccountCredentialSecretName = (accountId: string, generation: number) =>
  `external-account-token.${accountId}.${generation}`;

export const externalAccountPendingSecretName = (accountId: string, generation: number) =>
  `external-account-pending.${accountId}.${generation}`;

// Each begin reserves its own generation, even when the preceding attempt was declined.
const publicationGeneration = (attemptGeneration: number) => attemptGeneration + 1;

export function authorizationAttemptGeneration(state: string): number | undefined {
  const dot = state.indexOf(".");
  if (dot <= 0) return undefined;
  const raw = state.slice(0, dot);
  const generation = Number(raw);
  return Number.isSafeInteger(generation) && generation > 0 && String(generation) === raw
    ? generation
    : undefined;
}

export function externalAccountCredentialScopeKey(
  connectorKind: string,
  accountId: string,
): string {
  return NodeCrypto.createHash("sha256")
    .update(`external-account\0${connectorKind}\0${accountId}`)
    .digest("hex");
}

const TokenSecret = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAtEpochMs: Schema.Number,
  tokenType: Schema.String,
  scopes: Schema.Array(Schema.String),
  tokenUrl: Schema.String,
  clientId: Schema.String,
});
type TokenSecret = typeof TokenSecret.Type;

const PendingSecret = Schema.Struct({
  generation: Schema.Number,
  state: Schema.String,
  codeVerifier: Schema.String,
  tokenUrl: Schema.String,
  clientId: Schema.String,
  redirectUri: Schema.String,
  scopes: Schema.Array(Schema.String),
});
type PendingSecret = typeof PendingSecret.Type;

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  token_type: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
});

const GMAIL_IDENTITY_URL =
  "https://gmail.googleapis.com/gmail/v1/users/me/profile?fields=emailAddress";
const decodeGmailProfile = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      emailAddress: Schema.String.check(
        Schema.isMaxLength(320),
        Schema.isPattern(/^[^@\s]+@[^@\s]+$/),
      ),
    }),
  ),
);

// Compare a per-connection salted mailbox fingerprint, never a label, OAuth client ID or Personal Center profile.
const gmailIdentity = Effect.fn("OAuthTokenManager.gmailIdentity")(function* (
  http: ExternalAccountHttp["Service"],
  accountId: string,
  accessToken: string,
  previous: string | null,
) {
  const response = yield* http.get({
    configuredUrl: GMAIL_IDENTITY_URL,
    url: GMAIL_IDENTITY_URL,
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (response.status !== 200) return yield* rejected("connection_failed");
  const { emailAddress } = yield* decodeGmailProfile(response.bodyText).pipe(
    Effect.mapError(() => rejected("token_rejected")),
  );
  const salt = previous?.slice(0, 32) ?? NodeCrypto.randomBytes(16).toString("hex");
  const fingerprint =
    salt +
    NodeCrypto.createHash("sha256")
      .update(`gmail\0${salt}\0${accountId}\0${emailAddress.toLowerCase()}`)
      .digest("hex");
  if (previous !== null && previous !== fingerprint) return yield* rejected("token_rejected");
  return fingerprint;
});

const encodeToken = Schema.encodeEffect(Schema.fromJsonString(TokenSecret));
const decodeToken = Schema.decodeUnknownEffect(Schema.fromJsonString(TokenSecret));
const encodePending = Schema.encodeEffect(Schema.fromJsonString(PendingSecret));
const decodePending = Schema.decodeUnknownEffect(Schema.fromJsonString(PendingSecret));
const decodeTokenResponse = Schema.decodeEffect(Schema.fromJsonString(TokenResponse));

type AuthorizationRequest = Exclude<
  typeof ExternalAccountBeginAuthorizationRequest.Type,
  { readonly callback: string }
>;

export class OAuthTokenManager extends Context.Service<
  OAuthTokenManager,
  {
    readonly beginAuthorization: (
      request: AuthorizationRequest,
    ) => Effect.Effect<
      typeof ExternalAccountBeginAuthorizationResponse.Type,
      ExternalAccountRejected
    >;
    readonly discardPendingAuthorization: (
      accountId: string,
      state: string,
    ) => Effect.Effect<void, ExternalAccountRejected>;
    readonly completeAuthorization: (
      request: typeof ExternalAccountCompleteAuthorizationRequest.Type,
    ) => Effect.Effect<void, ExternalAccountRejected>;
    readonly accessToken: (accountId: string) => Effect.Effect<string, ExternalAccountRejected>;
    readonly clearSecrets: (accountId: string) => Effect.Effect<void, ExternalAccountRejected>;
    readonly invalidateForReauthorization: (
      accountId: string,
    ) => Effect.Effect<void, ExternalAccountRejected>;
    readonly probe: (
      accountId: string,
    ) => Effect.Effect<
      { readonly ok: boolean; readonly status: number | null },
      ExternalAccountRejected
    >;
  }
>()("@exodus/server/access/secrets/oauthTokenManager") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore;
  yield* publishLegacyExternalAccountCredentials;
  const sql = yield* SqlClient.SqlClient;
  const lookup = (yield* OutboundDnsLookup).resolve;
  const http = yield* ExternalAccountHttp;
  const inflight = new Map<string, Deferred.Deferred<string, ExternalAccountRejected>>();

  const requireCredentialUrl = (url: string) =>
    guardCredentialEndpoint(url, lookup).pipe(Effect.mapError(mapOutboundError));

  const writeNamed = (name: string, text: string) =>
    secrets
      .set(name, new TextEncoder().encode(text))
      .pipe(Effect.mapError(() => rejected("token_rejected")));

  const readNamed = <A>(
    name: string,
    decode: (input: string) => Effect.Effect<A, Schema.SchemaError>,
  ) =>
    secrets.get(name).pipe(
      Effect.mapError(() => rejected("token_rejected")),
      Effect.flatMap((value) =>
        Option.match(value, {
          onNone: () => Effect.succeed(Option.none<A>()),
          onSome: (bytes) =>
            decode(new TextDecoder().decode(bytes)).pipe(
              Effect.mapError(() => rejected("token_rejected")),
              Effect.asSome,
            ),
        }),
      ),
    );

  const removeNamed = (name: string) =>
    secrets.remove(name).pipe(Effect.mapError(() => rejected("token_rejected")));

  const query = <A extends object>(effect: Effect.Effect<A, SqlError>) =>
    effect.pipe(Effect.mapError(() => rejected("invalid_request")));

  const endpointKey = (value: string) => {
    try {
      return new URL(value).href;
    } catch {
      return undefined;
    }
  };

  const sameEndpoint = (left: string, right: string) => {
    const key = endpointKey(left);
    return key !== undefined && key === endpointKey(right);
  };

  type AccountCredential = {
    readonly connectorKind: string;
    readonly gmailIdentityHash: string | null;
    readonly status: "pending" | "active" | "revoked";
    readonly secretGeneration: number;
    readonly publishedGeneration: number | null;
    readonly authorizeUrl: string;
    readonly tokenUrl: string;
    readonly probeUrl: string | null;
  };

  const readAccount = (accountId: string) =>
    query(
      sql<{
        readonly connectorKind: string;
        readonly gmailIdentityHash: string | null;
        readonly status: AccountCredential["status"];
        readonly secretGeneration: number;
        readonly publishedGeneration: number | null;
        readonly authorizeUrl: string | null;
        readonly tokenUrl: string | null;
        readonly probeUrl: string | null;
      }>`
        SELECT connector_kind AS connectorKind, status, secret_generation AS secretGeneration,
          published_generation AS publishedGeneration, gmail_identity_hash AS gmailIdentityHash,
          authorize_url AS authorizeUrl, token_url AS tokenUrl, probe_url AS probeUrl
        FROM exodus_external_accounts WHERE account_id = ${accountId} AND connector_kind <> ${IMAP_CONNECTOR_KIND}
      `,
    ).pipe(
      Effect.flatMap((rows) => {
        const row = rows[0];
        if (row === undefined) return Effect.fail(rejected("not_found"));
        if (row.authorizeUrl === null || row.tokenUrl === null) {
          return Effect.fail(rejected("url_rejected"));
        }
        if (
          googleConnectorScope(row.connectorKind) !== undefined &&
          (row.authorizeUrl !== GOOGLE_AUTHORIZE_URL || row.tokenUrl !== GOOGLE_TOKEN_URL)
        )
          return Effect.fail(rejected("url_rejected"));
        return Effect.succeed({
          connectorKind: row.connectorKind,
          gmailIdentityHash: row.gmailIdentityHash,
          status: row.status,
          secretGeneration: row.secretGeneration,
          publishedGeneration: row.publishedGeneration,
          authorizeUrl: row.authorizeUrl,
          tokenUrl: row.tokenUrl,
          probeUrl:
            row.connectorKind === GMAIL_CONNECTOR_KIND
              ? GMAIL_PROFILE_PROBE
              : row.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND
                ? CALENDAR_PRIMARY_PROBE
                : row.probeUrl,
        } satisfies AccountCredential);
      }),
    );

  const currentGeneration = (accountId: string) =>
    query(sql<{ secretGeneration: number }>`
      SELECT secret_generation AS secretGeneration FROM exodus_external_accounts
      WHERE account_id = ${accountId}
    `).pipe(Effect.map((rows) => rows[0]?.secretGeneration));

  const removeAttemptPending = Effect.fn("OAuthTokenManager.removeAttemptPending")(function* (
    accountId: string,
    generation: number,
  ) {
    yield* removeNamed(externalAccountPendingSecretName(accountId, generation));
    if (generation > 1) {
      yield* removeNamed(externalAccountPendingSecretName(accountId, generation - 1));
    }
  });

  const publishedGenerationOf = (accountId: string) =>
    query(sql<{ publishedGeneration: number | null }>`
      SELECT published_generation AS publishedGeneration
      FROM exodus_external_accounts WHERE account_id = ${accountId}
    `).pipe(Effect.map((rows) => rows[0]?.publishedGeneration ?? null));

  const removePublishedCredential = Effect.fn("OAuthTokenManager.removePublishedCredential")(
    function* (accountId: string, generation: number | null) {
      if (generation !== null) {
        yield* removeNamed(externalAccountCredentialSecretName(accountId, generation));
      }
      yield* removeNamed(externalAccountTokenSecretName(accountId));
    },
  );

  const forgetPublishedGeneration = (accountId: string, generation: number | null) =>
    generation === null
      ? Effect.void
      : query(sql`
          UPDATE exodus_external_accounts
          SET published_generation = NULL
          WHERE account_id = ${accountId} AND published_generation = ${generation}
        `);

  const clearSecrets = Effect.fn("OAuthTokenManager.clear")(function* (accountId: string) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    // The slot is the one on the row this update revokes, not a pointer read
    // earlier. A reconnect can publish between those two points. An already
    // revoked row keeps that pointer until both deletes succeed.
    const bumped = yield* query(sql<{
      secretGeneration: number;
      publishedGeneration: number | null;
    }>`
      UPDATE exodus_external_accounts
      SET status = 'revoked', secret_generation = secret_generation + 1,
          revoked_at = ${updatedAt}, updated_at = ${updatedAt}
      WHERE account_id = ${accountId} AND status <> 'revoked'
      RETURNING secret_generation AS secretGeneration,
        published_generation AS publishedGeneration
    `);
    const disabled = bumped[0];
    const published =
      disabled !== undefined
        ? disabled.publishedGeneration
        : yield* publishedGenerationOf(accountId);
    yield* removePublishedCredential(accountId, published);
    yield* forgetPublishedGeneration(accountId, published);
    const generation = disabled?.secretGeneration ?? (yield* currentGeneration(accountId));
    if (generation !== undefined) yield* removeAttemptPending(accountId, generation);
  });

  const requireReauthorization = Effect.fn("OAuthTokenManager.reauthorize")(function* (
    accountId: string,
    generation: number,
  ) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    // The generation claim stays on secret_generation. The slot cleaned is the
    // one that claim disables, or the pointer still stored for that same claim.
    const claimed = yield* query(sql<{ publishedGeneration: number | null }>`
      UPDATE exodus_external_accounts
      SET status = 'pending', secret_generation = secret_generation + 1,
          revoked_at = NULL, updated_at = ${updatedAt}
      WHERE account_id = ${accountId} AND status <> 'revoked' AND secret_generation = ${generation}
      RETURNING published_generation AS publishedGeneration
    `);
    const retrying =
      claimed.length > 0
        ? []
        : yield* query(sql<{ publishedGeneration: number | null }>`
          SELECT published_generation AS publishedGeneration
          FROM exodus_external_accounts
          WHERE account_id = ${accountId} AND status = 'pending'
            AND published_generation IS NOT NULL AND secret_generation = ${generation + 1}
        `);
    if (claimed.length === 0 && retrying.length === 0) return;
    const slot =
      claimed.length > 0
        ? (claimed[0]?.publishedGeneration ?? null)
        : (retrying[0]?.publishedGeneration ?? null);
    yield* removePublishedCredential(accountId, slot);
    yield* forgetPublishedGeneration(accountId, slot);
    yield* removeNamed(externalAccountPendingSecretName(accountId, generation));
  });

  const invalidateForReauthorization = Effect.fn("OAuthTokenManager.invalidate")(function* (
    accountId: string,
  ) {
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    // Pending is not a usable grant. The slot comes from this update. A retry
    // that no longer matches reads the pointer still stored on the row, and a
    // pending row that already has a pointer does not bump again.
    const bumped = yield* query(sql<{
      secretGeneration: number;
      publishedGeneration: number | null;
    }>`
      UPDATE exodus_external_accounts
      SET status = 'pending',
          secret_generation = secret_generation + CASE
            WHEN status = 'pending' AND published_generation IS NOT NULL THEN 0
            ELSE 1
          END,
          revoked_at = NULL, updated_at = ${updatedAt}
      WHERE account_id = ${accountId} AND status <> 'revoked'
      RETURNING secret_generation AS secretGeneration,
        published_generation AS publishedGeneration
    `);
    const disabled = bumped[0];
    const published =
      disabled !== undefined
        ? disabled.publishedGeneration
        : yield* publishedGenerationOf(accountId);
    yield* removePublishedCredential(accountId, published);
    yield* forgetPublishedGeneration(accountId, published);
    const generation = disabled?.secretGeneration ?? (yield* currentGeneration(accountId));
    if (generation !== undefined) yield* removeAttemptPending(accountId, generation);
  });

  const rejectStaleWrite = (status: AccountCredential["status"]) =>
    rejected(status === "revoked" ? "revoked" : "token_rejected");

  const encodeCredential = (token: TokenSecret) =>
    encodeToken(token).pipe(Effect.mapError(() => rejected("token_rejected")));

  const storeToken = Effect.fn("OAuthTokenManager.store")(function* (
    accountId: string,
    generation: number,
    publishedGeneration: number,
    token: TokenSecret,
  ) {
    const gate = yield* readAccount(accountId);
    if (
      gate.status !== "active" ||
      gate.secretGeneration !== generation ||
      gate.publishedGeneration !== publishedGeneration
    ) {
      return yield* rejectStaleWrite(gate.status);
    }
    yield* writeNamed(
      externalAccountCredentialSecretName(accountId, publishedGeneration),
      yield* encodeCredential(token),
    );
    const after = yield* readAccount(accountId);
    if (
      after.status !== "active" ||
      after.secretGeneration !== generation ||
      after.publishedGeneration !== publishedGeneration
    ) {
      return yield* rejectStaleWrite(after.status);
    }
    return token.accessToken;
  });

  const postToken = Effect.fn("OAuthTokenManager.exchange")(function* (
    accountId: string,
    destination: string,
    body: URLSearchParams,
  ) {
    const account = yield* readAccount(accountId);
    if (!sameEndpoint(destination, account.tokenUrl)) return yield* rejected("url_rejected");
    yield* requireCredentialUrl(account.tokenUrl);
    const response = yield* http.postForm({
      configuredUrl: account.tokenUrl,
      url: destination,
      body: body.toString(),
    });
    if (response.status === 400 || response.status === 401)
      return yield* rejected("token_rejected");
    if (response.status < 200 || response.status >= 300)
      return yield* rejected("connection_failed");
    const parsed = yield* decodeTokenResponse(response.bodyText).pipe(
      Effect.mapError(() => rejected("token_rejected")),
    );
    const scope = googleConnectorScope(account.connectorKind);
    if (scope !== undefined && parsed.scope !== undefined && parsed.scope.trim() !== scope)
      return yield* rejected("token_rejected");
    // Verify the initial Calendar grant. A refresh may omit an unchanged scope
    // (RFC 6749 §5.1), but may never silently change the grant or erase its token.
    if (
      account.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND &&
      (!parsed.access_token.trim() ||
        parsed.expires_in <= 0 ||
        (parsed.refresh_token !== undefined && !parsed.refresh_token.trim()) ||
        (body.get("grant_type") === "authorization_code" && parsed.scope === undefined))
    )
      return yield* rejected("token_rejected");
    return parsed;
  });

  const beginAuthorization = Effect.fn("OAuthTokenManager.begin")(function* (
    request: AuthorizationRequest,
  ) {
    const account = yield* readAccount(request.accountId);
    if (account.status === "revoked") return yield* rejected("revoked");
    if (
      !sameEndpoint(request.authorizeUrl, account.authorizeUrl) ||
      !sameEndpoint(request.tokenUrl, account.tokenUrl)
    ) {
      return yield* rejected("url_rejected");
    }
    const scope = googleConnectorScope(account.connectorKind);
    if (scope !== undefined && (request.scopes.length !== 1 || request.scopes[0] !== scope)) {
      return yield* rejected("invalid_request");
    }
    if (
      account.connectorKind === GMAIL_CONNECTOR_KIND &&
      account.gmailIdentityHash === null &&
      account.status === "active"
    )
      return yield* rejected("invalid_request");
    yield* requireCredentialUrl(account.authorizeUrl);
    yield* requireCredentialUrl(account.tokenUrl);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const bumped = yield* query(sql<{ secretGeneration: number }>`
      UPDATE exodus_external_accounts
      SET secret_generation = secret_generation + 1, updated_at = ${updatedAt}
      WHERE account_id = ${request.accountId} AND status <> 'revoked'
      RETURNING secret_generation AS secretGeneration
    `);
    if (bumped.length === 0) return yield* rejected("revoked");
    const generation = bumped[0]?.secretGeneration;
    if (generation === undefined) return yield* rejected("revoked");
    const verifier = NodeCrypto.randomBytes(32).toString("base64url");
    const challenge = NodeCrypto.createHash("sha256").update(verifier).digest("base64url");
    const state = `${generation}.${NodeCrypto.randomBytes(16).toString("base64url")}`;
    const pending: PendingSecret = {
      generation,
      state,
      codeVerifier: verifier,
      tokenUrl: account.tokenUrl,
      clientId: request.clientId,
      redirectUri: request.redirectUri,
      scopes: [...request.scopes],
    };
    yield* writeNamed(
      externalAccountPendingSecretName(request.accountId, generation),
      yield* encodePending(pending).pipe(Effect.mapError(() => rejected("token_rejected"))),
    );
    const url = new URL(account.authorizeUrl);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", request.clientId);
    url.searchParams.set("redirect_uri", request.redirectUri);
    url.searchParams.set("scope", request.scopes.join(" "));
    if (scope !== undefined) {
      // Reauthorizing must issue a refresh token too; polling outlives the browser session.
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "consent");
    }
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return {
      authorizationUrl: url.toString(),
      state,
      ...(account.connectorKind === GMAIL_CONNECTOR_KIND
        ? { expectedGmailGrantRevision: publicationGeneration(generation) }
        : {}),
    };
  });

  const discardPendingAuthorization = Effect.fn("OAuthTokenManager.discardPending")(function* (
    accountId: string,
    state: string,
  ) {
    const generation = authorizationAttemptGeneration(state);
    if (generation === undefined) return;
    const name = externalAccountPendingSecretName(accountId, generation);
    const saved = Option.getOrUndefined(yield* readNamed(name, decodePending));
    if (saved?.state === state) yield* removeNamed(name);
  });

  // Take the verifier exactly once, even if clients submit the same callback concurrently.
  // Only secret-store access is serialized, not the remote exchange.
  const pendingLock = yield* Semaphore.make(1);
  const takePending = Effect.fn("OAuthTokenManager.takePending")(function* (
    request: typeof ExternalAccountCompleteAuthorizationRequest.Type,
  ) {
    const generation = authorizationAttemptGeneration(request.state);
    if (generation === undefined) return yield* rejected("invalid_request");
    const pendingName = externalAccountPendingSecretName(request.accountId, generation);
    const pending = Option.getOrUndefined(yield* readNamed(pendingName, decodePending));
    if (
      pending === undefined ||
      pending.generation !== generation ||
      pending.state !== request.state
    ) {
      return yield* rejected("invalid_request");
    }
    yield* removeNamed(pendingName);
    return pending;
  }, pendingLock.withPermits(1));

  const completeAuthorization = Effect.fn("OAuthTokenManager.complete")(function* (
    request: typeof ExternalAccountCompleteAuthorizationRequest.Type,
  ) {
    const pending = yield* takePending(request);
    const { generation } = pending;
    const parsed = yield* postToken(
      request.accountId,
      pending.tokenUrl,
      new URLSearchParams({
        grant_type: "authorization_code",
        code: request.code,
        redirect_uri: pending.redirectUri,
        client_id: pending.clientId,
        code_verifier: pending.codeVerifier,
      }),
    );
    if (parsed.refresh_token === undefined) return yield* rejected("token_rejected");
    const before = yield* readAccount(request.accountId);
    const gmail = before.connectorKind === GMAIL_CONNECTOR_KIND;
    if (
      before.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND &&
      (pending.scopes.length !== 1 || pending.scopes[0] !== CALENDAR_GOOGLE_READONLY_SCOPE)
    )
      return yield* rejected("token_rejected");
    if (gmail && (before.status === "revoked" || before.secretGeneration !== generation))
      return yield* rejectStaleWrite(before.status);
    const identity = gmail
      ? yield* gmailIdentity(http, request.accountId, parsed.access_token, before.gmailIdentityHash)
      : null;
    const candidate = publicationGeneration(generation);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    yield* writeNamed(
      externalAccountCredentialSecretName(request.accountId, candidate),
      yield* encodeCredential({
        accessToken: parsed.access_token,
        refreshToken: parsed.refresh_token,
        expiresAtEpochMs: now + parsed.expires_in * 1000,
        tokenType: parsed.token_type ?? "Bearer",
        scopes: pending.scopes,
        tokenUrl: pending.tokenUrl,
        clientId: pending.clientId,
      }),
    );
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const [activated] = yield* query(sql<{
      readonly secretGeneration: number;
      readonly publishedGeneration: number | null;
    }>`
      UPDATE exodus_external_accounts
      SET status = 'active', secret_generation = ${candidate},
          published_generation = ${candidate}, updated_at = ${updatedAt}, revoked_at = NULL,
          gmail_identity_hash = ${identity}
      WHERE account_id = ${request.accountId} AND status <> 'revoked' AND secret_generation = ${generation}
        AND (connector_kind <> ${GMAIL_CONNECTOR_KIND}
          OR gmail_identity_hash = ${identity}
          OR (gmail_identity_hash IS NULL AND status = 'pending' AND NOT EXISTS (
            SELECT 1 FROM exodus_observation_subscriptions s
            WHERE s.credential_scope_key = exodus_external_accounts.credential_scope_key
          )))
      RETURNING secret_generation AS secretGeneration, published_generation AS publishedGeneration
    `);
    if (activated === undefined || activated.publishedGeneration !== candidate) {
      yield* removeNamed(externalAccountCredentialSecretName(request.accountId, candidate));
      return yield* rejected("token_rejected");
    }
    if (before.publishedGeneration !== null && before.publishedGeneration !== candidate) {
      yield* removeNamed(
        externalAccountCredentialSecretName(request.accountId, before.publishedGeneration),
      );
    }
    yield* removeNamed(externalAccountTokenSecretName(request.accountId));
    return yield* Effect.void;
  });

  const refresh = Effect.fn("OAuthTokenManager.refresh")(function* (
    accountId: string,
    generation: number,
    publishedGeneration: number,
    current: TokenSecret,
  ) {
    const parsed = yield* postToken(
      accountId,
      current.tokenUrl,
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: current.refreshToken,
        client_id: current.clientId,
      }),
    ).pipe(
      Effect.catchIf(
        (error) => error.reason === "token_rejected",
        (error) =>
          requireReauthorization(accountId, generation).pipe(Effect.andThen(Effect.fail(error))),
      ),
    );
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    return yield* storeToken(accountId, generation, publishedGeneration, {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? current.refreshToken,
      expiresAtEpochMs: now + parsed.expires_in * 1000,
      tokenType: parsed.token_type ?? current.tokenType,
      scopes: current.scopes,
      tokenUrl: current.tokenUrl,
      clientId: current.clientId,
    });
  });

  const readAccessToken: (accountId: string) => Effect.Effect<string, ExternalAccountRejected> =
    Effect.fn("OAuthTokenManager.readAccessToken")(function* (accountId: string) {
      const account = yield* readAccount(accountId);
      if (account.status === "revoked") return yield* rejected("revoked");
      if (account.status !== "active" || account.publishedGeneration === null) {
        return yield* rejected("token_rejected");
      }
      const token = Option.getOrUndefined(
        yield* readNamed(
          externalAccountCredentialSecretName(accountId, account.publishedGeneration),
          decodeToken,
        ),
      );
      if (token === undefined) return yield* rejected("token_rejected");
      if (
        account.connectorKind === CALENDAR_GOOGLE_CONNECTOR_KIND &&
        (token.scopes.length !== 1 || token.scopes[0] !== CALENDAR_GOOGLE_READONLY_SCOPE)
      )
        return yield* rejected("token_rejected");
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      if (token.expiresAtEpochMs - REFRESH_SKEW_MS > now) return token.accessToken;
      return yield* refresh(
        accountId,
        account.secretGeneration,
        account.publishedGeneration,
        token,
      );
    });

  const accessToken: (accountId: string) => Effect.Effect<string, ExternalAccountRejected> =
    Effect.fn("OAuthTokenManager.accessToken")((accountId: string) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const flight = yield* Deferred.make<string, ExternalAccountRejected>();
          const current = inflight.get(accountId);
          if (current !== undefined) return yield* restore(Deferred.await(current));
          // Registration and installing the finalizer cannot be interrupted. Only the owner
          // completes this flight; cancelling a waiter never cancels the account's refresh.
          inflight.set(accountId, flight);
          return yield* restore(readAccessToken(accountId)).pipe(
            Effect.onExit((exit) => {
              if (inflight.get(accountId) === flight) inflight.delete(accountId);
              return Deferred.done(flight, exit);
            }),
          );
        }),
      ),
    );

  const probe = Effect.fn("OAuthTokenManager.probe")(function* (accountId: string) {
    const account = yield* readAccount(accountId);
    const token = yield* accessToken(accountId);
    if (account.probeUrl === null) return { ok: true, status: null };
    yield* requireCredentialUrl(account.probeUrl);
    const response = yield* http.get({
      configuredUrl: account.probeUrl,
      url: account.probeUrl,
      statusOnly: true,
      headers: { authorization: `Bearer ${token}` },
    });
    return { ok: response.status >= 200 && response.status < 300, status: response.status };
  });

  return OAuthTokenManager.of({
    beginAuthorization,
    discardPendingAuthorization,
    completeAuthorization,
    accessToken,
    clearSecrets,
    invalidateForReauthorization,
    probe,
  });
});

export const layer = Layer.effect(OAuthTokenManager, make);

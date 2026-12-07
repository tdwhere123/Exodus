import {
  type ExternalAccountImapCreateRequest,
  ExternalAccountRejected,
  IMAP_CONNECTOR_KIND,
  IMAP_READONLY_SCOPE,
  ImapAccountCredential,
} from "@exodus/contracts/observation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { guardOutboundUrl, type OutboundLookup } from "../../platform/http/outboundUrlGuard.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";
import {
  externalAccountCredentialScopeKey,
  externalAccountCredentialSecretName,
} from "./oauthTokenManager.ts";

const rejected = (reason: ExternalAccountRejected["reason"]) =>
  new ExternalAccountRejected({ reason });
const encode = Schema.encodeEffect(Schema.fromJsonString(ImapAccountCredential));
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(ImapAccountCredential));

export const guardImapEndpoint = Effect.fn("ExternalAccount.guardImapEndpoint")(function* (
  hostname: string,
  lookup: OutboundLookup,
) {
  const guard = yield* guardOutboundUrl("https://" + hostname, lookup).pipe(
    Effect.mapError(() => rejected("url_rejected")),
  );
  if (guard.url.hostname !== hostname || !guard.addresses[0])
    return yield* rejected("url_rejected");
  // DNS results are filtered by the existing platform guard, then pinned for the actual socket.
  return { hostname, address: guard.addresses[0], port: 993 };
});

export const registerImapAccount = Effect.fn("ExternalAccount.registerImap")(function* (
  request: typeof ExternalAccountImapCreateRequest.Type,
  lookup: OutboundLookup,
  secrets: ServerSecretStore["Service"],
) {
  const sql = yield* SqlClient.SqlClient;
  const hostname = request.hostname.toLowerCase();
  yield* guardImapEndpoint(hostname, lookup);
  const bytes = new TextEncoder().encode(
    yield* encode({
      hostname,
      user: request.user,
      passwordReference: request.passwordReference,
    }).pipe(Effect.mapError(() => rejected("invalid_request"))),
  );
  const now = DateTime.formatIso(yield* DateTime.now);
  const key = externalAccountCredentialScopeKey(IMAP_CONNECTOR_KIND, request.accountId);
  const slot = externalAccountCredentialSecretName(request.accountId, 1);
  const scopes = '["' + IMAP_READONLY_SCOPE + '"]';

  // Protect ownership of the slot with the same DB writer transaction used by revocation.
  // Only the winning INSERT can write the slot. A prior crash may have left an unpublished
  // reference there; replace it while holding the writer lock, never clean it up after releasing
  // that lock (which could delete a subsequent successful publication).
  yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const inserted = yield* sql<{ accountId: string }>`
      INSERT INTO exodus_external_accounts(
        account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
        secret_generation, published_generation, authorize_url, token_url, probe_url,
        created_at, updated_at, revoked_at
      ) VALUES(${request.accountId}, ${IMAP_CONNECTOR_KIND}, ${request.subject},
        ${scopes}, ${key}, 'active', 1, 1, NULL, NULL, NULL, ${now}, ${now}, NULL)
      ON CONFLICT(account_id) DO NOTHING RETURNING account_id AS accountId
    `;
        if (inserted.length === 0) return yield* rejected("conflict");
        yield* secrets.set(slot, bytes).pipe(Effect.mapError(() => rejected("invalid_request")));
      }),
    )
    .pipe(
      Effect.mapError((error) =>
        error._tag === "external_account_rejected" ? error : rejected("invalid_request"),
      ),
      Effect.uninterruptible,
    );
});

export const readLiveImapCredentialGeneration = Effect.fn("ExternalAccount.liveImapGeneration")(
  function* (accountId: string, scopeKey: string | null) {
    if (scopeKey !== externalAccountCredentialScopeKey(IMAP_CONNECTOR_KIND, accountId))
      return yield* rejected("invalid_request");
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ generation: number; publication: number }>`
    SELECT secret_generation AS generation, published_generation AS publication
    FROM exodus_external_accounts
    WHERE account_id = ${accountId} AND connector_kind = ${IMAP_CONNECTOR_KIND}
      AND credential_scope_key = ${scopeKey} AND status = 'active' AND published_generation IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(scopes_json) WHERE value = ${IMAP_READONLY_SCOPE})
  `.pipe(Effect.mapError(() => rejected("invalid_request")));
    if (row === undefined) return yield* rejected("revoked");
    return row;
  },
);

export const loadImapCredential = Effect.fn("ExternalAccount.loadImapCredential")(function* (
  accountId: string,
  publication: number,
  secrets: ServerSecretStore["Service"],
) {
  const stored = yield* secrets
    .get(externalAccountCredentialSecretName(accountId, publication))
    .pipe(Effect.mapError(() => rejected("invalid_request")));
  if (Option.isNone(stored)) return yield* rejected("token_rejected");
  return yield* decode(new TextDecoder().decode(stored.value)).pipe(
    Effect.mapError(() => rejected("token_rejected")),
  );
});

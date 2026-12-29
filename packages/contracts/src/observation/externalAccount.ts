import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../protocol/identity/baseSchemas.ts";
import { ObservationSubscriptionId } from "../protocol/identity/ids.ts";
import { SecretReference } from "../protocol/identity/secretReference.ts";
import { IMAP_CONNECTOR_KIND } from "./imapSource.ts";
import { LabelId } from "./gmailSource.ts";
import { ObservationInstant } from "./truth/sourceKind.ts";

export const CALENDAR_GOOGLE_CONNECTOR_KIND = "google-calendar";
export const CALENDAR_GOOGLE_READONLY_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

const AccountId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
);
const ConnectorKind = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/),
);
const ScopeList = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).check(
  Schema.isMaxLength(32),
);

export const ExternalAccountStatus = Schema.Literals(["pending", "active", "revoked"]);
export type ExternalAccountStatus = typeof ExternalAccountStatus.Type;

const ExternalCollectionHealth = Schema.Struct({
  subscriptionId: ObservationSubscriptionId,
  state: Schema.Literals([
    "awaiting_sync",
    "syncing",
    "current",
    "recovered",
    "auth_failed",
    "rate_limited",
    "unavailable",
    "paused",
    "revoked",
  ]),
  lastSuccessAt: Schema.NullOr(ObservationInstant),
  lastCompleteAt: Schema.optionalKey(ObservationInstant),
  lastFailureAt: Schema.NullOr(ObservationInstant),
  hasHistoryGap: Schema.Boolean,
});

export const ExternalAccountPublic = Schema.Struct({
  accountId: AccountId,
  connectorKind: ConnectorKind,
  subject: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  scopes: ScopeList,
  credentialScopeKey: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  status: ExternalAccountStatus,
  createdAt: ObservationInstant,
  updatedAt: ObservationInstant,
  revokedAt: Schema.NullOr(ObservationInstant),
  // Loaded with list only. Ordinary credential checks do not scan the subscription ledger.
  collections: Schema.optionalKey(Schema.Array(ExternalCollectionHealth)),
  // Settings only: absent = mailbox not verified, null = verified but the credential expired.
  gmailGrantRevision: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});
export type ExternalAccountPublic = typeof ExternalAccountPublic.Type;

export const ExternalAccountListRequest = Schema.Struct({});
export const ExternalAccountListGmailLabelsRequest = Schema.Struct({
  accountId: AccountId,
  gmailGrantRevision: Schema.Int.check(Schema.isGreaterThan(0)),
});
export const ExternalAccountListGmailLabelsResponse = Schema.Struct({
  ...ExternalAccountListGmailLabelsRequest.fields,
  labels: Schema.Array(
    Schema.Struct({ id: LabelId, name: TrimmedNonEmptyString.check(Schema.isMaxLength(225)) }),
  ).check(Schema.isMaxLength(10_000)),
});
const DesktopAuthorizationStatus = Schema.Struct({
  configured: Schema.Boolean,
  waitingFor: Schema.NullOr(AccountId),
});
export const ExternalAccountListResponse = Schema.Struct({
  accounts: Schema.Array(ExternalAccountPublic),
  gmailDesktop: Schema.optionalKey(DesktopAuthorizationStatus),
  calendarDesktop: Schema.optionalKey(DesktopAuthorizationStatus),
});

export const ExternalAccountGetRequest = Schema.Struct({ accountId: AccountId });
export const ExternalAccountGetResponse = Schema.Struct({
  account: Schema.NullOr(ExternalAccountPublic),
});

const ExternalAccountOAuthCreateRequest = Schema.Struct({
  accountId: AccountId,
  connectorKind: ConnectorKind,
  subject: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  scopes: ScopeList,
  authorizeUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  tokenUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  probeUrl: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(2048))),
});
const ImapHostname = TrimmedNonEmptyString.check(
  Schema.isMaxLength(253),
  Schema.isPattern(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i,
  ),
);
const ImapUser = TrimmedNonEmptyString.check(Schema.isPattern(/^[\x20-\x7e]{1,320}$/));
export const ImapAccountCredential = Schema.Struct({
  hostname: ImapHostname,
  user: ImapUser,
  passwordReference: SecretReference,
}).annotate({ parseOptions: { onExcessProperty: "error" } });

export const ExternalAccountImapCreateRequest = Schema.Struct({
  accountId: AccountId,
  connectorKind: Schema.Literal(IMAP_CONNECTOR_KIND),
  subject: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  ...ImapAccountCredential.fields,
}).annotate({ parseOptions: { onExcessProperty: "error" } });
export const ExternalAccountCreateRequest = Schema.Union([
  ExternalAccountImapCreateRequest,
  ExternalAccountOAuthCreateRequest,
]);
export const ExternalAccountCreateResponse = Schema.Struct({
  account: ExternalAccountPublic,
});

export const ExternalAccountRevokeRequest = Schema.Struct({ accountId: AccountId });
export const ExternalAccountRevokeResponse = Schema.Struct({
  account: ExternalAccountPublic,
});

const ManualOAuthRequest = Schema.Struct({
  accountId: AccountId,
  authorizeUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  tokenUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  clientId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  redirectUri: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  scopes: ScopeList,
});
export const ExternalAccountBeginAuthorizationRequest = Schema.Union([
  ManualOAuthRequest,
  Schema.Struct({
    accountId: AccountId,
    callback: Schema.Literals(["gmail_desktop", "calendar_desktop"]),
    clientId: Schema.optionalKey(ManualOAuthRequest.fields.clientId),
  }).annotate({ parseOptions: { onExcessProperty: "error" } }),
]);
export const ExternalAccountBeginAuthorizationResponse = Schema.Struct({
  authorizationUrl: TrimmedNonEmptyString,
  state: TrimmedNonEmptyString,
  // Only a matching published Gmail grant can complete an INBOX choice made at sign-in.
  expectedGmailGrantRevision: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});

export const ExternalAccountCompleteAuthorizationRequest = Schema.Struct({
  accountId: AccountId,
  code: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  state: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export const ExternalAccountCompleteAuthorizationResponse = Schema.Struct({
  account: ExternalAccountPublic,
});

export const ExternalAccountTestConnectionRequest = Schema.Struct({ accountId: AccountId });
export const ExternalAccountTestConnectionResponse = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.NullOr(Schema.Int),
});

export class ExternalAccountRejected extends Schema.TaggedError<ExternalAccountRejected>()(
  "external_account_rejected",
  {
    reason: Schema.Literals([
      "not_found",
      "revoked",
      "conflict",
      "invalid_request",
      "token_rejected",
      "connection_failed",
      "url_rejected",
    ]),
  },
) {}

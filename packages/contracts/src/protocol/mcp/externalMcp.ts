import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import { BotId, RequestId } from "../identity/ids.ts";
import { SecretProviderId, SecretReference } from "../identity/secretReference.ts";

const ServerId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/));
const DisplayName = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const Endpoint = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));
export const ExternalMcpToolName = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,128}$/));
const ToolNames = Schema.Array(ExternalMcpToolName).check(Schema.isMaxLength(256));
const Grant = Schema.Struct({ botId: BotId, tools: ToolNames });
const ExternalMcpServer = Schema.Struct({
  serverId: ServerId,
  version: PositiveInt,
  name: DisplayName,
  endpoint: Endpoint,
  credentialProvider: Schema.NullOr(SecretProviderId),
  state: Schema.Literals([
    "unchecked",
    "available",
    "unavailable",
    "authorization_required",
    "expired",
    "disconnected",
  ]),
  checkedAt: Schema.NullOr(Schema.String),
  validUntil: Schema.NullOr(Schema.String),
  tools: ToolNames,
  grants: Schema.Array(Grant),
});
export type ExternalMcpServer = typeof ExternalMcpServer.Type;

export const ExternalMcpListResponse = Schema.Struct({
  servers: Schema.Array(ExternalMcpServer),
});
export const ExternalMcpChange = Schema.Struct({
  requestId: RequestId,
  serverId: ServerId,
  // Version zero creates a new entry. Reconfiguring never inherits grants.
  expectedVersion: NonNegativeInt,
  change: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("configure"),
      name: DisplayName,
      endpoint: Endpoint,
      credential: Schema.NullOr(SecretReference),
    }),
    Schema.Struct({ kind: Schema.Literal("check") }),
    Schema.Struct({ kind: Schema.Literal("grant"), ...Grant.fields }),
    Schema.Struct({ kind: Schema.Literal("disconnect") }),
  ]),
});
export type ExternalMcpChange = typeof ExternalMcpChange.Type;
export const ExternalMcpChanged = Schema.Struct({
  serverId: ServerId,
  version: PositiveInt,
});
export type ExternalMcpChanged = typeof ExternalMcpChanged.Type;

export class ExternalMcpRejected extends Schema.TaggedError<ExternalMcpRejected>()(
  "external_mcp_rejected",
  {
    reason: Schema.Literals([
      "invalid_configuration",
      "conflict",
      "not_ready",
      "invalid_grant",
      "storage_unavailable",
    ]),
  },
) {}

import { ExternalMcpOAuthConfig } from "./oauth.ts";
import * as Schema from "effect/Schema";

import {
  NonNegativeInt,
  PositiveInt,
  RunId,
  ProjectId,
  TrimmedNonEmptyString,
} from "../identity/baseSchemas.ts";
import { BotId, RequestId } from "../identity/ids.ts";
import { SecretProviderId, SecretReference } from "../identity/secretReference.ts";

const ServerId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/));
const DisplayName = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
const Endpoint = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));
export const ExternalMcpToolName = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,128}$/));
const ToolNames = Schema.Array(ExternalMcpToolName).check(Schema.isMaxLength(256));
export const ExternalMcpTask = Schema.Struct({
  serverId: ServerId,
  version: PositiveInt,
  tool: ExternalMcpToolName,
  argumentsDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type ExternalMcpTask = typeof ExternalMcpTask.Type;
const Grant = Schema.Struct({
  botId: BotId,
  tools: ToolNames,
  delegatedWorkers: Schema.optionalKey(Schema.Boolean),
  automation: Schema.optionalKey(Schema.Boolean),
  askEveryTime: Schema.optionalKey(Schema.Boolean),
});
const PendingCall = Schema.Struct({
  // Use this host-issued ID as the decision requestId. It is valid only for the suspended call.
  requestId: RequestId,
  botId: BotId,
  runId: RunId,
  caller: Schema.Literals(["bot", "delegated", "automation"]),
  tool: ExternalMcpToolName,
  argumentsJson: Schema.String,
  expiresAt: Schema.String,
});
const ExternalMcpServer = Schema.Struct({
  serverId: ServerId,
  version: PositiveInt,
  name: DisplayName,
  endpoint: Endpoint,
  localProjectId: Schema.optionalKey(ProjectId),
  oauth: Schema.optionalKey(ExternalMcpOAuthConfig),
  toolDetails: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: ExternalMcpToolName,
        description: Schema.String,
        example: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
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
  pendingCalls: Schema.optionalKey(Schema.Array(PendingCall)),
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
      oauth: Schema.optionalKey(ExternalMcpOAuthConfig),
      name: DisplayName,
      endpoint: Endpoint,
      credential: Schema.NullOr(SecretReference),
    }),
    Schema.Struct({
      kind: Schema.Literal("configureCodeGraph"),
      name: DisplayName,
      projectId: ProjectId,
    }),
    Schema.Struct({ kind: Schema.Literal("check") }),
    Schema.Struct({ kind: Schema.Literal("grant"), ...Grant.fields }),
    Schema.Struct({ kind: Schema.Literal("decideCall"), approve: Schema.Boolean }),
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

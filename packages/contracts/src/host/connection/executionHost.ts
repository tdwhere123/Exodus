import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PortSchema,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { BotId, Revision } from "../../protocol/identity/ids.ts";

export const ExecutionHostAccess = Schema.Literals(["local", "ssh_managed", "peer_direct"]);
export type ExecutionHostAccess = typeof ExecutionHostAccess.Type;

export const ExecutionHostPresence = Schema.Literals(["online", "offline", "disabled", "unknown"]);
export type ExecutionHostPresence = typeof ExecutionHostPresence.Type;

export const PiReadiness = Schema.Literals(["ready", "unconfigured", "unknown"]);
export type PiReadiness = typeof PiReadiness.Type;

export const HostPressure = Schema.Literals(["normal", "elevated", "critical", "unknown"]);
export type HostPressure = typeof HostPressure.Type;

export const HostResourceSummary = Schema.Struct({
  availableMemoryBytes: Schema.NullOr(NonNegativeInt),
  totalMemoryBytes: Schema.NullOr(NonNegativeInt),
  pressure: HostPressure,
  heavyAdmissionFreeSlots: Schema.NullOr(NonNegativeInt),
  sampledAt: Schema.NullOr(NonNegativeInt),
  freshness: Schema.Literals(["fresh", "stale", "unknown"]),
});
export type HostResourceSummary = typeof HostResourceSummary.Type;

export const RemoteProjectSummary = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
});
export type RemoteProjectSummary = typeof RemoteProjectSummary.Type;

export const ExecutionHostProfile = Schema.Struct({
  environmentId: Schema.Union([Schema.Literal("local"), EnvironmentId]),
  access: ExecutionHostAccess,
  presence: ExecutionHostPresence,
  label: TrimmedNonEmptyString,
  os: Schema.NullOr(TrimmedNonEmptyString),
  arch: Schema.NullOr(TrimmedNonEmptyString),
  piReadiness: PiReadiness,
  projects: Schema.Array(RemoteProjectSummary),
  resources: Schema.NullOr(HostResourceSummary),
});
export type ExecutionHostProfile = typeof ExecutionHostProfile.Type;

export const SshDiscoveredHost = Schema.Struct({
  alias: TrimmedNonEmptyString,
  hostname: TrimmedNonEmptyString,
  username: Schema.NullOr(TrimmedNonEmptyString),
  port: Schema.NullOr(PortSchema),
  source: Schema.Literals(["ssh-config", "known-hosts"]),
});
export type SshDiscoveredHost = typeof SshDiscoveredHost.Type;

export const SshHostTargetInput = Schema.Struct({
  alias: TrimmedNonEmptyString,
  username: Schema.optionalKey(TrimmedNonEmptyString),
  port: Schema.optionalKey(PortSchema),
});
export type SshHostTargetInput = typeof SshHostTargetInput.Type;

/** Id of a build this server registered. A filesystem path does not match. */
const TrustedBuildId = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-f0-9]{64}$/));

export const SshHostConnectInput = Schema.Struct({
  ...SshHostTargetInput.fields,
  trustedBuildId: Schema.optionalKey(TrustedBuildId),
});
export type SshHostConnectInput = typeof SshHostConnectInput.Type;

export const ExecutionHostList = Schema.Struct({
  hosts: Schema.Array(ExecutionHostProfile),
});
export type ExecutionHostList = typeof ExecutionHostList.Type;

export const ExecutionHostResourceInput = Schema.Struct({
  environmentId: Schema.Union([Schema.Literal("local"), EnvironmentId]),
});
export type ExecutionHostResourceInput = typeof ExecutionHostResourceInput.Type;

export const HostCapability = Schema.Literals(["read", "dispatch"]);
export type HostCapability = typeof HostCapability.Type;

export const HostCapabilityCeiling = Schema.Array(HostCapability).check(Schema.isMinLength(1));
export type HostCapabilityCeiling = typeof HostCapabilityCeiling.Type;

export class ExecutionHostRequestError extends Schema.TaggedError<ExecutionHostRequestError>()(
  "ExecutionHostRequestError",
  {
    code: Schema.Literals([
      "linked_environments_disabled",
      "bootstrap_required",
      "ssh_failed",
      "not_found",
      "invalid_target",
      "grant_conflict",
    ]),
    message: Schema.String,
  },
) {}

export const BotHostGrant = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  projectId: Schema.NullOr(ProjectId),
  capabilityCeiling: HostCapabilityCeiling,
  status: Schema.Literals(["active", "revoked"]),
  revision: Revision,
  revokedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type BotHostGrant = typeof BotHostGrant.Type;

export const BotHostGrantList = Schema.Struct({
  grants: Schema.Array(BotHostGrant),
});
export type BotHostGrantList = typeof BotHostGrantList.Type;

export const BotHostGrantListInput = Schema.Struct({
  botId: Schema.optionalKey(BotId),
});
export type BotHostGrantListInput = typeof BotHostGrantListInput.Type;

export const BotHostGrantWrite = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  projectId: Schema.NullOr(ProjectId),
  capabilityCeiling: HostCapabilityCeiling,
  expectedRevision: Schema.NullOr(Revision),
});
export type BotHostGrantWrite = typeof BotHostGrantWrite.Type;

export const BotHostGrantRevoke = Schema.Struct({
  botId: BotId,
  environmentId: EnvironmentId,
  projectId: Schema.NullOr(ProjectId),
  expectedRevision: Schema.NullOr(Revision),
});
export type BotHostGrantRevoke = typeof BotHostGrantRevoke.Type;

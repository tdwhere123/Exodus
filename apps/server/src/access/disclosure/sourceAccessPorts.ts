import type {
  BindingId,
  BotId,
  ConversationId,
  ObservationSubscriptionId,
  ProjectId,
  RequestId,
  RunId,
  ThreadId,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  GrantSourceDisclosureCommand,
  RevokeSourceDisclosureCommand,
  SourceDisclosureGrant,
} from "@exodus/contracts/automation";
import type {
  ExecutionDisclosureRef,
  ExecutionSnapshotId,
  ToolId,
} from "@exodus/contracts/execution";
import type { ObservationInstant } from "@exodus/contracts/observation";
import type { SourceOwner } from "@exodus/contracts/source";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  InternalFault,
} from "@exodus/contracts/protocol/command";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import type { PureCommandWrite } from "../../protocol/command/rpcCommandPolicy.ts";

export type DisclosureAccessCommandTag =
  | typeof GrantSourceDisclosureCommand
  | typeof RevokeSourceDisclosureCommand;

export interface SourceAccessWorkItemSummary {
  readonly workItemId: WorkItemId;
  readonly projectId: ProjectId | null;
  readonly origin: {
    readonly conversationId: ConversationId | null;
    readonly audience: SourceOwner;
  };
  readonly currentAttemptId: WorkAttemptId | null;
  readonly responsibleBotId: BotId;
}

export interface SourceAccessLookupPortShape {
  readonly isPrivateObservationSourceLive: (
    subscriptionId: ObservationSubscriptionId,
  ) => Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
  readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
  readonly readSnapshotToolCeiling: (
    runId: RunId,
  ) => Effect.Effect<
    ReadonlyArray<ToolId> | undefined,
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
  readonly readSnapshotDisclosures: (
    snapshotId: ExecutionSnapshotId,
  ) => Effect.Effect<
    ReadonlyArray<ExecutionDisclosureRef> | undefined,
    Schema.SchemaError | SqlError,
    SqlClient.SqlClient
  >;
  readonly readWorkItem: (
    workItemId: WorkItemId,
  ) => Effect.Effect<
    SourceAccessWorkItemSummary | undefined,
    SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >;
  readonly readWorkAttemptByChildThread: (
    threadId: ThreadId,
  ) => Effect.Effect<
    { readonly workItemId: WorkItemId; readonly bindingId: BindingId } | undefined,
    SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >;
  readonly admitDisclosureCommand: (
    envelope: CommandEnvelope<DisclosureAccessCommandTag>,
    write: PureCommandWrite<DisclosureAccessCommandTag>,
  ) => Effect.Effect<CommandReceipt<DisclosureAccessCommandTag>, CommandError, SqlClient.SqlClient>;
  readonly appendDisclosureObservationChange: (
    grant: SourceDisclosureGrant,
    occurredAt: ObservationInstant,
    commandRequestId: RequestId,
  ) => Effect.Effect<void, SqlError | InternalFault, SqlClient.SqlClient>;
  readonly notifyDisclosureObservationCommitted: Effect.Effect<void>;
}

const UNCONFIGURED_INTERNAL_FAULT: InternalFault = { _tag: "internal_fault" };

export const defaultSourceAccessLookupPort: SourceAccessLookupPortShape = {
  isPrivateObservationSourceLive: () => Effect.succeed(false),
  isScratchProject: () => Effect.succeed(false),
  readSnapshotToolCeiling: () => Effect.undefined,
  readSnapshotDisclosures: () => Effect.undefined,
  readWorkItem: () => Effect.undefined,
  readWorkAttemptByChildThread: () => Effect.undefined,
  admitDisclosureCommand: () => Effect.fail(UNCONFIGURED_INTERNAL_FAULT),
  appendDisclosureObservationChange: () => Effect.void,
  notifyDisclosureObservationCommitted: Effect.void,
};

export const SourceAccessLookupPort = Context.Reference<SourceAccessLookupPortShape>(
  "@exodus/server/access/disclosure/sourceAccessPorts/SourceAccessLookupPort",
  {
    defaultValue: () => defaultSourceAccessLookupPort,
  },
);

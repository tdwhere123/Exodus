import type {
  ExecutionCallerContext,
  AuthorizationDecision,
  ThreadOrProjectTarget,
} from "@exodus/contracts/access";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import type { ExecutionCredential } from "../InboundPeerWorkerAuthorization.ts";
import type { VerifiedHumanPrincipal } from "../session/HumanPrincipal.ts";
import type {
  BindingId,
  BotId,
  ConversationId,
  ObservationDeliveryId,
  ObservationRuleId,
  SourceDisclosureId,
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
import type { SourceOwner, SourceRef } from "@exodus/contracts/source";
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
  readonly prepareWorkerExecutionCheck?: (
    threadId: ThreadId,
  ) => Effect.Effect<
    Effect.Effect<boolean, SqlError | Schema.SchemaError, SqlClient.SqlClient>,
    SqlError | Schema.SchemaError,
    SqlClient.SqlClient
  >;
  readonly isPrivateObservationSourceLive: (
    subscriptionId: ObservationSubscriptionId,
  ) => Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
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

// Keep the authorization service key independent of its policy-consuming implementation.
export type SourceReadPrincipal = ExecutionCallerContext | VerifiedHumanPrincipal;
export interface RoomAutomationWorkerAdmission {
  readonly deliveryId: ObservationDeliveryId;
  readonly attemptId: WorkAttemptId;
}
export interface SourceReadAuthorizationOptions {
  readonly ruleId?: ObservationRuleId;
  readonly disclosureId?: SourceDisclosureId;
  // Supplied only by Worker admission after claiming the delivery in its transaction.
  readonly automationAdmission?: RoomAutomationWorkerAdmission;
}
export type MaintenanceCredential = ExecutionCredential & {
  readonly execution: ExecutionRunIdentity;
  readonly maintenanceOperationId: string;
};
export class SourceAuthorization extends Context.Service<
  SourceAuthorization,
  {
    readonly authorizeProjectAccess: (
      caller: ExecutionCallerContext,
      targetProjectId: ProjectId,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly checkProjectAccessReadOnly: (
      caller: ExecutionCallerContext,
      targetProjectId: ProjectId,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeHistorySourceReadOnly: (
      caller: ExecutionCallerContext,
      source: SourceRef,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeSourceRead: (
      caller: ExecutionCallerContext,
      source: SourceRef,
      options?: SourceReadAuthorizationOptions,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeHumanSourceRead?: (
      principal: VerifiedHumanPrincipal,
      source: SourceRef,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizePrincipalSourceRead?: (
      principal: SourceReadPrincipal,
      source: SourceRef,
      options?: SourceReadAuthorizationOptions,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeThreadOrProjectTool: (
      callerThreadId: ThreadId,
      target: ThreadOrProjectTarget,
      credential?: ExecutionCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeExecution: (
      credential: ExecutionCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly authorizeMaintenance?: (
      credential: MaintenanceCredential,
    ) => Effect.Effect<AuthorizationDecision, InternalFault>;
    readonly readAuthorizedToolIds: (
      credential: ExecutionCredential & { readonly execution: ExecutionRunIdentity },
    ) => Effect.Effect<ReadonlyArray<ToolId> | undefined, InternalFault>;
    readonly readLiveCallerByThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ExecutionCallerContext | undefined, InternalFault>;
    readonly isWorkerThread?: (threadId: ThreadId) => Effect.Effect<boolean, InternalFault>;
  }
>()("@exodus/server/access/disclosure/sourceAccessPorts/SourceAuthorization") {}

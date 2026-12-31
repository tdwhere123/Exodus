import type {
  BotId,
  ProjectId,
  ObservationDeliveryId,
  ObservationRuleId,
  ObservationSubscriptionId,
  AutomationGrantId,
  EntityVersion,
  Revision,
} from "@exodus/contracts/protocol/identity";
import type { WorkflowRemoteReadPin } from "@exodus/contracts/workflow";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

export const WORKFLOW_ADMISSION_DENIED = { _tag: "permission_denied" } as const;

export class WorkflowMilestoneFactError extends Schema.TaggedError<
  WorkflowMilestoneFactError,
  { readonly brand: unique symbol }
>()("WorkflowMilestoneFactError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

export interface ReviewedRemoteScheduleAdmission {
  readonly pin: WorkflowRemoteReadPin;
  readonly deliveryId: ObservationDeliveryId;
  readonly ruleId: ObservationRuleId;
  readonly ruleVersion: EntityVersion;
  readonly subscriptionId: ObservationSubscriptionId;
  readonly grantId: AutomationGrantId;
  readonly grantRevision: Revision;
}

export class AuthorizedObservationWorkflow extends Context.Reference<
  | {
      readonly name: string;
      readonly version: number;
      readonly workflowPlanDigest?: string;
      /** Frozen target of the live claim, distinct from the user payload. */
      readonly assigned?: { readonly botId: BotId; readonly projectId: ProjectId | null };
      readonly key: string;
      readonly remoteReadAdmission?: ReviewedRemoteScheduleAdmission;
      readonly subscriptionId?: string;
      /** Time of the formal occurrence, never a model-supplied payload. */
      readonly scheduledAt?: string;
      readonly claimInTx: (
        runId: string,
      ) => Effect.Effect<void, SqlError | typeof WORKFLOW_ADMISSION_DENIED, SqlClient.SqlClient>;
    }
  | undefined
>("@exodus/server/observation/fact-sink/workflowAdmissionPort/AuthorizedObservationWorkflow", {
  defaultValue: () => undefined,
}) {}

export interface WorkflowStartPort {
  readonly start: (
    workflow: string,
    input: unknown,
    options: {
      readonly idempotencyKey: string;
      readonly version?: number;
    },
  ) => Effect.Effect<{ readonly runId: string }, Error>;
}

export interface WorkflowMilestoneFactRecord {
  readonly milestoneId: string;
  readonly eventType: string;
  readonly occurredAt: string;
  readonly workflowRunId: string;
  readonly workflow: string;
  readonly runTitle: string;
  readonly parentWorkflowRunId: string | null;
  readonly isSubagentChild: boolean;
  readonly payload: Schema.Json;
}

export class WorkflowMilestoneFactParticipant extends Context.Reference<
  | {
      readonly recordMilestoneInTx: (
        record: WorkflowMilestoneFactRecord,
      ) => Effect.Effect<void, SqlError | WorkflowMilestoneFactError, SqlClient.SqlClient>;
    }
  | undefined
>("@exodus/server/observation/fact-sink/workflowAdmissionPort/WorkflowMilestoneFactParticipant", {
  defaultValue: () => undefined,
}) {}

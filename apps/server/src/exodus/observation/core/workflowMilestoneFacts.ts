import { ObservationSubscriptionId } from "@exodus/contracts/exodus";
import { BUILTIN_OBSERVATION_SOURCE_KINDS, defineEnvironmentSource } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import {
  createSubscriptionInTx,
  readSubscriptionInTx,
  workflowMilestoneSubscriptionPrefix,
} from "../observationStore.ts";
import { recordObservationThroughSinkInTx } from "./observationCommit.ts";
import { WorkflowMilestoneFactError, WorkflowMilestoneFactParticipant } from "./workflowAdmissionPort.ts";

export const workflowSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: Schema.Struct({ workflow: Schema.String }),
  supportedCoverageModes: ["push_stream"],
  normalizeTarget: ({ workflow }) => workflow,
  normalizeFilter: () => "",
});

const recordMilestoneInTx: NonNullable<
  typeof WorkflowMilestoneFactParticipant.Service
>["recordMilestoneInTx"] = Effect.fn("WorkflowMilestoneFacts.record")(function* (record) {
  const sourceKind = workflowSourceDefinition.kind;
  const { workflow, milestoneId, occurredAt, payload, eventType } = record;
  const subscriptionId = ObservationSubscriptionId.make(
    `${workflowMilestoneSubscriptionPrefix}${workflow}`,
  );
  const authority = {
    sourceKind, targetKey: workflow, credentialScopeKey: "host-workflows",
    filterDigest: "workflow-milestones", ownerKind: "user_private", ownerId: "user",
    projectId: null, exclusiveBotId: null, schedule: null, nextDueAt: null, status: "active",
  } as const;
  const stored = yield* readSubscriptionInTx(subscriptionId);
  if (
    stored !== undefined &&
    Object.entries(authority).some(([key, value]) => stored[key as keyof typeof authority] !== value)
  ) {
    return yield* new WorkflowMilestoneFactError({
      message: "The workflow milestone subscription does not match its host authority",
    });
  }
  const subscription = stored ?? (yield* createSubscriptionInTx({
    ...authority, subscriptionId, createdAt: occurredAt, updatedAt: occurredAt,
  }));
  yield* recordObservationThroughSinkInTx({
    subscription, sourceKind, now: occurredAt, cursorValue: milestoneId,
    fact: {
      dedupeKey: milestoneId, occurredAt, receivedAt: occurredAt,
      summary: eventType, payload,
    },
    coverage: {
      coverageMode: "push_stream", coveredFromAt: occurredAt, coveredThroughAt: occurredAt,
      historyGap: null,
    },
  });
}, Effect.mapError((cause) => cause._tag === "WorkflowMilestoneFactError"
  ? cause
  : new WorkflowMilestoneFactError({ message: "Could not commit the workflow milestone fact", cause })));

export const layer = Layer.succeed(WorkflowMilestoneFactParticipant, { recordMilestoneInTx });

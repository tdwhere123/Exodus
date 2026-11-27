import { ObservationSubscriptionId } from "@exodus/contracts/exodus";
import { BUILTIN_OBSERVATION_SOURCE_KINDS, defineEnvironmentSource } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { createSubscriptionInTx, readSubscriptionInTx } from "../observationStore.ts";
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
  const subscriptionId = ObservationSubscriptionId.make(`workflow:${workflow}`);
  const subscription = (yield* readSubscriptionInTx(subscriptionId)) ??
    (yield* createSubscriptionInTx({
      subscriptionId, sourceKind, targetKey: workflow, credentialScopeKey: "host-workflows",
      filterDigest: "workflow-milestones", ownerKind: "user_private", ownerId: "user",
      projectId: null, exclusiveBotId: null, schedule: null, nextDueAt: null,
      status: "active", createdAt: occurredAt, updatedAt: occurredAt,
    }));
  if (subscription.status !== "active") return;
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
}, Effect.mapError((cause) => new WorkflowMilestoneFactError({
  message: "Could not commit the workflow milestone fact", cause,
})));

export const layer = Layer.succeed(WorkflowMilestoneFactParticipant, { recordMilestoneInTx });

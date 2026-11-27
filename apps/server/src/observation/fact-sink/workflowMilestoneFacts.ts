import { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { BUILTIN_OBSERVATION_SOURCE_KINDS, defineEnvironmentSource } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { canonicalObservationSourceKind } from "../subscription/sourceKindSupport.ts";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
  workflowMilestoneSubscriptionPrefix,
} from "../truth/observationStore.ts";
import { recordObservationThroughSinkInTx } from "./observationCommit.ts";
import { WorkflowMilestoneFactError, WorkflowMilestoneFactParticipant } from "./workflowAdmissionPort.ts";

type WorkflowSubscriptionAuthority = Pick<ObservationSubscription,
  "sourceKind" | "ownerKind" | "ownerId" | "projectId" | "targetKey" | "filterDigest" |
  "credentialScopeKey" | "exclusiveBotId"
>;

export function matchesWorkflowSubscriptionAuthority(
  stored: WorkflowSubscriptionAuthority,
  expected: WorkflowSubscriptionAuthority,
): boolean {
  return canonicalObservationSourceKind(stored.sourceKind) ===
      canonicalObservationSourceKind(expected.sourceKind) &&
    stored.ownerKind === expected.ownerKind && stored.ownerId === expected.ownerId &&
    stored.projectId === expected.projectId && stored.targetKey === expected.targetKey &&
    stored.filterDigest === expected.filterDigest &&
    stored.credentialScopeKey === expected.credentialScopeKey &&
    stored.exclusiveBotId === expected.exclusiveBotId;
}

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
    projectId: null, exclusiveBotId: null,
  } as const;
  const stored = yield* readSubscriptionInTx(subscriptionId);
  if (stored !== undefined && !matchesWorkflowSubscriptionAuthority(stored, authority)) {
    return yield* new WorkflowMilestoneFactError({
      message: "The workflow milestone subscription does not match its host authority",
    });
  }
  if (stored !== undefined && stored.status !== "active") return;
  const subscription = stored ?? (yield* createSubscriptionInTx({
    ...authority, subscriptionId, schedule: null, nextDueAt: null, status: "active",
    createdAt: occurredAt, updatedAt: occurredAt,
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

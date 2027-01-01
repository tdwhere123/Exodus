import * as Schema from "effect/Schema";
import { ExplicitPiModelSelection } from "../../execution/binding/execution.ts";
import { BotId, RequestId, Revision } from "../../protocol/identity/ids.ts";
import { EnvironmentId, ProjectId } from "../../protocol/identity/baseSchemas.ts";

const key = Schema.String.check(Schema.isPattern(/^[\p{L}][\p{L}\p{N}_-]{0,47}$/u));
export const WorkflowNode = Schema.Struct({
  id: key,
  position: Schema.optionalKey(
    Schema.Struct({
      x: Schema.Number.check(Schema.isBetween({ minimum: -10000, maximum: 10000 })),
      y: Schema.Number.check(Schema.isBetween({ minimum: -10000, maximum: 10000 })),
    }),
  ),
  kind: Schema.Literals(["read", "join", "condition", "decision", "wait", "worker", "output"]),
  parameter: Schema.String.check(Schema.isMaxLength(4000)),
  modelSelection: Schema.optionalKey(
    Schema.Struct({
      ...ExplicitPiModelSelection.fields,
      effort: Schema.NullOr(ExplicitPiModelSelection.fields.effort),
    }),
  ),
  inputs: Schema.Array(
    Schema.Struct({ from: key, when: Schema.Literals(["always", "yes", "no"]) }),
  ).check(Schema.isMaxLength(32)),
});
export type WorkflowNode = typeof WorkflowNode.Type;

/** A separately reviewed read-only project on an existing paired Host. */
export const WorkflowRemoteReadTarget = Schema.Struct({
  environmentId: EnvironmentId,
  remoteProjectId: ProjectId,
}).check(Schema.makeFilter((target) => target.environmentId !== "local" || "Choose a paired Host"));
export type WorkflowRemoteReadTarget = typeof WorkflowRemoteReadTarget.Type;

export const WorkflowRemoteReadApproval = Schema.Struct({
  target: WorkflowRemoteReadTarget,
  planDigest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export type WorkflowRemoteReadApproval = typeof WorkflowRemoteReadApproval.Type;

export const WorkflowRemoteReadSchedule = Schema.Struct({
  target: WorkflowRemoteReadTarget,
  maxCostUnitsPerHour: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThan(0)),
});
export type WorkflowRemoteReadSchedule = typeof WorkflowRemoteReadSchedule.Type;

export const WorkflowRemoteReadReview = Schema.Struct({
  ...WorkflowRemoteReadSchedule.fields,
  planDigest: WorkflowRemoteReadApproval.fields.planDigest,
});
export type WorkflowRemoteReadReview = typeof WorkflowRemoteReadReview.Type;

/** Frozen by an actual human decision, not by the draft or by a grant lookup on each wake. */
export const WorkflowRemoteReadPin = Schema.Struct({
  ...WorkflowRemoteReadReview.fields,
  botId: BotId,
  hostGrantRevision: Revision,
  peerLinkDigest: WorkflowRemoteReadApproval.fields.planDigest,
  approvedBySessionId: Schema.NonEmptyString,
  approvalRequestId: RequestId,
});
export type WorkflowRemoteReadPin = typeof WorkflowRemoteReadPin.Type;

export const WorkflowPlan = Schema.Struct({
  name: key,
  version: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 2147483647 })),
  botId: Schema.NullOr(BotId),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
  remoteReadTarget: Schema.optionalKey(WorkflowRemoteReadTarget),
  nodes: Schema.Array(WorkflowNode).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
}).check(
  Schema.makeFilter((plan) => {
    const seen = new Map<string, WorkflowNode>();
    for (const node of plan.nodes) {
      if (node.modelSelection !== undefined && node.kind !== "worker")
        return "Only a Worker step can select a model";
      if (node.id === "onEnd") return "Reserved step name";
      if (seen.has(node.id)) return "Duplicate step name";
      if (new Set(node.inputs.map((edge) => edge.from)).size !== node.inputs.length)
        return "Duplicate input";
      for (const edge of node.inputs) {
        const parent = seen.get(edge.from);
        if (!parent || parent.kind === "output") return "Connect only earlier, non-output steps";
        if (
          (parent.kind === "condition" || parent.kind === "decision") !==
          (edge.when !== "always")
        )
          return "Choose a branch for each decision";
      }
      if (node.kind === "wait" && !/^[1-9]\d{0,5}$/.test(node.parameter))
        return "Enter a positive wait in seconds";
      if ((node.kind === "worker" || node.kind === "decision") && !node.parameter.trim())
        return "A prompt is required";
      seen.set(node.id, node);
    }
    if (plan.nodes.some((n) => n.kind === "worker") !== (plan.botId !== null))
      return "Assign a Bot only for Worker steps";
    if (
      plan.remoteReadTarget !== undefined &&
      (plan.botId === null ||
        plan.projectId != null ||
        plan.nodes.some((node) => node.modelSelection !== undefined))
    ) {
      return "A remote read plan uses an assigned Bot, a separately reviewed remote project, and the receiver model";
    }
    if (plan.projectId != null && plan.botId === null)
      return "Assign a project only for Worker steps";
    return plan.nodes.some((n) => n.kind === "output") || "Add an output";
  }),
);
export type WorkflowPlan = typeof WorkflowPlan.Type;

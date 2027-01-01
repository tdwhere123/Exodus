import { selectBotById } from "@exodus/client-runtime/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { WorkflowPlan } from "@exodus/contracts/workflow";
import { T, useGT } from "gt-react";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useProjects } from "~/environments/entities";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { WorkflowGraph } from "../WorkflowGraph";
import type { AutomationDraftDetails } from "@exodus/contracts/automation";
import type {
  WorkflowPlanProposalRef,
  WorkflowPlanProposalReview,
  WorkflowRemoteReadReview,
} from "@exodus/contracts/workflow";

export function sameProposal(a: WorkflowPlanProposalRef, b: WorkflowPlanProposalRef) {
  return (
    a.viewId === b.viewId &&
    a.sourceVersion === b.sourceVersion &&
    a.proposalDigest === b.proposalDigest
  );
}

/** Only the exact human-visible plan and draft pair can produce a review. */
export function remoteScheduleReview(
  review: AutomationDraftDetails | null,
  workflow: WorkflowPlanProposalReview | null,
): WorkflowRemoteReadReview | undefined {
  if (!review || !("draft" in review) || review.draft.execution.kind !== "workflow" || !workflow)
    return undefined;
  const execution = review.draft.execution;
  const remote = execution.remoteRead;
  const target = workflow.plan.remoteReadTarget;
  if (
    !remote ||
    !target ||
    !sameProposal(workflow.ref, execution.proposal) ||
    workflow.decision === "rejected" ||
    workflow.plan.botId !== review.botId ||
    workflow.plan.projectId != null ||
    review.projectId !== null ||
    review.draft.trigger.kind !== "schedule" ||
    execution.readProjectFiles ||
    remote.target.environmentId !== target.environmentId ||
    remote.target.remoteProjectId !== target.remoteProjectId ||
    !Number.isFinite(remote.maxCostUnitsPerHour) ||
    remote.maxCostUnitsPerHour <= 0 ||
    !/^[a-f0-9]{64}$/.test(workflow.planDigest)
  )
    return undefined;
  return {
    target,
    maxCostUnitsPerHour: remote.maxCostUnitsPerHour,
    planDigest: workflow.planDigest,
  };
}

export function ResponsibleBot({
  environmentId,
  botId,
}: {
  environmentId: EnvironmentId;
  botId: BotId;
}) {
  const state = useExodusDomainProjection(environmentId, ["bots"]).state;
  return <span>{selectBotById(state, botId)?.name ?? botId}</span>;
}

export function PlanPreview({
  plan,
  environmentId,
}: {
  plan: WorkflowPlan;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const worker = plan.nodes.some((node) => node.kind === "worker");
  const remote = plan.remoteReadTarget;
  const modelFallback = remote ? gt("Paired Host model") : gt("Bot default model");
  const projects = useProjects();
  const remoteProject = projects.find(
    (item) =>
      !!remote &&
      item.environmentId === remote.environmentId &&
      item.id === remote.remoteProjectId &&
      item.isScratch !== true,
  );
  const project = projects.find(
    (item) =>
      item.environmentId === environmentId && item.id === plan.projectId && item.isScratch !== true,
  );
  return (
    <div data-slot="workflow-proposal-preview">
      <div data-slot="workflow-proposal-name">
        <strong>{plan.name}</strong>
        <span>v{plan.version}</span>
      </div>
      {worker && plan.botId && (
        <p>
          <T>Responsible Bot</T> ·{" "}
          <ResponsibleBot environmentId={environmentId} botId={plan.botId} />
        </p>
      )}
      {worker && !remote && (
        <p>
          <T>Project scope</T> · {project?.title ?? plan.projectId ?? gt("Personal workspace")}
        </p>
      )}
      {remote && (
        <dl data-slot="workflow-proposal-facts">
          <dt>
            <T>Paired Host</T>
          </dt>
          <dd>{remote.environmentId}</dd>
          <dt>
            <T>Read-only project</T>
          </dt>
          <dd>
            {remoteProject?.title
              ? `${remoteProject.title} · ${remote.remoteProjectId}`
              : remote.remoteProjectId}
          </dd>
        </dl>
      )}
      {worker && (
        <div data-slot="workflow-proposal-worker-models">
          {plan.nodes
            .filter((node) => node.kind === "worker")
            .map((node) => (
              <span key={node.id} data-slot="workflow-proposal-model">
                <strong>{node.id}</strong>
                {node.modelSelection && (
                  <ProviderMark
                    id={resolveProviderMarkId(node.modelSelection.model, "custom")}
                    size={14}
                    variant="model"
                  />
                )}
                {node.modelSelection?.model ?? modelFallback}
              </span>
            ))}
        </div>
      )}
      <WorkflowGraph nodes={plan.nodes} />
      <details open={remote ? true : undefined}>
        <summary>
          <T>Review step instructions</T>
        </summary>
        <ol data-slot="workflow-proposal-steps">
          {plan.nodes.map((node) => (
            <li key={node.id}>
              <strong>
                {node.id} <small>· {node.kind}</small>
              </strong>
              {node.parameter && <p>{node.parameter}</p>}
              {node.kind === "worker" && (
                <span data-slot="workflow-proposal-model">
                  {node.modelSelection && (
                    <ProviderMark
                      id={resolveProviderMarkId(node.modelSelection.model, "custom")}
                      size={14}
                      variant="model"
                    />
                  )}
                  {node.modelSelection?.model ?? modelFallback}
                  {node.modelSelection?.effort && <> · {node.modelSelection.effort}</>}
                </span>
              )}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

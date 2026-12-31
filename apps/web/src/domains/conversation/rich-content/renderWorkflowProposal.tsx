import type { RichAnyView } from "@exodus/client-runtime/content";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WorkflowPlanProposalRef } from "@exodus/contracts/workflow";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { WorkflowProposalCard } from "~/domains/environment/secondary/workflow/WorkflowProposalCard";

const decodeProposalRef = Schema.decodeUnknownOption(WorkflowPlanProposalRef);

export function renderWorkflowProposal(
  environmentId: EnvironmentId | null,
  row: TimelineWindowItem,
  view: RichAnyView | null,
) {
  if (environmentId === null || view === null || row.item.type !== "dynamic_tool") return null;
  const tool = resolveExodusMcpToolId(row.item.toolName);
  for (const [kind, marker, expectedTool] of [
    ["workflow", "workflowPlanProposal", "exodus_workflow_propose"],
    ["automation", "automationProposal", "exodus_automation_propose"],
  ] as const) {
    if (tool !== expectedTool || typeof view.state[marker + "RequestId"] !== "string") continue;
    const proposal = decodeProposalRef({
      viewId: view.viewId,
      sourceVersion: view.sourceVersion,
      proposalDigest: view.state[marker + "Digest"],
    });
    if (Option.isSome(proposal))
      return (
        <WorkflowProposalCard
          key={JSON.stringify([environmentId, kind, proposal.value])}
          environmentId={environmentId}
          kind={kind}
          proposal={proposal.value}
        />
      );
  }
  return null;
}

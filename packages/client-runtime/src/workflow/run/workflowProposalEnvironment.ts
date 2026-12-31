import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { WorkflowPlanProposalRef } from "@exodus/contracts/workflow";
import { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../../transport/rpc/runtime.ts";

export function createWorkflowProposalEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "singleFlight" as const,
    key: ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: WorkflowPlanProposalRef;
    }) => JSON.stringify([environmentId, input.viewId, input.sourceVersion, input.proposalDigest]),
  };
  return {
    workflowPlanProposal: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:workflows:plan-proposal",
      tag: WS_METHODS.workflowsGetPlanProposal,
      idleTtlMs: 0,
    }),
    confirmWorkflowPlan: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:confirm-plan",
      tag: WS_METHODS.workflowsConfirmPlan,
      scheduler,
      concurrency,
    }),
    rejectWorkflowPlan: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:workflows:reject-plan",
      tag: WS_METHODS.workflowsRejectPlan,
      scheduler,
      concurrency,
    }),
    automationDraft: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:server:automation:draft",
      tag: WS_METHODS.automationGetDraft,
      idleTtlMs: 0,
    }),
    confirmAutomationDraft: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:automation:confirm-draft",
      tag: WS_METHODS.automationConfirmDraft,
      scheduler,
      concurrency,
    }),
    rejectAutomationDraft: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:automation:reject-draft",
      tag: WS_METHODS.automationRejectDraft,
      scheduler,
      concurrency,
    }),
  };
}

import {
  WORKSPACE_COLLAB_METHODS,
  type DraftTaskReviewReadInput,
} from "@exodus/contracts/workspace";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { requestGuarded, subscribe } from "../../transport/rpc/client.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../../transport/rpc/runtime.ts";

export function createWorkspaceCollaborationCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    writerLeases: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:workspace:writer-leases",
      tag: WORKSPACE_COLLAB_METHODS.subscribeWriterLeases,
      idleTtlMs: 0,
    }),
    draftProposals: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:workspace:draft-proposals",
      tag: WORKSPACE_COLLAB_METHODS.subscribeDraftProposals,
      idleTtlMs: 0,
    }),
    taskReview: createEnvironmentQueryAtomFamily(runtime, {
      label: "environment-data:workspace:task-review",
      execute: (input: DraftTaskReviewReadInput) =>
        requestGuarded(WORKSPACE_COLLAB_METHODS.readDraftTaskReview, input),
      idleTtlMs: 0,
      staleTimeMs: 0,
    }),
    deviceControl: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:device:control",
      tag: WORKSPACE_COLLAB_METHODS.subscribeDeviceControl,
      idleTtlMs: 0,
    }),
    interruptTakeover: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:interrupt-takeover",
      tag: WORKSPACE_COLLAB_METHODS.interruptTakeover,
    }),
    submitDraftProposal: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:submit-draft",
      tag: WORKSPACE_COLLAB_METHODS.submitDraftProposal,
    }),
    decideDraftTaskReview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:decide-task-review",
      tag: WORKSPACE_COLLAB_METHODS.decideDraftTaskReview,
    }),
    reviewDraftProposal: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:review-draft",
      tag: WORKSPACE_COLLAB_METHODS.reviewDraftProposal,
    }),
    readSpaceLayout: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:read-space-layout",
      tag: WORKSPACE_COLLAB_METHODS.readSpaceLayout,
    }),
    putSpaceLayout: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:put-space-layout",
      tag: WORKSPACE_COLLAB_METHODS.putSpaceLayout,
    }),
    takeDeviceControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:device:take-control",
      tag: WORKSPACE_COLLAB_METHODS.takeDeviceControl,
    }),
    releaseDeviceControl: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:device:release-control",
      tag: WORKSPACE_COLLAB_METHODS.releaseDeviceControl,
    }),
  };
}

export const subscribeWriterLeases = () =>
  subscribe(WORKSPACE_COLLAB_METHODS.subscribeWriterLeases, {});

export const subscribeDraftProposals = () =>
  subscribe(WORKSPACE_COLLAB_METHODS.subscribeDraftProposals, {});

export const subscribeSpaceLayout = () =>
  subscribe(WORKSPACE_COLLAB_METHODS.subscribeSpaceLayout, {});

export const subscribeDeviceControl = () =>
  subscribe(WORKSPACE_COLLAB_METHODS.subscribeDeviceControl, {});

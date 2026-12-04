import { WORKSPACE_COLLAB_METHODS } from "@exodus/contracts/protocol/rpc";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { subscribe } from "../../transport/rpc/client.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

export function createWorkspaceCollaborationCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    interruptTakeover: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:interrupt-takeover",
      tag: WORKSPACE_COLLAB_METHODS.interruptTakeover,
    }),
    submitDraftProposal: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:workspace:submit-draft",
      tag: WORKSPACE_COLLAB_METHODS.submitDraftProposal,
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

export const subscribeSpaceLayout = () => subscribe(WORKSPACE_COLLAB_METHODS.subscribeSpaceLayout, {});

export const subscribeDeviceControl = () =>
  subscribe(WORKSPACE_COLLAB_METHODS.subscribeDeviceControl, {});

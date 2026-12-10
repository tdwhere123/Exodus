import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcSubscriptionAtomFamily } from "@exodus/client-runtime/transport/rpc";
import {
  createPreviewEnvironmentAtoms,
  createWorkspaceCollaborationCommands,
} from "@exodus/client-runtime/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { WORKSPACE_COLLAB_METHODS } from "@exodus/contracts/protocol/rpc";
import type {
  DeviceControlSnapshot,
  DraftProposalSnapshot,
  WriterLeaseSnapshot,
} from "@exodus/contracts/workspace";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "~/connection/runtime";

export const previewEnvironment = createPreviewEnvironmentAtoms(connectionAtomRuntime);

const idleSnapshot = Atom.make(AsyncResult.initial<never, never>(false)).pipe(
  Atom.withLabel("web-workspace-collaboration:idle"),
);

export const workspaceCollaboration = {
  ...createWorkspaceCollaborationCommands(connectionAtomRuntime),
  writerLeases: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:workspace:writer-leases",
    tag: WORKSPACE_COLLAB_METHODS.subscribeWriterLeases,
    idleTtlMs: 0,
  }),
  draftProposals: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:workspace:draft-proposals",
    tag: WORKSPACE_COLLAB_METHODS.subscribeDraftProposals,
    idleTtlMs: 0,
  }),
  deviceControl: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:device:control",
    tag: WORKSPACE_COLLAB_METHODS.subscribeDeviceControl,
    idleTtlMs: 0,
  }),
};

function succeeded<A>(value: unknown): A | null {
  if (typeof value !== "object" || value === null || !("_tag" in value)) return null;
  if (value._tag !== "Success" || !("value" in value)) return null;
  return value.value as A;
}

function useSnapshot<A>(
  environmentId: EnvironmentId | null,
  atom: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: Record<string, never>;
  }) => Atom.Atom<unknown>,
): A | null {
  const result = useAtomValue(
    environmentId === null ? idleSnapshot : atom({ environmentId, input: {} }),
  );
  return succeeded<A>(result);
}

/** Unknown and failed subscriptions stay null. An empty success snapshot is a real value. */
export function useWriterLeaseSnapshot(
  environmentId: EnvironmentId | null,
): WriterLeaseSnapshot | null {
  return useSnapshot<WriterLeaseSnapshot>(environmentId, workspaceCollaboration.writerLeases);
}

export function useDraftProposalSnapshot(
  environmentId: EnvironmentId | null,
): DraftProposalSnapshot | null {
  return useSnapshot<DraftProposalSnapshot>(environmentId, workspaceCollaboration.draftProposals);
}

export function useDeviceControlSnapshot(
  environmentId: EnvironmentId | null,
): DeviceControlSnapshot | null {
  return useSnapshot<DeviceControlSnapshot>(environmentId, workspaceCollaboration.deviceControl);
}

import { useAtomValue } from "@effect/atom-react";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import {
  createPreviewEnvironmentAtoms,
  createWorkspaceCollaborationCommands,
} from "@exodus/client-runtime/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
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

export const workspaceCollaboration = createWorkspaceCollaborationCommands(connectionAtomRuntime);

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

/** Observe publications, never the proposal contents. Even equal snapshots can
 * announce a task receipt change; the task card re-reads its own exact reference. */
export function useDraftProposalPublication(environmentId: EnvironmentId | null) {
  const result = useAtomValue(
    environmentId === null
      ? idleSnapshot
      : workspaceCollaboration.draftProposals({ environmentId, input: {} }),
  );
  return result._tag === "Success" ? result : null;
}

/** A selected immutable proposal is loaded from the exact Host, not recent history. */
export function useTaskDraftReview(
  environmentId: EnvironmentId | null,
  reviewId: string | null,
  scopeKey?: string,
) {
  return useEnvironmentQuery(
    environmentId === null || reviewId === null
      ? null
      : workspaceCollaboration.taskReview({ environmentId, input: { reviewId } }, scopeKey),
  );
}

export function useDeviceControlSnapshot(
  environmentId: EnvironmentId | null,
): DeviceControlSnapshot | null {
  return useSnapshot<DeviceControlSnapshot>(environmentId, workspaceCollaboration.deviceControl);
}

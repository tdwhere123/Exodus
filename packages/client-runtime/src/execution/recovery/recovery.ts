import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import type {
  DomainProjectionSnapshot,
  DomainProjectionStreamItem,
} from "@exodus/contracts/protocol/projection";
import {
  applyDomainProjectionStreamItem,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "../../protocol/projection/projectionReducer.ts";

export const createRecoverySyncState = () => emptyDomainProjectionState;

export function applySnapshotReset(snapshot: DomainProjectionSnapshot): DomainProjectionState {
  return applyDomainProjectionStreamItem(createRecoverySyncState(), {
    kind: "snapshot",
    page: 0,
    last: true,
    snapshot,
  });
}

export function applyStreamDeltaAfterSnapshot(
  state: DomainProjectionState,
  delta: Extract<DomainProjectionStreamItem, { kind: "delta" }>,
): DomainProjectionState {
  return state.cursor === null ? state : applyDomainProjectionStreamItem(state, delta);
}

export function isRuntimeRequestExpiredAfterRestart(request: OrchestrationV2RuntimeRequest) {
  return request.status === "expired";
}

export function selectExpiredApprovals(requests: ReadonlyArray<OrchestrationV2RuntimeRequest>) {
  return requests.filter(
    (request) =>
      request.kind !== "dynamic_tool_call" &&
      request.kind !== "user_input" &&
      request.kind !== "auth_refresh" &&
      isRuntimeRequestExpiredAfterRestart(request),
  );
}

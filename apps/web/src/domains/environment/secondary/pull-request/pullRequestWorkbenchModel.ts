import type {
  PullRequestAction,
  PullRequestDetail,
  PullRequestMergeMethod,
  PullRequestRef,
} from "@exodus/contracts/workspace";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { AsyncResult } from "effect/reactivity";

export interface PullRequestWorkbenchContext {
  readonly target: { readonly environmentId: EnvironmentId; readonly input: PullRequestRef };
  readonly detail: PullRequestDetail;
  readonly canWrite: boolean;
  readonly disabled: boolean;
  readonly mutate: (
    send: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
  ) => Promise<boolean>;
}

export function pullRequestMergeMethods(
  detail: PullRequestDetail,
): ReadonlyArray<PullRequestMergeMethod> {
  return detail.capabilities.mergeMethods.filter(
    (method) => detail.mergeCapabilities[method] === true,
  );
}

export function availablePullRequestActions(
  detail: PullRequestDetail,
): ReadonlyArray<PullRequestAction> {
  const open = detail.state === "open";
  return detail.capabilities.actions.filter((action) => {
    if (!detail.viewerPermissions.actions.includes(action)) return false;
    switch (action) {
      case "close":
        return open;
      case "reopen":
        return detail.state === "closed";
      case "draft":
        return open && !detail.isDraft;
      case "ready":
        return open && detail.isDraft;
      case "merge":
        return (
          open &&
          !detail.isDraft &&
          detail.mergeability !== "conflicting" &&
          detail.headSha !== undefined &&
          pullRequestMergeMethods(detail).length > 0
        );
      case "enable-auto-merge":
        return (
          open &&
          !detail.isDraft &&
          detail.autoMergeEnabled === false &&
          pullRequestMergeMethods(detail).length > 0
        );
      case "disable-auto-merge":
        return open && detail.autoMergeEnabled === true;
      case "update-branch":
        return (
          open &&
          (detail.baseComparison === "behind" || (detail.behindBy ?? 0) > 0) &&
          detail.viewerPermissions.updateMethods?.some((method) =>
            detail.capabilities.updateMethods?.includes(method),
          ) === true
        );
      case "approve-workflows":
        return open && (detail.workflowApprovalsRequired ?? 0) > 0;
      case "revert":
        return detail.state === "merged";
      case "delete-branch":
        return !open && detail.capabilities.deleteBranch === true;
    }
  });
}

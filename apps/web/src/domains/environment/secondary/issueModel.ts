import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { IssueResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { IssueDetail } from "@exodus/contracts/workspace";

import type { EnvironmentQueryView } from "~/rpc/environmentQuery";

export type IssueViewStatus =
  | "loading"
  | "ready"
  | "not_found"
  | "unauthorized"
  | "offline"
  | "error";

export function issueTargetKey(
  environmentId: EnvironmentId | null,
  resource: IssueResourceRef,
): string {
  return [
    environmentId ?? "none",
    resource.projectId,
    resource.tracker,
    resource.host?.toLowerCase() ?? "",
    resource.scope.toLowerCase(),
    resource.key,
  ].join("\u0000");
}

function classifyIssueError(
  failure: unknown,
  errorMessage: string | null,
  isOnline = true,
): "not_found" | "unauthorized" | "offline" | "error" {
  if (!isOnline) return "offline";

  const tagged =
    failure !== null && typeof failure === "object"
      ? (failure as { readonly _tag?: unknown; readonly reason?: unknown })
      : null;

  if (tagged?._tag === "IssueOperationError" && tagged.reason === "not-found") {
    return "not_found";
  }
  if (tagged?._tag === "IssueUnavailableError" && tagged.reason === "unauthenticated") {
    return "unauthorized";
  }

  const text = (
    errorMessage ??
    (failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "")
  ).toLowerCase();

  if (/\b404\b|not[\s_-]?found|could not resolve to an issue/u.test(text)) {
    return "not_found";
  }
  if (
    /\b401\b|\b403\b|unauthoriz|unauthenticat|forbidden|no working credentials|authentication required|bad credentials|permission denied/u.test(
      text,
    )
  ) {
    return "unauthorized";
  }
  if (
    /offline|not connected|connection (?:is )?not ready|econnrefused|enotfound|network error|failed to fetch|fetch failed|disconnected/u.test(
      text,
    )
  ) {
    return "offline";
  }
  return "error";
}

function resolveCurrentIssueDetail(
  query: EnvironmentQueryView<IssueDetail, unknown>,
  resource: IssueResourceRef,
): IssueDetail | null {
  const detail = query.data;
  if (query.error !== null || query.failure !== null || detail === null) return null;
  return detail.projectId === resource.projectId &&
    (resource.host === undefined || detail.host.toLowerCase() === resource.host.toLowerCase()) &&
    detail.key === resource.key &&
    detail.scope.toLowerCase() === resource.scope.toLowerCase() &&
    detail.tracker === resource.tracker
    ? detail
    : null;
}

export function resolveIssueDetailStatus(input: {
  readonly environmentId: EnvironmentId | null;
  readonly resource: IssueResourceRef;
  readonly detailQuery: EnvironmentQueryView<IssueDetail, unknown>;
  readonly isOnline?: boolean | undefined;
}): {
  readonly status: IssueViewStatus;
  readonly detail: IssueDetail | null;
  readonly errorMessage: string | null;
} {
  const { environmentId, resource, detailQuery } = input;
  const isOnline = input.isOnline ?? true;

  if (environmentId === null) {
    return { status: "offline", detail: null, errorMessage: null };
  }

  const detail = resolveCurrentIssueDetail(detailQuery, resource);
  if (detail !== null) {
    return { status: "ready", detail, errorMessage: null };
  }

  if (!isOnline || detailQuery.error !== null || detailQuery.failure !== null) {
    return {
      status: classifyIssueError(detailQuery.failure, detailQuery.error, isOnline),
      detail: null,
      errorMessage: detailQuery.error,
    };
  }

  return { status: "loading", detail: null, errorMessage: null };
}

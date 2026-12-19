import { resolvePullRequestDetailChecks } from "@exodus/client-runtime/workspace/source-control/pull-request/checks";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PrResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type {
  PullRequestCheck,
  PullRequestChecks,
  PullRequestDetail,
  PullRequestDiffResult,
  PullRequestState,
} from "@exodus/contracts/workspace";
import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";

import type { DiffSurfaceFileStatus } from "~/domains/git/diff-surface/diffSurfaceTypes";
import type { EnvironmentQueryView } from "~/rpc/environmentQuery";

export type PullRequestWorkbenchStatus =
  | "loading"
  | "ready"
  | "partial"
  | "not_found"
  | "unauthorized"
  | "offline"
  | "error";

export type PullRequestChangedFileStatus = Exclude<DiffSurfaceFileStatus, "untracked">;

export interface PullRequestWorkbenchChangedFile {
  readonly path: string;
  readonly oldPath?: string | undefined;
  readonly status: PullRequestChangedFileStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly revision?: string | undefined;
}

export interface PullRequestWorkbenchDetail {
  readonly provider?: string | undefined;
  readonly title: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly author: string | null;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly body: string;
  readonly url: string;
  readonly updatedAt: string;
  readonly workspaceRoot?: string | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFilesCount: number;
  readonly changedFiles: ReadonlyArray<PullRequestWorkbenchChangedFile>;
  readonly linkedIssueKeys?: ReadonlyArray<string> | undefined;
}

const LINKED_ISSUE_REF_PATTERN =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|see)\s+#(\d+)\b/giu;

/** Extracts referenced issue numbers from a pull request description for quick cross-navigation. */
export function extractReferencedIssueKeys(body: string): ReadonlyArray<string> {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(LINKED_ISSUE_REF_PATTERN)) {
    const num = match[1];
    if (num && !seen.has(num)) {
      seen.add(num);
      keys.push(num);
    }
  }
  return keys;
}

export type PullRequestCheckTone = "passed" | "failed" | "pending" | "neutral";

export interface PullRequestWorkbenchCheckItem {
  readonly id: string;
  readonly name: string;
  readonly status: PullRequestCheck["status"];
  readonly tone: PullRequestCheckTone;
  readonly description: string | null;
  readonly url: string | null;
  readonly required: boolean;
}

export interface PullRequestWorkbenchChecksSummary {
  readonly status: "passing" | "failing" | "pending" | "neutral";
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  readonly items: ReadonlyArray<PullRequestWorkbenchCheckItem>;
}

export interface PullRequestWorkbenchModel {
  readonly status: PullRequestWorkbenchStatus;
  readonly detail: PullRequestWorkbenchDetail | null;
  readonly checks: PullRequestWorkbenchChecksSummary | null;
  readonly partialIssues: ReadonlyArray<"checks" | "files" | "files_truncated">;
  readonly errorMessage: string | null;
  readonly isRefreshing: boolean;
}

export function pullRequestTargetKey(
  environmentId: EnvironmentId | null,
  resource: PrResourceRef,
): string {
  return [
    environmentId ?? "none",
    resource.projectId,
    resource.host?.toLowerCase() ?? "",
    resource.repository.toLowerCase(),
    String(resource.number),
  ].join("\u0000");
}

export function classifyPullRequestError(
  failure: unknown,
  errorMessage: string | null,
  isOnline = true,
): "not_found" | "unauthorized" | "offline" | "error" {
  if (!isOnline) {
    return "offline";
  }

  const tagged =
    failure !== null && typeof failure === "object"
      ? (failure as { readonly _tag?: unknown; readonly reason?: unknown })
      : null;

  if (tagged?._tag === "PullRequestOperationError" && tagged.reason === "not-found") {
    return "not_found";
  }
  if (tagged?._tag === "PullRequestUnavailableError") {
    if (tagged.reason === "cli-unauthenticated") {
      return "unauthorized";
    }
    if (tagged.reason === "repository-without-project") {
      return "not_found";
    }
  }
  if (tagged?._tag === "EnvironmentHttpConnectionNotReadyError") {
    return "offline";
  }

  const text = (
    errorMessage ??
    (failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "")
  ).toLowerCase();

  if (/\b404\b|not[\s_-]?found|no pull request|could not resolve to a pullrequest/u.test(text)) {
    return "not_found";
  }
  if (
    /\b401\b|\b403\b|unauthoriz|unauthenticat|forbidden|no working credentials|authentication required|bad credentials|permission denied|login required/u.test(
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

function mapFileDiffStatus(fileDiff: FileDiffMetadata): PullRequestChangedFileStatus {
  if (fileDiff.type === "new") return "added";
  if (fileDiff.type === "deleted") return "deleted";
  if (fileDiff.type === "rename-pure" || fileDiff.type === "rename-changed") return "renamed";
  return "modified";
}

function countDiffLines(fileDiff: FileDiffMetadata): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of fileDiff.hunks) {
    additions += hunk.additionLines;
    deletions += hunk.deletionLines;
  }
  return { additions, deletions };
}

export function mapPullRequestDiffFiles(
  diffResult: PullRequestDiffResult | null,
  cacheKeyPrefix: string,
): ReadonlyArray<PullRequestWorkbenchChangedFile> {
  if (!diffResult) return [];
  const files: PullRequestWorkbenchChangedFile[] = [];
  const seen = new Set<string>();

  if (diffResult.patch.trim().length > 0) {
    const parsed = parsePatchFiles(diffResult.patch, { cacheKeyPrefix }).flatMap(
      (entry) => entry.files,
    );
    for (const fileDiff of parsed) {
      if (seen.has(fileDiff.name)) continue;
      seen.add(fileDiff.name);
      const counts = countDiffLines(fileDiff);
      files.push({
        path: fileDiff.name,
        ...(fileDiff.prevName && fileDiff.prevName !== fileDiff.name
          ? { oldPath: fileDiff.prevName }
          : {}),
        status: mapFileDiffStatus(fileDiff),
        ...(fileDiff.newObjectId === undefined ? {} : { revision: fileDiff.newObjectId }),
        additions: counts.additions,
        deletions: counts.deletions,
      });
    }
  }

  for (const omitted of diffResult.omittedFileStats ?? []) {
    if (seen.has(omitted.path)) continue;
    seen.add(omitted.path);
    files.push({
      path: omitted.path,
      status: "modified",
      additions: Math.max(0, Math.trunc(omitted.additions)),
      deletions: Math.max(0, Math.trunc(omitted.deletions)),
    });
  }

  return files;
}

function mapCheckTone(status: PullRequestCheck["status"]): PullRequestCheckTone {
  switch (status) {
    case "success":
      return "passed";
    case "failure":
    case "cancelled":
      return "failed";
    case "pending":
    case "action-required":
      return "pending";
    case "skipped":
    case "neutral":
      return "neutral";
  }
}

export function summarizePullRequestChecks(
  checks: ReadonlyArray<PullRequestCheck>,
): PullRequestWorkbenchChecksSummary {
  const realChecks = checks.filter((check) => check.placeholder !== true);
  let passed = 0;
  let failed = 0;
  let pending = 0;

  const seenCheckIds = new Map<string, number>();
  const items: PullRequestWorkbenchCheckItem[] = realChecks.map((check) => {
    const tone = mapCheckTone(check.status);
    if (tone === "passed") passed += 1;
    else if (tone === "failed") failed += 1;
    else if (tone === "pending") pending += 1;
    const baseKey = `${check.name}:${check.url ?? ""}:${check.status}`;
    const occurrence = seenCheckIds.get(baseKey) ?? 0;
    seenCheckIds.set(baseKey, occurrence + 1);
    return {
      id: occurrence === 0 ? baseKey : `${baseKey}#${occurrence}`,
      name: check.name,
      status: check.status,
      tone,
      description: check.description,
      url: check.url,
      required: check.required === true,
    };
  });

  const status: PullRequestWorkbenchChecksSummary["status"] =
    failed > 0 ? "failing" : pending > 0 ? "pending" : passed > 0 ? "passing" : "neutral";

  return {
    status,
    total: items.length,
    passed,
    failed,
    pending,
    items,
  };
}

export function resolveCurrentPullRequestDetail(
  query: EnvironmentQueryView<PullRequestDetail, unknown>,
  resource: PrResourceRef,
): PullRequestDetail | null {
  const detail = query.data;
  if (query.error !== null || query.failure !== null || detail === null) return null;
  return detail.projectId === resource.projectId &&
    detail.number === resource.number &&
    detail.repository.toLowerCase() === resource.repository.toLowerCase()
    ? detail
    : null;
}

export function resolvePullRequestDetailModel(input: {
  readonly environmentId: EnvironmentId | null;
  readonly resource: PrResourceRef;
  readonly detailQuery: EnvironmentQueryView<PullRequestDetail, unknown>;
  readonly checksQuery: EnvironmentQueryView<PullRequestChecks | null, unknown>;
  readonly diffQuery: EnvironmentQueryView<PullRequestDiffResult, unknown>;
  readonly isOnline?: boolean | undefined;
}): PullRequestWorkbenchModel {
  const { environmentId, resource, detailQuery, checksQuery, diffQuery } = input;
  const isOnline = input.isOnline ?? true;

  if (environmentId === null) {
    return {
      status: "offline",
      detail: null,
      checks: null,
      partialIssues: [],
      errorMessage: null,
      isRefreshing: false,
    };
  }

  const rawDetail = resolveCurrentPullRequestDetail(detailQuery, resource);

  if (rawDetail === null) {
    if (!isOnline || detailQuery.error !== null || detailQuery.failure !== null) {
      return {
        status: classifyPullRequestError(detailQuery.failure, detailQuery.error, isOnline),
        detail: null,
        checks: null,
        partialIssues: [],
        errorMessage: detailQuery.error,
        isRefreshing: detailQuery.isPending,
      };
    }

    return {
      status: "loading",
      detail: null,
      checks: null,
      partialIssues: [],
      errorMessage: null,
      isRefreshing: detailQuery.isPending,
    };
  }

  const mergedDetail =
    resolvePullRequestDetailChecks(
      rawDetail,
      checksQuery.data,
      checksQuery.dataUpdatedAt >= detailQuery.dataUpdatedAt,
    ) ?? rawDetail;

  const targetKey = pullRequestTargetKey(environmentId, resource);
  const changedFiles = mapPullRequestDiffFiles(
    diffQuery.data,
    `pr:${targetKey}:${mergedDetail.headSha ?? mergedDetail.updatedAt}`,
  );
  const checks = summarizePullRequestChecks(mergedDetail.checks);

  const partialIssues: Array<"checks" | "files" | "files_truncated"> = [];
  if (checksQuery.error !== null) {
    partialIssues.push("checks");
  }
  if (diffQuery.error !== null) {
    partialIssues.push("files");
  } else if (diffQuery.data && (diffQuery.data.truncated || diffQuery.data.nextCursor !== null)) {
    partialIssues.push("files_truncated");
  }

  const linkedIssueKeys = extractReferencedIssueKeys(mergedDetail.body);
  const detail: PullRequestWorkbenchDetail = {
    provider: mergedDetail.provider,
    title: mergedDetail.title,
    state: mergedDetail.state,
    isDraft: mergedDetail.isDraft,
    author: mergedDetail.author?.name ?? mergedDetail.author?.login ?? null,
    baseBranch: mergedDetail.baseBranch,
    headBranch: mergedDetail.headBranch,
    body: mergedDetail.body,
    url: mergedDetail.url,
    updatedAt: mergedDetail.updatedAt,
    workspaceRoot: mergedDetail.workspaceRoot,
    additions: mergedDetail.additions,
    deletions: mergedDetail.deletions,
    changedFilesCount: mergedDetail.changedFiles,
    changedFiles,
    ...(linkedIssueKeys.length > 0 ? { linkedIssueKeys } : {}),
  };

  const isRefreshing = detailQuery.isPending || checksQuery.isPending || diffQuery.isPending;

  return {
    status: partialIssues.length > 0 ? "partial" : "ready",
    detail,
    checks,
    partialIssues,
    errorMessage: checksQuery.error ?? diffQuery.error,
    isRefreshing,
  };
}

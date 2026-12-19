import { visibleThreadPullRequests } from "@exodus/shared/threadPullRequests";
import { type OrchestrationV2ThreadShell } from "@exodus/contracts/execution";
import { type ServerSettings as ContractServerSettings } from "@exodus/contracts/host";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import { backgroundWorkHoldsCompletion } from "@exodus/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

import { makeNoPullRequestRechecks } from "../../../workspace/source-control/pull-request/sync/noPullRequestRechecks.ts";
import {
  QUIET_AFTER_MS,
  QUIET_SYNC_INTERVAL_MS,
} from "../../../workspace/source-control/pull-request/sync/pullRequestSyncHelpers.ts";
import { autoSettlementConfigured } from "../policy/settlementSettings.ts";
import type * as ProjectionStore from "../projection/ProjectionStore.ts";
import type * as GitManager from "../../../workspace/source-control/git/workflows/GitManager.ts";
import { sourceControlDefinitions } from "../../../workspace/source-control/forge/sourceControlDefinitions.ts";
import { threadPullRequestKeyOf } from "../../../workspace/source-control/forge/threadPullRequests.ts";

export interface SettlementPullRequest {
  readonly state: "open" | "closed" | "merged";
  readonly closedAt?: string | null;
  readonly mergedAt?: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1_000;
const QUEUED_TURN_START_GRACE_MS = 2 * 60 * 1_000;
export const ACTIVE_SETTLEMENT_RETRY_MS = 60 * 1_000;

export function toMillis(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function latestMillis(values: ReadonlyArray<number | null>): number | null {
  let latest: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    if (latest === null || value > latest) latest = value;
  }
  return latest;
}

export function threadActivityAtMs(thread: ProjectionStore.ProjectionSettlementCandidate): number {
  return (
    latestMillis([
      toMillis(thread.latestUserMessageAt),
      toMillis(thread.latestRunRequestedAt),
      toMillis(thread.latestRunStartedAt),
      toMillis(thread.latestRunCompletedAt),
    ]) ?? DateTime.toEpochMillis(thread.createdAt)
  );
}

export function pullRequestMatchesProject(
  pullRequest: GitManager.GitBranchPullRequest,
  project: {
    readonly repositoryIdentity?: { readonly canonicalKey: string } | null | undefined;
  },
): boolean {
  return (
    pullRequest.repositoryKey !== null &&
    project.repositoryIdentity != null &&
    sourceControlDefinitions.canonicalRepositoryKey(pullRequest.repositoryKey) ===
      sourceControlDefinitions.canonicalRepositoryKey(project.repositoryIdentity.canonicalKey)
  );
}

export function branchPullRequestKey(pullRequest: GitManager.GitBranchPullRequest): string | null {
  const parsed = sourceControlDefinitions.parseChangeRequestUrl(pullRequest.url)?.link;
  if (parsed !== undefined && parsed.number === pullRequest.number) {
    return threadPullRequestKeyOf(parsed);
  }
  const separator = pullRequest.repositoryKey?.indexOf("/") ?? -1;
  if (pullRequest.repositoryKey == null || separator <= 0) return null;
  return threadPullRequestKeyOf({
    host: pullRequest.repositoryKey.slice(0, separator),
    repository: pullRequest.repositoryKey.slice(separator + 1),
    number: pullRequest.number,
  });
}

type SettlementPullRequestLink = NonNullable<
  ProjectionStore.ProjectionSettlementCandidate["pullRequests"]
>[number];

function linkTerminalAtMs(link: SettlementPullRequestLink): number {
  const snapshot = link.snapshot;
  const value = snapshot?.state === "merged" ? snapshot.mergedAt : snapshot?.closedAt;
  const timestamp = Date.parse(value ?? "");
  return Number.isNaN(timestamp) ? Number.NEGATIVE_INFINITY : timestamp;
}

function settlementPullRequestLinks(
  links: ReadonlyArray<SettlementPullRequestLink>,
): ReadonlyArray<SettlementPullRequestLink> {
  return visibleThreadPullRequests(links).filter((link) => {
    if (link.snapshot === null || link.snapshot.state === "open") return true;
    const linkedAtMs = Date.parse(link.linkedAt);
    return Number.isNaN(linkedAtMs) || linkTerminalAtMs(link) >= linkedAtMs;
  });
}

export function quietPullRequestReadKey(reference: {
  readonly projectId: string;
  readonly repository: string;
  readonly number: number;
}): string {
  return `${reference.projectId}\0${reference.repository.toLowerCase()}\0${reference.number}`;
}

export function threadHasQueuedTurnStart(
  thread: Pick<
    OrchestrationV2ThreadShell,
    | "latestUserMessageAt"
    | "latestRunRequestedAt"
    | "latestRunStartedAt"
    | "latestRunCompletedAt"
    | "latestRunId"
    | "status"
  >,
  nowMs: number,
): boolean {
  const messageAtMs = toMillis(thread.latestUserMessageAt);
  if (messageAtMs === null || thread.status === "failed") return false;
  const age = nowMs - messageAtMs;
  if (Number.isNaN(age) || Math.abs(age) > QUEUED_TURN_START_GRACE_MS) return false;
  if (thread.latestRunId === null) return true;
  return [
    toMillis(thread.latestRunRequestedAt),
    toMillis(thread.latestRunStartedAt),
    toMillis(thread.latestRunCompletedAt),
  ].every((value) => value === null || value < messageAtMs);
}

function pullRequestSettles(
  thread: Pick<
    ProjectionStore.ProjectionSettlementCandidate,
    "createdAt" | "latestUserAuthoredMessageAt"
  >,
  pullRequest: SettlementPullRequest,
  autoSettleOnMerge: boolean,
): boolean {
  if (pullRequest.state !== "closed" && (pullRequest.state !== "merged" || !autoSettleOnMerge)) {
    return false;
  }
  const terminalAt = pullRequest.state === "merged" ? pullRequest.mergedAt : pullRequest.closedAt;
  if (terminalAt == null) return false;
  const userAnchorMs = latestMillis([
    toMillis(thread.createdAt),
    toMillis(thread.latestUserAuthoredMessageAt),
  ]);
  if (userAnchorMs === null) return false;
  const pullRequestAtMs = Date.parse(terminalAt);
  if (Number.isNaN(pullRequestAtMs)) return false;
  return pullRequestAtMs >= userAnchorMs;
}

export function isSnoozed(
  thread: Pick<
    ProjectionStore.ProjectionSettlementCandidate,
    "snoozedUntil" | "snoozedAt" | "latestRunCompletedAt" | "status" | "pendingRuntimeRequest"
  >,
  nowMs: number,
): boolean {
  const snoozedUntilMs = toMillis(thread.snoozedUntil);
  if (snoozedUntilMs === null || snoozedUntilMs <= nowMs) return false;
  const snoozedAtMs = toMillis(thread.snoozedAt);
  if (
    thread.pendingRuntimeRequest !== null &&
    (thread.pendingRuntimeRequest.kind !== "user_input" ||
      snoozedAtMs === null ||
      DateTime.toEpochMillis(thread.pendingRuntimeRequest.createdAt) > snoozedAtMs)
  ) {
    return false;
  }
  const completedAtMs = toMillis(thread.latestRunCompletedAt);
  const wokeOnError =
    thread.status === "failed" &&
    (snoozedAtMs === null || (completedAtMs !== null && completedAtMs > snoozedAtMs));
  return !wokeOnError;
}

export function isAutoSettlementCandidate(
  thread: Omit<ProjectionStore.ProjectionSettlementCandidate, "latestUserAuthoredMessageAt">,
  nowMs: number,
): boolean {
  if (thread.archivedAt !== null || thread.settledOverride !== null) return false;
  if (thread.pinnedAt != null || thread.autoSettleDisabledAt != null) return false;
  if (thread.pendingRuntimeRequest !== null) return false;
  if (thread.activityRunStatus != null) return false;
  const pendingTasks = thread.pendingBackgroundTasks ?? [];
  if (backgroundWorkHoldsCompletion(pendingTasks)) return false;
  if (threadHasQueuedTurnStart(thread, nowMs)) return false;
  return !isSnoozed(thread, nowMs);
}

export function resolveAutoSettlementAt(input: {
  readonly thread: ProjectionStore.ProjectionSettlementCandidate;
  readonly pullRequest: SettlementPullRequest | null;
  readonly nowMs: number;
  readonly autoSettleAfterDays: number | null;
  readonly autoSettleOnMerge: boolean;
  readonly autoSettleKeepPullRequests?: boolean;
}): DateTime.Utc | null {
  const { thread } = input;
  let pullRequest = input.pullRequest;
  const links = settlementPullRequestLinks(thread.pullRequests ?? []);
  if (links.some((link) => link.snapshot === null)) return null;
  const hasOpenLink = links.some((link) => link.snapshot?.state === "open");
  if (hasOpenLink) {
    pullRequest = null;
  } else if (links.length > 0) {
    const latest = links.reduce((current, candidate) =>
      linkTerminalAtMs(candidate) > linkTerminalAtMs(current) ? candidate : current,
    );
    pullRequest =
      latest.snapshot === null
        ? null
        : {
            state: latest.snapshot.state,
            mergedAt: latest.snapshot.mergedAt ?? null,
            closedAt: latest.snapshot.closedAt ?? null,
          };
  }
  if (!isAutoSettlementCandidate(thread, input.nowMs)) return null;
  const activityAtMs = threadActivityAtMs(thread);
  if (pullRequest !== null && pullRequestSettles(thread, pullRequest, input.autoSettleOnMerge)) {
    return DateTime.makeUnsafe(activityAtMs);
  }
  const hasPullRequest =
    hasOpenLink ||
    pullRequest !== null ||
    thread.linkedPullRequest != null ||
    thread.branchPullRequest != null;
  if (input.autoSettleKeepPullRequests === true && hasPullRequest) return null;
  if (input.autoSettleAfterDays === null) return null;
  const snoozedUntilMs = toMillis(thread.snoozedUntil);
  const timerWakeAtMs =
    snoozedUntilMs !== null && snoozedUntilMs <= input.nowMs ? snoozedUntilMs : null;
  const inactivityAtMs =
    latestMillis([activityAtMs, toMillis(thread.lastSnoozeWakeAt), timerWakeAtMs]) ?? activityAtMs;
  return inactivityAtMs < input.nowMs - input.autoSettleAfterDays * DAY_MS
    ? DateTime.makeUnsafe(inactivityAtMs)
    : null;
}

export { QUIET_AFTER_MS };

/**
 * Earliest future timestamp when any concrete snooze expiry, queued-turn grace expiry,
 * inactivity threshold, or active PR/branch recheck becomes due, or `Infinity` when idle.
 */
export function nextSettlementDueAtMs(input: {
  readonly threads: ReadonlyArray<ProjectionStore.ProjectionSettlementCandidate>;
  readonly nowMs: number;
  readonly settings: ContractServerSettings;
  readonly quietOpenReadAt: ReadonlyMap<string, number>;
  readonly quietPausedAtMs: number;
  readonly noPullRequestRechecks: ReturnType<typeof makeNoPullRequestRechecks>;
  readonly scheduledBranches: ReadonlyArray<{
    readonly key: string;
    readonly activityAtMs: number;
  }>;
  readonly retryNextTick: boolean;
}): number {
  const automatic = autoSettlementConfigured(input.settings);
  let earliest = input.retryNextTick
    ? input.nowMs + ACTIVE_SETTLEMENT_RETRY_MS
    : Number.POSITIVE_INFINITY;
  const quietPaused = input.nowMs - input.quietPausedAtMs < QUIET_SYNC_INTERVAL_MS;
  if (input.scheduledBranches.length > 0) {
    earliest = Math.min(
      earliest,
      input.noPullRequestRechecks.nextDueAtMs(input.nowMs, input.scheduledBranches),
    );
  }

  for (const thread of input.threads) {
    if (
      thread.archivedAt !== null ||
      thread.settledOverride !== null ||
      thread.pinnedAt != null ||
      thread.autoSettleDisabledAt != null ||
      thread.pendingRuntimeRequest !== null ||
      thread.activityRunStatus != null ||
      backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
    ) {
      continue;
    }
    if (!automatic && thread.lineage.relationshipToParent !== "subagent") continue;
    if (thread.lineage.relationshipToParent === "subagent") {
      // Subagent still here had an active subprocess during the sweep.
      earliest = Math.min(earliest, input.nowMs + ACTIVE_SETTLEMENT_RETRY_MS);
      continue;
    }

    if (threadHasQueuedTurnStart(thread, input.nowMs)) {
      const msgMs = toMillis(thread.latestUserMessageAt);
      if (msgMs !== null) {
        earliest = Math.min(
          earliest,
          Math.max(input.nowMs, msgMs + QUEUED_TURN_START_GRACE_MS + 1),
        );
      }
      continue;
    }

    const snoozedUntilMs = toMillis(thread.snoozedUntil);
    if (isSnoozed(thread, input.nowMs) && snoozedUntilMs !== null) {
      earliest = Math.min(earliest, snoozedUntilMs);
      continue;
    }

    const projectSettings = resolveProjectSettings(input.settings, thread.projectId).settings;
    const links = settlementPullRequestLinks(thread.pullRequests ?? []);
    const reference = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (reference != null && links.length === 0) {
      const readAt = input.quietOpenReadAt.get(quietPullRequestReadKey(reference));
      if (readAt !== undefined && !quietPaused) {
        earliest = Math.min(earliest, Math.max(input.nowMs, readAt + QUIET_SYNC_INTERVAL_MS));
      } else {
        earliest = Math.min(earliest, input.nowMs + ACTIVE_SETTLEMENT_RETRY_MS);
      }
    }

    const hasPullRequest =
      links.some((link) => link.snapshot?.state === "open") ||
      thread.linkedPullRequest != null ||
      thread.branchPullRequest != null;
    if (
      projectSettings.sidebarAutoSettleAfterDays !== null &&
      !(projectSettings.sidebarAutoSettleKeepPullRequests === true && hasPullRequest)
    ) {
      const activityAtMs = threadActivityAtMs(thread);
      const timerWakeAtMs =
        snoozedUntilMs !== null && snoozedUntilMs <= input.nowMs ? snoozedUntilMs : null;
      const inactivityAtMs =
        latestMillis([activityAtMs, toMillis(thread.lastSnoozeWakeAt), timerWakeAtMs]) ??
        activityAtMs;
      const deadlineMs = inactivityAtMs + projectSettings.sidebarAutoSettleAfterDays * DAY_MS + 1;
      earliest = Math.min(earliest, Math.max(input.nowMs, deadlineMs));
    }
  }
  return earliest;
}
